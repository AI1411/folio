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
    let path_clone = path.clone();
    let app_clone = app.clone();
    let file = Path::new(&path);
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
                EventKind::Modify(_) | EventKind::Create(_) => {
                    let _ = app_clone.emit("file-changed", path_clone.clone());
                }
                _ => {}
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&target, RecursiveMode::NonRecursive)
        .map_err(|e| e.to_string())?;
    watchers.insert(path, watcher);
    Ok(())
}

#[tauri::command]
pub fn unwatch_file(path: String, state: tauri::State<WatcherState>) -> Result<(), String> {
    let mut watchers = state.0.lock().unwrap();
    watchers.remove(&path);
    Ok(())
}
