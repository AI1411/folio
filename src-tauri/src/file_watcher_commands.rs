use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

use crate::sqlite_commands::is_sqlite;

pub struct WatcherState(pub Mutex<HashMap<String, RecommendedWatcher>>);

/// name のデータベース本体か、その -wal か
fn is_database_file(path: &Path, name: &OsStr) -> bool {
    let mut wal = name.to_owned();
    wal.push("-wal");
    path.file_name().is_some_and(|n| n == name || n == wal)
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

fn watch(file: &Path, on_change: impl Fn() + Send + 'static) -> notify::Result<RecommendedWatcher> {
    // SQLite は、書き込みを隣の -wal だけに残すことがある。-wal は後から作られるので、フォルダごと見る
    let database = is_sqlite(file)
        .then(|| Some((file.parent()?.to_path_buf(), file.file_name()?.to_owned())))
        .flatten();
    let target = database.as_ref().map_or(file, |(dir, _)| dir).to_path_buf();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(event) = res {
            if let Some((_, name)) = &database {
                if !event.paths.iter().any(|p| is_database_file(p, name)) {
                    return;
                }
            }
            match event.kind {
                EventKind::Modify(_) | EventKind::Create(_) => on_change(),
                _ => {}
            }
        }
    })?;
    watcher.watch(&target, RecursiveMode::NonRecursive)?;
    Ok(watcher)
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
    use std::fs;
    use std::io::Write;
    use std::sync::mpsc;
    use std::time::Duration;

    fn changes(file: &Path) -> (RecommendedWatcher, mpsc::Receiver<()>) {
        let (sender, receiver) = mpsc::channel();
        let watcher = watch(file, move || {
            let _ = sender.send(());
        })
        .unwrap();
        // 監視を始める前の書き込みが、遅れて届くことがある
        while receiver.recv_timeout(Duration::from_millis(700)).is_ok() {}
        (watcher, receiver)
    }

    #[test]
    fn notices_appended_lines_and_writes_to_the_wal() {
        let dir = std::env::temp_dir().join(format!("folio_watch_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let long = Duration::from_secs(10);

        let log = dir.join("a.log");
        fs::write(&log, "1\n").unwrap();
        let (_watcher, news) = changes(&log);
        let mut file = fs::OpenOptions::new().append(true).open(&log).unwrap();
        file.write_all(b"2\n").unwrap();
        drop(file);
        news.recv_timeout(long).unwrap();

        let db = dir.join("a.db");
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (id)")
            .unwrap();
        let (_watcher, news) = changes(&db);
        fs::write(dir.join("other.txt"), "x").unwrap();
        assert!(news.recv_timeout(Duration::from_millis(700)).is_err());
        conn.execute_batch("INSERT INTO t VALUES (1)").unwrap();
        news.recv_timeout(long).unwrap();
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }
}
