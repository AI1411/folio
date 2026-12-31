pub mod agent;
mod agent_sql;
mod chart_image;
pub mod cli;
pub mod cli_install_commands;
mod column_profile;
pub mod csv_commands;
pub mod diff_commands;
pub mod dir_commands;
pub mod file_watcher_commands;
pub mod git_changes;
#[cfg(target_os = "macos")]
pub mod image_commands;
#[cfg(target_os = "macos")]
mod image_engine;
mod json_table;
pub mod locate_commands;
pub mod markdown_commands;
mod mcp;
mod menu;
mod number_trace;
pub mod parquet_table;
mod pdf_commands;
pub mod persistence_commands;
pub mod read_marks_commands;
mod schema_commands;
pub mod search_commands;
pub mod sql_commands;
pub mod sqlite_commands;
pub mod text_commands;
pub mod trace_commands;
pub mod utils;
pub mod xlsx_commands;

use serde::Serialize;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// Paths from Finder / `open -a` that arrived before the webview was ready.
struct PendingOpenPaths {
    ready: bool,
    requests: Vec<cli::OpenRequest>,
}

fn urls_to_paths(urls: Vec<tauri::Url>) -> Vec<String> {
    urls.into_iter()
        .filter_map(|url| {
            url.to_file_path()
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        })
        .collect()
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
fn emit_or_buffer_open_paths(app: &AppHandle, requests: Vec<cli::OpenRequest>) {
    if requests.is_empty() {
        return;
    }
    let pending = app.state::<Mutex<PendingOpenPaths>>();
    let mut state = match pending.lock() {
        Ok(s) => s,
        Err(_) => return,
    };
    if state.ready {
        drop(state);
        let _ = app.emit("open-paths", requests);
    } else {
        state.requests.extend(requests);
    }
}

/// Called once the frontend has subscribed to `open-paths`.
#[tauri::command]
fn frontend_ready(app: AppHandle) -> Result<(), String> {
    let requests = {
        let pending = app.state::<Mutex<PendingOpenPaths>>();
        let mut state = pending.lock().map_err(|e| e.to_string())?;
        state.ready = true;
        std::mem::take(&mut state.requests)
    };
    if !requests.is_empty() {
        app.emit("open-paths", requests)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub format: String,
    pub size: u64,
}

/// 画像として開く拡張子 (小文字)。HEIC や RAW の展開は OS の ImageIO に任せる。
pub(crate) const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "jxl",
    "jp2", "psd", "ico", "tga", "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2", "pef",
    "srw",
];

fn detect_format(path: &Path, bytes: &[u8]) -> Result<String, String> {
    // マジックバイト優先判定
    if bytes.starts_with(b"%PDF") {
        return Ok("pdf".to_string());
    }
    // 呼び出し側が渡すのは先頭の 8 バイトだけ
    if bytes.len() >= 8 && sqlite_commands::SQLITE_MAGIC.starts_with(&bytes[..8]) {
        return Ok("sqlite".to_string());
    }
    if bytes.starts_with(parquet_table::PARQUET_MAGIC) {
        return Ok("parquet".to_string());
    }
    // XLSX / ZIP (PK header)
    if bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04]) {
        return match path.extension().and_then(|e| e.to_str()) {
            Some(ext) if ext.eq_ignore_ascii_case("xlsx") => Ok("xlsx".to_string()),
            _ => Err("Unsupported ZIP-based format".to_string()),
        };
    }
    // 拡張子フォールバック
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .as_deref()
    {
        Some("csv") => Ok("csv".to_string()),
        Some("tsv") => Ok("tsv".to_string()),
        Some("md") | Some("markdown") => Ok("markdown".to_string()),
        Some("pdf") => Ok("pdf".to_string()),
        Some("xlsx") => Ok("xlsx".to_string()),
        Some("parquet")
            if bytes.is_empty() || bytes.starts_with(parquet_table::ENCRYPTED_MAGIC) =>
        {
            Ok("parquet".to_string())
        }
        Some("parquet") => Err("Parquet のファイルではないか、壊れています".to_string()),
        // Thumbs.db のように、SQLite ではない .db もある
        Some(ext) if sqlite_commands::SQLITE_EXTENSIONS.contains(&ext) => {
            if bytes.is_empty() {
                Ok("sqlite".to_string())
            } else {
                Err("SQLite のデータベースではないか、暗号化されています".to_string())
            }
        }
        Some(ext) if IMAGE_EXTENSIONS.contains(&ext) => Ok("image".to_string()),
        Some(ext) if text_commands::TEXT_EXTENSIONS.contains(&ext) => Ok("text".to_string()),
        Some(ext) => Err(format!("Unsupported format: {ext}")),
        None => Err("Cannot determine file format".to_string()),
    }
}

const MAX_OPEN_FILE_SIZE: u64 = 1024 * 1024 * 1024; // 1 GB

#[tauri::command(async)]
fn open_file(path: String) -> Result<FileInfo, String> {
    let p = Path::new(&path);
    let size = utils::assert_regular_file(p)?;
    if size > MAX_OPEN_FILE_SIZE {
        return Err(format!("File too large: {} bytes (max 1 GB)", size));
    }
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string();
    // 先頭 8 バイトだけ読めばマジックバイト判定に十分
    let read_len = 8.min(size as usize);
    let mut buf = vec![0u8; read_len];
    if read_len > 0 {
        use std::io::Read;
        let mut f = fs::File::open(p).map_err(|e| e.to_string())?;
        f.read_exact(&mut buf[..]).map_err(|e| e.to_string())?;
    }
    let format = detect_format(p, &buf)?;
    Ok(FileInfo {
        path,
        name,
        format,
        size,
    })
}

/// webview の遷移先をアプリ自身のトップページに限定する。
/// 外部サイトへの遷移はアプリ画面を乗っ取られ、アプリ内パスへの遷移は
/// SPA の再読み込みで全タブが消えるため、どちらも拒否する。
fn is_app_entry_url(url: &tauri::Url) -> bool {
    let is_app_origin = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions)
                    && url.host_str() == Some("localhost")
                    && url.port() == Some(1420))
        }
        _ => false,
    };
    is_app_origin && matches!(url.path(), "" | "/" | "/index.html")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 旧識別子（dev.quickview.app）のデータフォルダを新識別子のフォルダへ移す。
/// 注釈・最近のファイル・ウィンドウ位置を引き継ぐため、各プラグインが読む前に呼ぶ。
fn migrate_legacy_app_data() {
    const OLD: &str = "dev.quickview.app";
    const NEW: &str = "dev.folio.viewer";
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let base = std::path::Path::new(&home).join("Library/Application Support");
    let (old, new) = (base.join(OLD), base.join(NEW));
    if old.is_dir() && !new.exists() {
        let _ = std::fs::rename(&old, &new);
    }
}

pub fn run() {
    #[cfg(target_os = "macos")]
    migrate_legacy_app_data();

    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation-guard")
                .on_navigation(|_webview, url| is_app_entry_url(url))
                .build(),
        )
        .menu(menu::build)
        .on_menu_event(menu::on_event)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // 旧バージョンが保存した decorated=false を復元すると、ネイティブの信号ボタンが消える
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .manage(file_watcher_commands::WatcherState(std::sync::Mutex::new(
            std::collections::HashMap::new(),
        )))
        .manage(agent::AgentState::default())
        .manage(csv_commands::CsvCache::default())
        .manage(sql_commands::SqlState::default())
        .manage(agent_sql::AgentSql::default())
        .manage(column_profile::ProfileState::default())
        .manage(sqlite_commands::SqliteState::default())
        .manage(read_marks_commands::ReadMarksState::default())
        .manage(Mutex::new(PendingOpenPaths {
            ready: false,
            requests: Vec::new(),
        }))
        .invoke_handler(tauri::generate_handler![
            open_file,
            frontend_ready,
            agent::set_agent_access,
            agent::agent_reply,
            agent::agent_command,
            agent_sql::agent_tables,
            agent_sql::agent_query,
            agent_sql::release_agent_tables,
            column_profile::profile_columns,
            column_profile::cancel_profile,
            cli_install_commands::is_cli_installed,
            cli_install_commands::install_cli,
            csv_commands::detect_encoding,
            csv_commands::read_csv,
            csv_commands::read_csv_chunk,
            csv_commands::close_csv,
            csv_commands::filter_csv,
            csv_commands::sort_csv,
            csv_commands::search_csv,
            csv_commands::export_csv,
            pdf_commands::read_pdf_bytes,
            pdf_commands::save_annotations,
            pdf_commands::load_annotations,
            pdf_commands::export_annotations,
            pdf_commands::import_annotations,
            markdown_commands::read_markdown,
            markdown_commands::save_markdown,
            markdown_commands::render_markdown_string,
            text_commands::read_text,
            dir_commands::list_dir,
            dir_commands::is_directory,
            dir_commands::folder_times,
            search_commands::list_search_files,
            search_commands::list_folder_files,
            search_commands::find_mentioned_file,
            search_commands::search_file,
            search_commands::find_value,
            sql_commands::sql_tables,
            schema_commands::read_schema,
            sql_commands::sql_columns,
            sql_commands::run_sql,
            sql_commands::export_sql,
            sql_commands::cancel_sql,
            sqlite_commands::sqlite_tables,
            sqlite_commands::read_sqlite_rows,
            sqlite_commands::count_sqlite_rows,
            trace_commands::trace_number,
            diff_commands::diff_file,
            locate_commands::locate_rows,
            git_changes::git_changes,
            git_changes::git_revisions,
            git_changes::diff_change,
            xlsx_commands::read_xlsx,
            xlsx_commands::read_xlsx_sheet,
            xlsx_commands::export_xlsx_sheet_as_csv,
            file_watcher_commands::watch_file,
            file_watcher_commands::unwatch_file,
            parquet_table::parquet_info,
            chart_image::copy_png,
            chart_image::save_png,
            persistence_commands::save_app_data,
            persistence_commands::load_app_data,
            read_marks_commands::diff_since_read,
            read_marks_commands::mark_read,
            read_marks_commands::close_read_marks,
            read_marks_commands::clear_read_marks,
            #[cfg(target_os = "macos")]
            image_commands::list_image_formats,
            #[cfg(target_os = "macos")]
            image_commands::read_image_info,
            #[cfg(target_os = "macos")]
            image_commands::read_image_preview,
            #[cfg(target_os = "macos")]
            image_commands::estimate_image,
            #[cfg(target_os = "macos")]
            image_commands::convert_image,
            #[cfg(target_os = "macos")]
            image_commands::convert_images,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
            if let tauri::RunEvent::Opened { urls } = event {
                emit_or_buffer_open_paths(app, cli::expand_requests(urls_to_paths(urls)));
            } else {
                let _ = app;
            }
            #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
            {
                let _ = (app, event);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn detect_csv_by_extension() {
        let p = Path::new("data.csv");
        assert_eq!(detect_format(p, b"col1,col2\n").unwrap(), "csv");
    }

    #[test]
    fn detect_tsv_by_extension() {
        let p = Path::new("data.tsv");
        assert_eq!(detect_format(p, b"col1\tcol2\n").unwrap(), "tsv");
    }

    #[test]
    fn detect_pdf_by_magic() {
        let p = Path::new("file.bin"); // 拡張子なしでもマジックバイトで判定
        assert_eq!(detect_format(p, b"%PDF-1.4 ...").unwrap(), "pdf");
    }

    #[test]
    fn detect_xlsx_by_magic_and_ext() {
        let p = Path::new("spreadsheet.xlsx");
        let magic = [0x50u8, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00];
        assert_eq!(detect_format(p, &magic).unwrap(), "xlsx");
    }

    #[test]
    fn detect_markdown_by_extension() {
        let p = Path::new("README.md");
        assert_eq!(detect_format(p, b"# Title\n").unwrap(), "markdown");
    }

    #[test]
    fn detect_images_by_extension() {
        for name in [
            "photo.jpg",
            "IMG_0001.HEIC",
            "scan.tiff",
            "shot.webp",
            "raw.dng",
        ] {
            assert_eq!(
                detect_format(Path::new(name), b"").unwrap(),
                "image",
                "{name}"
            );
        }
    }

    #[test]
    fn detect_text_by_extension() {
        for name in ["app.log", "data.JSON", "main.rs", "conf.yaml"] {
            assert_eq!(
                detect_format(Path::new(name), b"x").unwrap(),
                "text",
                "{name}"
            );
        }
    }

    #[test]
    fn unsupported_format_returns_err() {
        let p = Path::new("movie.mp4");
        assert!(detect_format(p, b"\x00\x00\x00\x18").is_err());
    }

    /// 同期コマンドは macOS のメインスレッドで実行され、大きなファイルの処理中は UI が固まる。
    /// ファイルを読み書きするコマンドは #[tauri::command(async)] にする。
    #[test]
    fn file_commands_do_not_run_on_the_main_thread() {
        let sync_command = concat!("#[tauri::", "command]\n");
        // frontend_ready はファイルを読まず、溜めておいたパスをフロントへ流すだけなので同期のままでよい
        let lib = include_str!("lib.rs").replace(&format!("{sync_command}fn frontend_ready"), "");
        for (name, src) in [
            ("lib.rs", lib.as_str()),
            (
                "cli_install_commands.rs",
                include_str!("cli_install_commands.rs"),
            ),
            ("csv_commands.rs", include_str!("csv_commands.rs")),
            ("pdf_commands.rs", include_str!("pdf_commands.rs")),
            ("markdown_commands.rs", include_str!("markdown_commands.rs")),
            ("text_commands.rs", include_str!("text_commands.rs")),
            ("dir_commands.rs", include_str!("dir_commands.rs")),
            ("search_commands.rs", include_str!("search_commands.rs")),
            ("xlsx_commands.rs", include_str!("xlsx_commands.rs")),
            ("sql_commands.rs", include_str!("sql_commands.rs")),
            ("trace_commands.rs", include_str!("trace_commands.rs")),
            (
                "persistence_commands.rs",
                include_str!("persistence_commands.rs"),
            ),
            (
                "read_marks_commands.rs",
                include_str!("read_marks_commands.rs"),
            ),
            ("agent.rs", include_str!("agent.rs")),
            ("diff_commands.rs", include_str!("diff_commands.rs")),
            ("git_changes.rs", include_str!("git_changes.rs")),
            ("image_commands.rs", include_str!("image_commands.rs")),
        ] {
            assert!(!src.contains(sync_command), "{name} に同期コマンドがある");
        }
    }

    #[test]
    fn navigation_allows_only_app_entry() {
        let ok = |u: &str| is_app_entry_url(&tauri::Url::parse(u).unwrap());
        assert!(ok("tauri://localhost"));
        assert!(ok("tauri://localhost/"));
        assert!(ok("tauri://localhost/#usage"));
        assert!(ok("http://tauri.localhost/index.html"));
        assert!(!ok("tauri://localhost/docs/guide.md"));
        assert!(!ok("https://evil.example/"));
        assert!(!ok("https://localhost.evil.example/"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("about:blank"));
    }

    #[test]
    fn urls_to_paths_converts_file_urls() {
        let url = tauri::Url::parse("file:///tmp/sample.csv").unwrap();
        let paths = urls_to_paths(vec![url]);
        assert_eq!(paths, vec!["/tmp/sample.csv"]);
    }

    #[test]
    fn urls_to_paths_skips_non_file_urls() {
        let url = tauri::Url::parse("https://example.com/a.csv").unwrap();
        let paths = urls_to_paths(vec![url]);
        assert!(paths.is_empty());
    }
}
