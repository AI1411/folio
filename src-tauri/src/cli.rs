//! ターミナルから使う `folio` コマンド。
//!
//! `folio` はアプリ本体の実行ファイルへのシンボリックリンクで、その名前で起動されたときだけ
//! ここの処理に入る (main.rs)。開く内容は依頼ファイルに書き、`open -a` でアプリに渡す。
//! `open` の引数では行番号を渡せず、独自の URL スキームは Web ページからも呼べてしまうため。

use serde::{Deserialize, Serialize};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, IsTerminal, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use crate::text_commands::TEXT_EXTENSIONS;

pub const COMMAND_NAME: &str = "folio";
const MCP_COMMAND: &str = "mcp";

const HELP: &str = "\
使い方:
  folio                      Folio を起動する
  folio <ファイル>[:行] ...  ファイルを開き、指定した行へ移動する
  folio <フォルダ>           フォルダをサイドバーに開く
  <コマンド> | folio -       コマンドの出力を開く。続いている間は、届くたびに表示する
  folio mcp                  AI エージェントから使う MCP サーバーとして動く

オプション:
  -t, --type <拡張子>  標準入力の形式を指定する (例: csv)。省略すると内容から判定する
  -h, --help           この説明を表示する
  -V, --version        バージョンを表示する
  --                   以降をすべてファイル名として扱う
";

/// 判定のために JSON として読む上限。テキスト表示の上限に合わせている
const MAX_JSON_SNIFF_BYTES: u64 = 5 * 1024 * 1024;
/// 出力の途中で形式を見分けるために読む量
const MAX_LIVE_SNIFF_BYTES: u64 = 64 * 1024;
/// 最初の出力が届いてからこの時間で終わらなければ、続いている出力とみなして開く
const LIVE_GRACE: Duration = Duration::from_secs(1);
/// 標準入力を保存したファイルを残しておく期間
const KEEP_STDIN_FILES: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// フロントの open-paths イベントで渡す、開く対象 1 件
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpenRequest {
    pub path: String,
    /// 1 始まりの行番号
    pub line: Option<u32>,
    /// 標準入力を保存したファイル。「最近のファイル」に残さない
    pub temporary: bool,
    /// 標準入力の出力がまだ続いている。末尾を追って表示する
    #[serde(default)]
    pub live: bool,
}

impl OpenRequest {
    pub fn file(path: String) -> Self {
        Self {
            path,
            line: None,
            temporary: false,
            live: false,
        }
    }
}

#[derive(Debug, PartialEq)]
enum Action {
    Help,
    Version,
    Open {
        targets: Vec<Target>,
        stdin_type: Option<String>,
    },
}

#[derive(Debug, PartialEq)]
enum Target {
    Stdin,
    Path(OsString),
}

/// `folio` という名前か、`mcp` だけを付けて起動されたなら、その引数を返す。
/// エージェントには、`folio` コマンドを入れていなくても使えるよう、アプリ本体のパスを登録する
pub fn command_args(mut args: impl Iterator<Item = OsString>) -> Option<Vec<OsString>> {
    let program = args.next()?;
    let args: Vec<OsString> = args.collect();
    let named = Path::new(&program).file_name() == Some(OsStr::new(COMMAND_NAME));
    (named || args == [MCP_COMMAND]).then_some(args)
}

/// コマンドを実行し、終了コードを返す
pub fn run(args: Vec<OsString>) -> i32 {
    match execute(args) {
        Ok(()) => 0,
        Err(message) => {
            let _ = writeln!(io::stderr(), "folio: {message}");
            1
        }
    }
}

fn execute(args: Vec<OsString>) -> Result<(), String> {
    if args == [MCP_COMMAND] {
        return crate::mcp::run();
    }
    let (targets, stdin_type) = match parse_args(args)? {
        Action::Help => {
            let _ = io::stdout().write_all(HELP.as_bytes());
            return Ok(());
        }
        Action::Version => {
            let _ = writeln!(io::stdout(), "folio {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Action::Open {
            targets,
            stdin_type,
        } => (targets, stdin_type),
    };
    let app = app_bundle()?;
    if targets.is_empty() {
        return launch(&app, None);
    }

    let base = exchange_dir()?;
    remove_old_stdin_files(&base);
    let mut rest = None;
    let requests = targets
        .into_iter()
        .map(|target| match target {
            Target::Path(arg) => resolve_path(&arg),
            Target::Stdin => {
                if io::stdin().is_terminal() {
                    let _ = writeln!(
                        io::stderr(),
                        "folio: 入力を待っています (Control-D で終わり)"
                    );
                }
                let ready = StdinCopy::start(&base, io::stdin())
                    .map_err(stdin_error)?
                    .wait(stdin_type.as_deref(), LIVE_GRACE)?;
                rest = ready.rest;
                Ok(ready.request)
            }
        })
        .collect::<Result<Vec<_>, _>>()?;

    let file = write_request(&base, &requests)?;
    launch(&app, Some(&file)).inspect_err(|_| {
        let _ = fs::remove_file(&file);
    })?;
    let Some(rest) = rest else {
        return Ok(());
    };
    if !io::stdin().is_terminal() {
        let _ = writeln!(
            io::stderr(),
            "folio: 出力を表示しています (Control-C で、出力元のコマンドを止めます)"
        );
        // Control-C は出力元にも届く。止まる直前の出力まで残せるよう、こちらは入力が終わるまで待つ
        // SAFETY: シグナルを無視する設定にするだけで、ハンドラーは登録しない
        unsafe { libc::signal(libc::SIGINT, libc::SIG_IGN) };
    }
    rest.finish()
}

fn parse_args(args: Vec<OsString>) -> Result<Action, String> {
    let mut targets = Vec::new();
    let mut stdin_type = None;
    let mut only_paths = false;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let text = arg.to_str().unwrap_or_default();
        if only_paths || !text.starts_with('-') {
            targets.push(Target::Path(arg));
            continue;
        }
        match text {
            "-" if targets.contains(&Target::Stdin) => {
                return Err("- は 1 回だけ指定できます".to_string())
            }
            "-" => targets.push(Target::Stdin),
            "--" => only_paths = true,
            "-h" | "--help" => return Ok(Action::Help),
            "-V" | "--version" => return Ok(Action::Version),
            "-t" | "--type" => {
                let value = args.next().unwrap_or_default();
                stdin_type = Some(parse_type(&value.to_string_lossy())?);
            }
            _ => match text.strip_prefix("--type=") {
                Some(value) => stdin_type = Some(parse_type(value)?),
                None => {
                    return Err(format!(
                        "知らないオプションです: {text} (folio --help で使い方を表示します)"
                    ))
                }
            },
        }
    }
    if stdin_type.is_some() && !targets.contains(&Target::Stdin) {
        return Err("--type は標準入力 (-) と一緒に指定してください".to_string());
    }
    Ok(Action::Open {
        targets,
        stdin_type,
    })
}

/// 拡張子はファイル名の一部になるので、英数字だけを許す
fn parse_type(value: &str) -> Result<String, String> {
    let ext = value.strip_prefix('.').unwrap_or(value);
    if ext.is_empty() || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("--type には csv や json のような拡張子を指定してください".to_string());
    }
    Ok(ext.to_ascii_lowercase())
}

pub(crate) fn resolve_path(arg: &OsStr) -> Result<OpenRequest, String> {
    let shown = arg.to_string_lossy();
    let (path, line) = locate(arg).ok_or_else(|| format!("見つかりません: {shown}"))?;
    let path = absolute(&path).map_err(|e| format!("{shown}: {e}"))?;
    let is_dir = path.is_dir();
    let path = path
        .into_os_string()
        .into_string()
        .map_err(|_| format!("名前を UTF-8 で表せないため開けません: {shown}"))?;
    if !is_dir {
        // 開けない形式は、アプリに渡す前にターミナルで知らせる
        crate::open_file(path.clone()).map_err(|e| format!("{shown}: {e}"))?;
    }
    Ok(OpenRequest {
        path,
        line,
        temporary: false,
        live: false,
    })
}

/// 指定されたとおりの名前があればそれを、なければ末尾の `:行` や `:行:桁` を外したものを探す
fn locate(arg: &OsStr) -> Option<(PathBuf, Option<u32>)> {
    let literal = PathBuf::from(arg);
    if literal.exists() {
        return Some((literal, None));
    }
    let (head, last) = split_number(arg.to_str()?)?;
    if Path::new(head).exists() {
        return Some((head.into(), Some(last)));
    }
    let (path, line) = split_number(head)?;
    Path::new(path).exists().then(|| (path.into(), Some(line)))
}

fn split_number(text: &str) -> Option<(&str, u32)> {
    let (head, number) = text.rsplit_once(':')?;
    if !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((head, number.parse().ok()?))
}

/// `..` を含まない絶対パスにする。ファイル自体がリンクのときは、名前と拡張子を保つため辿らない
fn absolute(path: &Path) -> io::Result<PathBuf> {
    let (Some(name), Some(parent)) = (path.file_name(), path.parent()) else {
        return path.canonicalize();
    };
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    Ok(parent.canonicalize()?.join(name))
}

/// 標準入力を保存しているスレッドからの知らせ
enum Copied {
    /// 最初の出力が届いた
    Started,
    /// 出力が終わった。値は保存したバイト数
    Finished(io::Result<u64>),
}

/// 標準入力をファイルに保存する。内容に秘密が含まれ得るので、本人だけが読めるようにする
struct StdinCopy {
    /// 書き込み先。途中で名前を変えるので、書き込む間と変える間はロックする
    path: Arc<Mutex<PathBuf>>,
    news: Receiver<Copied>,
    stem: PathBuf,
}

/// 開けるようになった標準入力
struct ReadyStdin {
    request: OpenRequest,
    /// まだ出力が続いている。保存が終わるまで待つ必要がある
    rest: Option<StdinCopy>,
}

fn stdin_error(e: io::Error) -> String {
    format!("標準入力を保存できませんでした: {e}")
}

impl StdinCopy {
    fn start(base: &Path, input: impl Read + Send + 'static) -> io::Result<Self> {
        let stem = private_dir(&base.join("stdin"))?.join(format!(
            "stdin-{}-{}",
            chrono::Local::now().format("%H%M%S"),
            std::process::id()
        ));
        let partial = with_extension(&stem, "partial");
        private_file(&partial)?;
        let path = Arc::new(Mutex::new(partial));
        let (sender, news) = mpsc::channel();
        let target = Arc::clone(&path);
        std::thread::spawn(move || {
            let result = copy_stdin(input, &target, &sender);
            let _ = sender.send(Copied::Finished(result));
        });
        Ok(Self { path, news, stem })
    }

    fn lock_path(&self) -> MutexGuard<'_, PathBuf> {
        self.path.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn rename(&self, ext: &str) -> Result<String, String> {
        let mut path = self.lock_path();
        let renamed = with_extension(&self.stem, ext);
        fs::rename(&*path, &renamed).map_err(stdin_error)?;
        *path = renamed;
        Ok(path.to_string_lossy().into_owned())
    }

    /// 出力が終わるか、終わらないまま開けるようになるまで待つ
    fn wait(self, file_type: Option<&str>, grace: Duration) -> Result<ReadyStdin, String> {
        let result = self.wait_until_ready(file_type, grace);
        match result {
            Ok((request, live)) => Ok(ReadyStdin {
                request,
                rest: live.then_some(self),
            }),
            Err(message) => {
                let _ = fs::remove_file(&*self.lock_path());
                Err(message)
            }
        }
    }

    fn wait_until_ready(
        &self,
        file_type: Option<&str>,
        grace: Duration,
    ) -> Result<(OpenRequest, bool), String> {
        let request = |path, live| OpenRequest {
            path,
            line: None,
            temporary: true,
            live,
        };
        let mut news = self.news.recv().map_err(|e| e.to_string())?;
        // すぐに終わる出力は、終わってから内容を見て形式を決める
        while !matches!(news, Copied::Finished(_)) {
            match self.news.recv_timeout(grace) {
                Ok(next) => news = next,
                Err(RecvTimeoutError::Disconnected) => return Err("標準入力を読めません".into()),
                Err(RecvTimeoutError::Timeout) => {
                    let ext = live_extension(&self.lock_path(), file_type).map_err(stdin_error)?;
                    if let Some(ext) = ext {
                        return Ok((request(self.rename(&ext)?, true), true));
                    }
                }
            }
        }
        let Copied::Finished(size) = news else {
            unreachable!()
        };
        let size = size.map_err(stdin_error)?;
        if size == 0 {
            return Err("標準入力が空です".to_string());
        }
        if size > crate::MAX_OPEN_FILE_SIZE {
            return Err("標準入力が大きすぎます (最大 1 GB)".to_string());
        }
        let ext = match file_type {
            Some(ext) => ext,
            None => guess_extension(&self.lock_path(), size).map_err(stdin_error)?,
        };
        let path = self.rename(ext)?;
        crate::open_file(path.clone())?;
        Ok((request(path, false), false))
    }

    /// 開いた後も続く出力を、終わるまで保存する
    fn finish(self) -> Result<(), String> {
        for news in self.news {
            if let Copied::Finished(size) = news {
                return match size.map_err(stdin_error)? {
                    size if size > crate::MAX_OPEN_FILE_SIZE => {
                        Err("1 GB を超えた分は保存しませんでした".to_string())
                    }
                    _ => Ok(()),
                };
            }
        }
        Ok(())
    }
}

/// 名前に点が入っていても、置き換えずに後ろへ付ける
fn with_extension(stem: &Path, ext: &str) -> PathBuf {
    let mut name = stem.as_os_str().to_owned();
    name.push(".");
    name.push(ext);
    name.into()
}

fn copy_stdin(
    mut input: impl Read,
    path: &Mutex<PathBuf>,
    sender: &Sender<Copied>,
) -> io::Result<u64> {
    let mut buffer = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let read = match input.read(&mut buffer) {
            Ok(0) => return Ok(size),
            Ok(read) => read,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        // 上限を超えても読み続ける。途中でやめると、出力元のコマンドが止まってしまう
        if size <= crate::MAX_OPEN_FILE_SIZE {
            let path = path.lock().unwrap_or_else(|e| e.into_inner());
            // macOS は、開いたままのファイルへの書き込みを、閉じるまで知らせないことがある
            fs::OpenOptions::new()
                .append(true)
                .open(&*path)?
                .write_all(&buffer[..read])?;
        }
        if size == 0 {
            let _ = sender.send(Copied::Started);
        }
        size += read as u64;
    }
}

/// 出力が続いているうちに開けるなら、その拡張子。最後まで読まないと開けない形式なら None
fn live_extension(path: &Path, file_type: Option<&str>) -> io::Result<Option<String>> {
    if let Some(ext) = file_type {
        let readable = TEXT_EXTENSIONS.contains(&ext) && ext != "json";
        return Ok(readable.then(|| ext.to_string()));
    }
    let mut head = Vec::new();
    fs::File::open(path)?
        .take(MAX_LIVE_SNIFF_BYTES)
        .read_to_end(&mut head)?;
    if magic_extension(&head).is_some() {
        return Ok(None);
    }
    let body = head.trim_ascii();
    let is_document = matches!(body.first(), Some(b'{' | b'['))
        && match serde_json::from_slice::<serde::de::IgnoredAny>(body) {
            // 1 行の JSON は、JSON で書かれたログの 1 行目かもしれない
            Ok(_) => body.contains(&b'\n'),
            Err(e) => e.is_eof(),
        };
    Ok((!is_document).then(|| "log".to_string()))
}

fn magic_extension(head: &[u8]) -> Option<&'static str> {
    const MAGIC: &[(&[u8], &str)] = &[
        (b"%PDF", "pdf"),
        (b"PK\x03\x04", "xlsx"),
        (crate::sqlite_commands::SQLITE_MAGIC, "sqlite"),
        (crate::parquet_table::PARQUET_MAGIC, "parquet"),
        (b"\x89PNG\r\n\x1a\n", "png"),
        (b"\xff\xd8\xff", "jpg"),
        (b"GIF8", "gif"),
    ];
    MAGIC
        .iter()
        .find(|(magic, _)| head.starts_with(magic))
        .map(|(_, ext)| *ext)
}

/// 内容から拡張子を決める。CSV は普通の文章と区別しきれないので、--type で指定してもらう
fn guess_extension(path: &Path, size: u64) -> io::Result<&'static str> {
    let mut head = Vec::new();
    fs::File::open(path)?
        .take(MAX_JSON_SNIFF_BYTES)
        .read_to_end(&mut head)?;
    if let Some(ext) = magic_extension(&head) {
        return Ok(ext);
    }

    let body = head.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&head);
    // 端末の色が付いた出力は、色を再現できるログとして開く
    if body.windows(2).any(|w| w == b"\x1b[") {
        return Ok("log");
    }
    let body = body.trim_ascii();
    if !matches!(body.first(), Some(b'{' | b'[')) {
        return Ok("txt");
    }
    let is_json = |bytes: &[u8]| serde_json::from_slice::<serde::de::IgnoredAny>(bytes).is_ok();
    if size <= MAX_JSON_SNIFF_BYTES && is_json(body) {
        return Ok("json");
    }
    let mut lines = body.split(|b| *b == b'\n');
    let first = lines.next().unwrap_or_default();
    if lines.next().is_some() && is_json(first) {
        return Ok("jsonl");
    }
    Ok("txt")
}

fn remove_old_stdin_files(base: &Path) {
    let Ok(entries) = fs::read_dir(base.join("stdin")) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|t| {
            now.duration_since(t)
                .is_ok_and(|age| age > KEEP_STDIN_FILES)
        });
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// コマンドとアプリが受け渡しに使うフォルダ
fn exchange_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME が設定されていません")?;
    Ok(Path::new(&home).join("Library/Caches/dev.folio.viewer/cli"))
}

fn private_dir(dir: &Path) -> io::Result<PathBuf> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    Ok(dir.to_path_buf())
}

fn private_file(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

fn write_request(base: &Path, requests: &[OpenRequest]) -> Result<PathBuf, String> {
    let io_error = |e: io::Error| format!("Folio に渡す準備ができませんでした: {e}");
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let dir = private_dir(&base.join("requests")).map_err(io_error)?;
    // Folio が開ける種類として登録している拡張子にしておく
    let path = dir.join(format!("{nanos}-{}.json", std::process::id()));
    let json = serde_json::to_vec(requests).map_err(|e| e.to_string())?;
    private_file(&path)
        .and_then(|mut f| f.write_all(&json))
        .map_err(io_error)?;
    Ok(path)
}

/// アプリが受け取ったパスのうち、`folio` コマンドの依頼ファイルを中身に置き換える
pub fn expand_requests(paths: Vec<String>) -> Vec<OpenRequest> {
    match exchange_dir() {
        Ok(base) => expand_requests_in(&base, paths),
        Err(_) => paths.into_iter().map(OpenRequest::file).collect(),
    }
}

fn expand_requests_in(base: &Path, paths: Vec<String>) -> Vec<OpenRequest> {
    let requests_dir = base.join("requests").canonicalize().ok();
    paths
        .into_iter()
        .flat_map(|path| {
            let dir = Path::new(&path)
                .parent()
                .and_then(|p| p.canonicalize().ok());
            if dir.is_none() || dir != requests_dir {
                return vec![OpenRequest::file(path)];
            }
            let requests = fs::read(&path)
                .ok()
                .and_then(|json| serde_json::from_slice(&json).ok())
                .unwrap_or_default();
            let _ = fs::remove_file(&path);
            requests
        })
        .collect()
}

/// 実行中の実行ファイルを含む .app
pub fn app_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .and_then(|p| p.canonicalize())
        .map_err(|e| e.to_string())?;
    bundle_of(&exe)
        .map(Path::to_path_buf)
        .ok_or_else(|| "Folio.app が見つかりません".to_string())
}

fn bundle_of(exe: &Path) -> Option<&Path> {
    exe.ancestors()
        .find(|p| p.extension() == Some(OsStr::new("app")))
}

fn launch(app: &Path, file: Option<&Path>) -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-a")
        .arg(app)
        .args(file)
        .status()
        .map_err(|e| format!("Folio を起動できませんでした: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Folio を起動できませんでした".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("folio-cli-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    fn parse(args: &[&str]) -> Result<Action, String> {
        parse_args(args.iter().map(OsString::from).collect())
    }

    fn open(targets: Vec<Target>, stdin_type: Option<&str>) -> Result<Action, String> {
        Ok(Action::Open {
            targets,
            stdin_type: stdin_type.map(str::to_string),
        })
    }

    fn save(base: &Path, input: &[u8], file_type: Option<&str>) -> Result<String, String> {
        StdinCopy::start(base, io::Cursor::new(input.to_vec()))
            .unwrap()
            .wait(file_type, Duration::from_secs(10))
            .map(|ready| ready.request.path)
    }

    #[test]
    fn runs_as_command_only_under_its_own_name() {
        let args = |list: &[&str]| command_args(list.iter().map(OsString::from));
        assert_eq!(
            args(&["/usr/local/bin/folio", "a.log"]),
            Some(vec!["a.log".into()])
        );
        assert_eq!(args(&["folio"]), Some(vec![]));
        assert_eq!(
            args(&["/Applications/Folio.app/Contents/MacOS/tauri-app"]),
            None
        );
        assert_eq!(args(&[]), None);
    }

    #[test]
    fn parses_arguments() {
        let path = |s: &str| Target::Path(s.into());
        assert_eq!(parse(&[]), open(vec![], None));
        assert_eq!(
            parse(&["a.log:3", "b.csv"]),
            open(vec![path("a.log:3"), path("b.csv")], None)
        );
        assert_eq!(parse(&["-"]), open(vec![Target::Stdin], None));
        assert_eq!(
            parse(&["-", "-t", ".CSV"]),
            open(vec![Target::Stdin], Some("csv"))
        );
        assert_eq!(
            parse(&["--type=json", "-"]),
            open(vec![Target::Stdin], Some("json"))
        );
        assert_eq!(
            parse(&["--", "-h", "-"]),
            open(vec![path("-h"), path("-")], None)
        );
        assert_eq!(parse(&["a", "--help"]), Ok(Action::Help));
        assert_eq!(parse(&["-V"]), Ok(Action::Version));
    }

    #[test]
    fn rejects_bad_arguments() {
        for args in [
            &["--nope"][..],
            &["-", "-"],
            &["-", "--type"],
            &["-", "--type", "../x"],
            &["a.csv", "--type", "csv"],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }

    #[test]
    fn resolves_line_suffix_only_when_the_literal_name_is_missing() {
        let dir = temp_dir("line");
        fs::write(dir.join("app.log"), "x").unwrap();
        fs::write(dir.join("odd:7.log"), "x").unwrap();
        fs::write(dir.join("both.log"), "x").unwrap();
        fs::write(dir.join("both.log:5"), "x").unwrap();
        let find = |name: &str| {
            locate(dir.join(name).as_os_str())
                .map(|(p, line)| (p.file_name().unwrap().to_str().unwrap().to_string(), line))
        };
        assert_eq!(find("app.log"), Some(("app.log".into(), None)));
        assert_eq!(find("app.log:120"), Some(("app.log".into(), Some(120))));
        assert_eq!(find("app.log:120:8"), Some(("app.log".into(), Some(120))));
        assert_eq!(find("odd:7.log"), Some(("odd:7.log".into(), None)));
        assert_eq!(find("both.log:5"), Some(("both.log:5".into(), None)));
        assert_eq!(find("app.log:"), None);
        assert_eq!(find("app.log:x"), None);
        assert_eq!(find("app.log:+3"), None);
        assert_eq!(find("app.log:99999999999"), None);
        assert_eq!(find("none.log:3"), None);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn makes_paths_absolute_and_keeps_link_names() {
        let dir = temp_dir("abs");
        fs::create_dir(dir.join("sub")).unwrap();
        fs::write(dir.join("data"), "x").unwrap();
        std::os::unix::fs::symlink(dir.join("data"), dir.join("link.txt")).unwrap();
        assert_eq!(
            absolute(&dir.join("sub/../link.txt")).unwrap(),
            dir.join("link.txt")
        );
        assert_eq!(absolute(&dir.join("sub/..")).unwrap(), dir);
        assert_eq!(
            absolute(Path::new("Cargo.toml")).unwrap(),
            std::env::current_dir()
                .unwrap()
                .canonicalize()
                .unwrap()
                .join("Cargo.toml")
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reports_missing_and_unsupported_files() {
        let dir = temp_dir("bad");
        fs::write(dir.join("movie.mp4"), "x").unwrap();
        assert!(resolve_path(dir.join("none.csv").as_os_str()).is_err());
        assert!(resolve_path(dir.join("movie.mp4").as_os_str()).is_err());
        assert!(resolve_path(dir.as_os_str()).is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_stdin_with_guessed_type() {
        let base = temp_dir("stdin");
        for (input, ext) in [
            (&b"{\"a\": [1, 2]}\n"[..], "json"),
            (b"\xef\xbb\xbf[1]", "json"),
            (b"{\"a\":1}\n{\"a\":2}\n", "jsonl"),
            (b"[2026-12-22 10:00:00] ERROR boom\n", "txt"),
            (b"a,b\n1,2\n", "txt"),
            (b"%PDF-1.7\n", "pdf"),
            (b"\x89PNG\r\n\x1a\n...", "png"),
        ] {
            let path = save(&base, input, None).unwrap();
            assert!(path.ends_with(&format!(".{ext}")), "{path}");
            assert_eq!(fs::read(&path).unwrap(), input);
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn saves_stdin_as_private_temporary_file() {
        use std::os::unix::fs::PermissionsExt;
        let base = temp_dir("private");
        let input = io::Cursor::new(b"a,b\n");
        let ready = StdinCopy::start(&base, input).unwrap();
        let ready = ready.wait(Some("csv"), Duration::from_secs(10)).unwrap();
        let request = ready.request;
        assert!(request.temporary);
        assert!(request.path.ends_with(".csv"));
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(Path::new(&request.path)), 0o600);
        assert_eq!(mode(&base.join("stdin")), 0o700);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn failed_stdin_leaves_no_files() {
        let base = temp_dir("fail");
        assert!(save(&base, b"", None).is_err());
        assert!(save(&base, b"x", Some("mp4")).is_err());
        assert_eq!(fs::read_dir(base.join("stdin")).unwrap().count(), 0);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn removes_only_old_stdin_files() {
        let base = temp_dir("old");
        let dir = private_dir(&base.join("stdin")).unwrap();
        fs::write(dir.join("new.txt"), "x").unwrap();
        let old = fs::File::create(dir.join("old.txt")).unwrap();
        old.set_modified(SystemTime::now() - KEEP_STDIN_FILES * 2)
            .unwrap();
        remove_old_stdin_files(&base);
        assert!(dir.join("new.txt").exists());
        assert!(!dir.join("old.txt").exists());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn app_reads_requests_once_and_passes_other_files_through() {
        let base = temp_dir("request");
        let requests = vec![
            OpenRequest {
                path: "/tmp/a.log".into(),
                line: Some(120),
                temporary: false,
                live: false,
            },
            OpenRequest::file("/tmp/b.csv".into()),
        ];
        let file = write_request(&base, &requests).unwrap();
        let file = file.to_string_lossy().into_owned();
        let other = base.join("data.json").to_string_lossy().into_owned();

        let mut expected = requests;
        expected.push(OpenRequest::file(other.clone()));
        assert_eq!(
            expand_requests_in(&base, vec![file.clone(), other]),
            expected
        );
        assert!(!Path::new(&file).exists());
        assert!(expand_requests_in(&base, vec![file]).is_empty());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn finds_the_app_bundle() {
        let exe = Path::new("/Applications/Folio.app/Contents/MacOS/tauri-app");
        assert_eq!(bundle_of(exe), Some(Path::new("/Applications/Folio.app")));
        assert_eq!(bundle_of(Path::new("/usr/local/bin/tauri-app")), None);
    }

    fn wait_for(mut done: impl FnMut() -> bool) {
        let start = std::time::Instant::now();
        while !done() {
            assert!(start.elapsed() < Duration::from_secs(10), "timed out");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn opens_output_that_does_not_end_and_keeps_appending() {
        let base = temp_dir("live");
        let (mut writer, reader) = std::os::unix::net::UnixStream::pair().unwrap();
        writer.write_all(b"[vite] ready\n").unwrap();
        let ready = StdinCopy::start(&base, reader)
            .unwrap()
            .wait(None, Duration::from_millis(50))
            .unwrap();
        let path = ready.request.path;
        assert!(ready.request.live && ready.request.temporary && path.ends_with(".log"));
        assert_eq!(fs::read(&path).unwrap(), b"[vite] ready\n");

        writer.write_all(b"ERROR x\n").unwrap();
        wait_for(|| fs::read(&path).unwrap() == b"[vite] ready\nERROR x\n");
        writer.write_all(b"bye").unwrap();
        drop(writer);
        ready.rest.unwrap().finish().unwrap();
        assert!(fs::read(&path).unwrap().ends_with(b"bye"));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn waits_for_the_end_of_formats_that_need_all_of_it() {
        let base = temp_dir("live-wait");
        let (mut writer, reader) = std::os::unix::net::UnixStream::pair().unwrap();
        writer.write_all(b"{\n\"a\":").unwrap();
        let late = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            writer.write_all(b"1}").unwrap();
        });
        let ready = StdinCopy::start(&base, reader)
            .unwrap()
            .wait(None, Duration::from_millis(20))
            .unwrap();
        late.join().unwrap();
        assert!(!ready.request.live && ready.request.path.ends_with(".json"));
        fs::remove_dir_all(&base).unwrap();

        let base = temp_dir("live-types");
        let live = |content: &[u8], file_type: Option<&str>| {
            let path = base.join("x");
            fs::write(&path, content).unwrap();
            live_extension(&path, file_type).unwrap()
        };
        assert_eq!(live(b"a,b\n1,2\n", Some("csv")), None);
        assert_eq!(live(b"a", Some("txt")).as_deref(), Some("txt"));
        assert_eq!(live(b"%PDF-1.7", None), None);
        assert_eq!(live(b"[1,\n2", None), None);
        assert_eq!(live(b"{\n\"a\":1}\n", None), None);
        assert_eq!(live(b"{\"level\":30}\n", None).as_deref(), Some("log"));
        assert_eq!(live(b"{\"a\":1}\n{\"a\"", None).as_deref(), Some("log"));
        fs::remove_dir_all(base).unwrap();
    }
}
