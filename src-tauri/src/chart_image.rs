//! 画面で描いたグラフの PNG を、クリップボードかファイルに渡す。
//!
//! Web 側に画像を書き込む権限を渡さずに済むよう、ここで PNG であることを確かめてから渡す。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::path::Path;
use tauri::image::Image;
use tauri_plugin_clipboard_manager::ClipboardExt;

/// base64 にした PNG を読む。PNG でなければエラー
fn decode(data: &str) -> Result<(Vec<u8>, Image<'static>), String> {
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| "画像を読み取れません".to_string())?;
    let image = Image::from_bytes(&bytes).map_err(|_| "画像を読み取れません".to_string())?;
    Ok((bytes, image))
}

#[tauri::command(async)]
pub fn copy_png(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let (_, image) = decode(&data)?;
    app.clipboard()
        .write_image(&image)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn save_png(path: String, data: String) -> Result<(), String> {
    let path = Path::new(&path);
    crate::utils::require_extension(path, &["png"])?;
    let (bytes, _) = decode(&data)?;
    crate::utils::atomic_write(path, &bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 1x1 の赤い点
    const RED: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

    #[test]
    fn saves_only_a_png_as_png() {
        let dir = std::env::temp_dir().join(format!("folio_png_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str| dir.join(name).to_string_lossy().into_owned();
        save_png(file("a.png"), RED.into()).unwrap();
        assert!(std::fs::read(file("a.png"))
            .unwrap()
            .starts_with(b"\x89PNG"));
        assert!(save_png(file("a.sh"), RED.into()).is_err());
        assert!(save_png(file("b.png"), STANDARD.encode("#!/bin/sh")).is_err());
        assert!(!Path::new(&file("b.png")).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
