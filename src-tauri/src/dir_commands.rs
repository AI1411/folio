use serde::Serialize;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::utils::catch_panic;

/// 1 つのフォルダに表示する項目数の上限
const MAX_ENTRIES: usize = 5000;

#[derive(Debug, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// このアプリで開ける形式か (フォルダは常に false)
    pub supported: bool,
}

#[derive(Debug, Serialize)]
pub struct DirListing {
    pub entries: Vec<DirEntry>,
    /// 項目が多すぎて、先頭の MAX_ENTRIES 件だけを返した
    pub truncated: bool,
    /// 読む直前の更新日時。folder_times と比べて、中身が変わったかを調べる
    pub modified: Option<u64>,
}

/// 更新日時 (ミリ秒)。フォルダは、中の項目が増えるか、消えるか、名前が変わると新しくなる
fn modified_ms(path: &Path) -> Option<u64> {
    let time = fs::metadata(path).ok()?.modified().ok()?;
    let elapsed = time.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

/// 各フォルダの更新日時。消えたフォルダは None
#[tauri::command(async)]
pub fn folder_times(paths: Vec<String>) -> Vec<Option<u64>> {
    paths.iter().map(|p| modified_ms(Path::new(p))).collect()
}

#[tauri::command(async)]
pub fn is_directory(path: String) -> bool {
    fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false)
}

/// フォルダ直下の項目を返す。隠しファイルは除き、フォルダ → ファイルの順に名前順で並べる。
#[tauri::command(async)]
pub fn list_dir(path: String) -> Result<DirListing, String> {
    catch_panic(move || {
        // 読む間に変わった分を取りこぼさないよう、先に控える
        let modified = modified_ms(Path::new(&path));
        let read = fs::read_dir(&path).map_err(|e| e.to_string())?;
        let mut entries = Vec::new();
        let mut truncated = false;
        for item in read {
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            // シンボリックリンクはリンク先の種類で判定する。壊れたリンクは飛ばす
            let Ok(meta) = fs::metadata(item.path()) else {
                continue;
            };
            if entries.len() >= MAX_ENTRIES {
                truncated = true;
                break;
            }
            let p = item.path();
            let is_dir = meta.is_dir();
            let supported = !is_dir && crate::detect_format(Path::new(&p), &[]).is_ok();
            entries.push(DirEntry {
                name,
                path: p.to_string_lossy().into_owned(),
                is_dir,
                supported,
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(DirListing {
            entries,
            truncated,
            modified,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// テストは並行に走るので、呼び出しごとに別のフォルダを作る
    /// (同じフォルダを消して作り直すと、他のテストの一覧から項目が抜ける)
    fn make_dir() -> String {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("folio-dir-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::create_dir_all(dir.join("Alpha")).unwrap();
        fs::write(dir.join("b.csv"), "a,b\n").unwrap();
        fs::write(dir.join("a.json"), "{}").unwrap();
        fs::write(dir.join("c.exe"), "x").unwrap();
        fs::write(dir.join(".hidden.csv"), "x").unwrap();
        dir.to_string_lossy().into_owned()
    }

    #[test]
    fn lists_folders_first_sorted_and_hides_dotfiles() {
        let r = list_dir(make_dir()).unwrap();
        let names: Vec<_> = r.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["Alpha", "sub", "a.json", "b.csv", "c.exe"]);
        assert!(!r.truncated);
    }

    #[test]
    fn marks_supported_files() {
        let r = list_dir(make_dir()).unwrap();
        let sup = |n: &str| r.entries.iter().find(|e| e.name == n).unwrap().supported;
        assert!(sup("a.json") && sup("b.csv"));
        assert!(!sup("c.exe") && !sup("sub"));
    }

    #[test]
    fn is_directory_distinguishes() {
        let d = make_dir();
        assert!(is_directory(d.clone()));
        assert!(!is_directory(format!("{d}/b.csv")));
        assert!(!is_directory(format!("{d}/missing")));
    }

    #[test]
    fn folder_times_change_when_an_item_is_added_or_removed() {
        let dir = make_dir();
        let gone = format!("{dir}/gone");
        let times = || folder_times(vec![dir.clone(), gone.clone()]);
        let before = list_dir(dir.clone()).unwrap().modified;
        assert!(before.is_some());
        assert_eq!(times(), [before, None]);
        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::write(format!("{dir}/new.csv"), "x").unwrap();
        let added = times()[0];
        assert_ne!(added, before);
        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::remove_file(format!("{dir}/new.csv")).unwrap();
        assert_ne!(times()[0], added);
    }

    #[test]
    fn missing_dir_is_error() {
        assert!(list_dir("/nonexistent-folio-dir".into()).is_err());
    }
}
