//! 動いている Folio と、AI エージェントが起動する `folio mcp` (mcp.rs) との通信。
//!
//! 利用者が設定で有効にしている間だけ、本人しか入れないフォルダの中のソケットで待つ。
//! コメントは画面側が持っているので、届いた依頼は画面側に渡し、答えを待って返す。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// 画面側が答えるのを待つ時間
const REPLY_TIMEOUT: Duration = Duration::from_secs(15);
/// 表を読み込んだり SQL を実行したりする依頼では、長めに待つ (上限は agent_sql.rs)
const TABLE_REPLY_TIMEOUT: Duration = Duration::from_secs(60);
/// 接続した相手が依頼を書き終えるのを待つ時間
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Request {
    pub method: String,
    pub params: Value,
}

pub(crate) type Reply = Result<Value, String>;

fn reply_timeout(method: &str) -> Duration {
    match method {
        "list_tables" | "query_tables" => TABLE_REPLY_TIMEOUT,
        _ => REPLY_TIMEOUT,
    }
}

/// Tauri の app_data_dir と同じ場所。`folio mcp` は Tauri を起動しないので、自分で組み立てる
fn data_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME が設定されていません")?;
    let base = if cfg!(target_os = "macos") {
        Path::new(&home).join("Library/Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map_or_else(|| Path::new(&home).join(".local/share"), PathBuf::from)
    };
    Ok(base.join("dev.folio.viewer"))
}

fn socket_path() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("agent").join("folio.sock"))
}

/// 動いている Folio に依頼を渡し、答えを受け取る
pub(crate) fn ask(method: &str, params: Value) -> Reply {
    let Ok(stream) = UnixStream::connect(socket_path()?) else {
        return Err(if is_enabled() {
            "Folio is not running. Ask the user to start Folio, then try again."
        } else {
            "Folio is not accepting requests from agents. Ask the user to start Folio and turn on \
             設定 (⌘,) → AI 連携 → 「AI エージェントからの操作を許可する」."
        }
        .to_string());
    };
    send(stream, method, params).map_err(|e| format!("Could not talk to Folio: {e}"))?
}

fn send(mut stream: UnixStream, method: &str, params: Value) -> io::Result<Reply> {
    stream.set_read_timeout(Some(reply_timeout(method) + READ_TIMEOUT))?;
    let mut line = serde_json::to_vec(&Request {
        method: method.to_string(),
        params,
    })?;
    line.push(b'\n');
    stream.write_all(&line)?;
    let mut reply = String::new();
    BufReader::new(stream).read_line(&mut reply)?;
    Ok(serde_json::from_str(&reply)?)
}

/// 保存してある設定で、エージェントからの操作が許可されているか
fn is_enabled() -> bool {
    data_dir()
        .ok()
        .and_then(|dir| fs::read(dir.join("settings.json")).ok())
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .is_some_and(|settings| settings["agentAccess"] == true)
}

/// 依頼を待つスレッド。手放すと止まり、ソケットも消える
struct Listener {
    path: PathBuf,
    stopped: Arc<AtomicBool>,
}

impl Listener {
    fn start(
        path: &Path,
        handle: impl Fn(Request) -> Reply + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let dir = path.parent().ok_or("ソケットの場所が分かりません")?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        // 前からあったフォルダでも、本人だけが入れるようにする
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
        if UnixStream::connect(path).is_ok() {
            return Err("別の Folio が、すでにエージェントからの操作を受け付けています".into());
        }
        // 異常終了したときのソケットが残っていると、同じ場所で待てない
        let _ = fs::remove_file(path);
        let listener = UnixListener::bind(path).map_err(|e| e.to_string())?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;

        let stopped = Arc::new(AtomicBool::new(false));
        let handle = Arc::new(handle);
        let stop = Arc::clone(&stopped);
        thread::spawn(move || {
            for stream in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let handle = Arc::clone(&handle);
                thread::spawn(move || {
                    let _ = answer(stream, &*handle);
                });
            }
        });
        Ok(Self {
            path: path.to_path_buf(),
            stopped,
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        // 待っているスレッドを起こして、止まったことに気付かせる
        let _ = UnixStream::connect(&self.path);
        let _ = fs::remove_file(&self.path);
    }
}

fn answer(mut stream: UnixStream, handle: &dyn Fn(Request) -> Reply) -> io::Result<()> {
    stream.set_read_timeout(Some(READ_TIMEOUT))?;
    let mut line = String::new();
    BufReader::new((&stream).take(MAX_REQUEST_BYTES)).read_line(&mut line)?;
    if line.is_empty() {
        return Ok(());
    }
    let reply = match serde_json::from_str(&line) {
        Ok(request) => handle(request),
        Err(e) => Err(format!("invalid request: {e}")),
    };
    let mut line = serde_json::to_vec(&reply)?;
    line.push(b'\n');
    stream.write_all(&line)
}

#[derive(Default)]
struct Pending {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Sender<Reply>>>,
}

#[derive(Default)]
pub struct AgentState {
    listener: Mutex<Option<Listener>>,
    pending: Arc<Pending>,
}

#[derive(Serialize, Clone)]
struct AgentRequest {
    id: u64,
    method: String,
    params: Value,
}

/// 依頼を画面側に渡し、agent_reply で答えが返るのを待つ
fn ask_frontend(app: &AppHandle, pending: &Pending, request: Request) -> Reply {
    let id = pending.next.fetch_add(1, Ordering::Relaxed);
    let (sender, reply) = mpsc::channel();
    let lock = || pending.waiting.lock().unwrap_or_else(|e| e.into_inner());
    lock().insert(id, sender);
    let opens = request.method == "open_file";
    let timeout = reply_timeout(&request.method);
    let result = app
        .emit(
            "agent-request",
            AgentRequest {
                id,
                method: request.method,
                params: request.params,
            },
        )
        .map_err(|e| e.to_string())
        .and_then(|()| {
            reply
                .recv_timeout(timeout)
                .map_err(|_| "Folio did not answer in time.".to_string())?
        });
    lock().remove(&id);
    if opens && result.is_ok() {
        // 入力中のアプリから前面を奪わず、Dock のアイコンで知らせる
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
    result
}

/// エージェントからの依頼の受け付けを始めるか、やめる
#[tauri::command(async)]
pub fn set_agent_access(
    enabled: bool,
    state: tauri::State<AgentState>,
    app: AppHandle,
) -> Result<(), String> {
    let mut listener = state.listener.lock().map_err(|e| e.to_string())?;
    if !enabled {
        *listener = None;
    } else if listener.is_none() {
        let pending = Arc::clone(&state.pending);
        *listener = Some(Listener::start(&socket_path()?, move |request| {
            ask_frontend(&app, &pending, request)
        })?);
    }
    Ok(())
}

/// 画面側からの答え。error があれば失敗として返す
#[tauri::command(async)]
pub fn agent_reply(
    id: u64,
    result: Value,
    error: Option<String>,
    state: tauri::State<AgentState>,
) -> Result<(), String> {
    let mut waiting = state.pending.waiting.lock().map_err(|e| e.to_string())?;
    if let Some(sender) = waiting.remove(&id) {
        let _ = sender.send(error.map_or(Ok(result), Err));
    }
    Ok(())
}

/// エージェントに登録する、このアプリの実行ファイル
#[tauri::command(async)]
pub fn agent_command() -> Result<String, String> {
    let exe = std::env::current_exe()
        .and_then(|p| p.canonicalize())
        .map_err(|e| e.to_string())?;
    // DMG の中や、隔離中に macOS が作る一時的な場所を登録すると、すぐに使えなくなる
    if exe.starts_with("/Volumes")
        || exe
            .components()
            .any(|c| c.as_os_str() == OsStr::new("AppTranslocation"))
    {
        return Err(
            "Folio を「アプリケーション」フォルダに移してから、もう一度お試しください".into(),
        );
    }
    Ok(exe.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ask_at(path: &Path, method: &str, params: Value) -> Reply {
        send(UnixStream::connect(path).unwrap(), method, params).unwrap()
    }

    #[test]
    fn answers_only_while_enabled_and_only_to_the_owner() {
        let dir = std::env::temp_dir().join(format!("folio-agent-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let path = dir.join("s");
        // 異常終了したときに残ったソケット
        drop(UnixListener::bind(&path).unwrap());

        let echo = |request: Request| match request.method.as_str() {
            "fail" => Err("だめ".to_string()),
            _ => Ok(request.params),
        };
        let listener = Listener::start(&path, echo).unwrap();
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&dir), mode(&path)), (0o700, 0o600));
        assert_eq!(ask_at(&path, "x", json!({"a": 1})), Ok(json!({"a": 1})));
        assert_eq!(ask_at(&path, "fail", json!({})), Err("だめ".into()));
        assert!(Listener::start(&path, echo).is_err());

        let mut broken = UnixStream::connect(&path).unwrap();
        broken.write_all(b"not json\n").unwrap();
        let mut reply = String::new();
        broken.read_to_string(&mut reply).unwrap();
        assert!(reply.contains("invalid request"));

        drop(listener);
        assert!(!path.exists());
        assert!(UnixStream::connect(&path).is_err());
        let again = Listener::start(&path, echo).unwrap();
        assert_eq!(ask_at(&path, "x", json!(2)), Ok(json!(2)));
        drop(again);
        fs::remove_dir_all(dir).unwrap();
    }
}
