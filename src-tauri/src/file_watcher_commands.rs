use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

use crate::sqlite_commands::{is_sqlite, wal_path};

/// macOS は、書き込み側がファイルを閉じるまで変更を知らせない。
/// 動き続けるプログラムのログや開いたままのデータベースのために、自分でも見に行く
const POLL_INTERVAL: Duration = Duration::from_millis(500);

pub struct WatcherState(pub Mutex<HashMap<String, FileWatch>>);

/// 手放すと監視が終わる
pub struct FileWatch {
    _watcher: RecommendedWatcher,
    _stop: Sender<()>,
}

type Stamp = Option<(u64, Option<SystemTime>)>;

fn stamp(path: &Path) -> Stamp {
    let meta = fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()))
}

/// 見張るファイルと、最後に見たときの大きさと更新日時
struct Watched {
    paths: Vec<PathBuf>,
    last: Mutex<Vec<Stamp>>,
}

impl Watched {
    fn new(paths: Vec<PathBuf>) -> Self {
        let last = Mutex::new(paths.iter().map(|p| stamp(p)).collect());
        Self { paths, last }
    }

    /// 前に見たときから書き換わっていれば true。消えただけなら、置き換えの途中かもしれないので知らせない
    fn take_change(&self) -> bool {
        let mut last = self.last.lock().unwrap();
        let mut changed = false;
        for (path, last) in self.paths.iter().zip(last.iter_mut()) {
            let now = stamp(path);
            if now.is_some() && now != *last {
                *last = now;
                changed = true;
            }
        }
        changed
    }
}

#[tauri::command]
pub fn watch_file(
    path: String,
    state: tauri::State<WatcherState>,
    app: AppHandle,
) -> Result<(), String> {
    let mut watchers = state.0.lock().unwrap();
    if watchers.contains_key(&path) {
        return Ok(());
    }
    let changed = path.clone();
    let watcher = watch(Path::new(&path), move || {
        let _ = app.emit("file-changed", changed.clone());
    })
    .map_err(|e| e.to_string())?;
    watchers.insert(path, watcher);
    Ok(())
}

fn watch(file: &Path, on_change: impl Fn() + Send + Sync + 'static) -> notify::Result<FileWatch> {
    // SQLite は、書き込みを隣の -wal だけに残すことがある。-wal は後から作られるので、フォルダごと見る
    let folder = if is_sqlite(file) { file.parent() } else { None };
    let mut paths = vec![file.to_path_buf()];
    if folder.is_some() {
        paths.push(wal_path(file));
    }
    let watched = Arc::new(Watched::new(paths));
    // OS の知らせと自分での確認の両方から呼ばれるが、同じ変更は一度しか知らせない
    let check = Arc::new(move || {
        if watched.take_change() {
            on_change();
        }
    });

    let on_event = Arc::clone(&check);
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(event) = res {
            if matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_)) {
                on_event();
            }
        }
    })?;
    watcher.watch(folder.unwrap_or(file), RecursiveMode::NonRecursive)?;

    let (stop, stopped) = mpsc::channel::<()>();
    thread::spawn(move || {
        while stopped.recv_timeout(POLL_INTERVAL) == Err(RecvTimeoutError::Timeout) {
            check();
        }
    });
    Ok(FileWatch {
        _watcher: watcher,
        _stop: stop,
    })
}

#[tauri::command]
pub fn unwatch_file(path: String, state: tauri::State<WatcherState>) -> Result<(), String> {
    let mut watchers = state.0.lock().unwrap();
    watchers.remove(&path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::mpsc::Receiver;

    const LONG: Duration = Duration::from_secs(10);
    const SHORT: Duration = Duration::from_millis(1200);

    fn changes(file: &Path) -> (FileWatch, Receiver<()>) {
        let (sender, receiver) = mpsc::channel();
        let watch = watch(file, move || {
            let _ = sender.send(());
        })
        .unwrap();
        (watch, receiver)
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("folio_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn notices_lines_appended_by_a_program_that_keeps_the_file_open() {
        let dir = temp_dir("watch_log");
        let log = dir.join("a.log");
        let mut file = fs::File::create(&log).unwrap();
        file.write_all(b"1\n").unwrap();
        let (watch, news) = changes(&log);
        for _ in 0..2 {
            file.write_all(b"2\n").unwrap();
            news.recv_timeout(LONG).unwrap();
            // 同じ変更を二度は知らせない
            assert!(news.recv_timeout(SHORT).is_err());
        }
        drop(watch);
        // 監視をやめると、送り手ごと片付く
        while news.recv_timeout(LONG) != Err(RecvTimeoutError::Disconnected) {}
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn notices_a_file_replaced_by_renaming() {
        let dir = temp_dir("watch_rename");
        let file = dir.join("a.txt");
        fs::write(&file, "1").unwrap();
        let (_watch, news) = changes(&file);
        for text in ["22", "333"] {
            fs::write(dir.join("new"), text).unwrap();
            fs::rename(dir.join("new"), &file).unwrap();
            news.recv_timeout(LONG).unwrap();
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn notices_writes_to_the_wal_but_not_to_other_files() {
        let dir = temp_dir("watch_wal");
        let db = dir.join("a.db");
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (id)")
            .unwrap();
        let (_watch, news) = changes(&db);
        fs::write(dir.join("other.txt"), "x").unwrap();
        assert!(news.recv_timeout(SHORT).is_err());
        conn.execute_batch("INSERT INTO t VALUES (1)").unwrap();
        news.recv_timeout(LONG).unwrap();
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }
}
