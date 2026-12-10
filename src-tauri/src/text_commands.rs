use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::Path;

use crate::utils::{assert_regular_file, catch_panic, decode_file, require_extension};

/// テキストとして開く拡張子 (小文字)。src/lib/textFormats.ts と一致させる (テストで検証)。
pub(crate) const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "log", "json", "jsonc", "json5", "jsonl", "ndjson", "yaml", "yml", "toml", "ini",
    "conf", "cfg", "env", "xml", "html", "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts",
    "tsx", "py", "rb", "rs", "go", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php",
    "sh", "bash", "zsh", "sql", "diff", "patch", "lock",
];

/// 画面に出す上限。これを超える分は読まずに切り捨てる。
const MAX_TEXT_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct TextResult {
    pub text: String,
    pub encoding: String,
    /// ファイルが上限より大きく、先頭だけを読んだ
    pub truncated: bool,
    pub size: u64,
}

#[tauri::command(async)]
pub fn read_text(path: String) -> Result<TextResult, String> {
    catch_panic(move || {
        let p = Path::new(&path);
        require_extension(p, TEXT_EXTENSIONS)?;
        let size = assert_regular_file(p)?;
        let mut bytes = Vec::new();
        fs::File::open(p)
            .map_err(|e| e.to_string())?
            .take(MAX_TEXT_BYTES)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let truncated = size > MAX_TEXT_BYTES;
        // 途中で切れた UTF-8 の文字が壊れて見えないよう、末尾の不完全な文字を落とす
        if truncated {
            if let Err(e) = std::str::from_utf8(&bytes) {
                if e.error_len().is_none() {
                    bytes.truncate(e.valid_up_to());
                }
            }
        }
        if bytes.contains(&0) {
            return Err("バイナリファイルのためテキストとして開けません".to_string());
        }
        let (text, encoding) = decode_file(&bytes);
        Ok(TextResult {
            text,
            encoding,
            truncated,
            size,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str, data: &[u8]) -> String {
        let dir = std::env::temp_dir().join(format!("folio-text-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join(name);
        fs::write(&p, data).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn reads_utf8_text() {
        let r = read_text(temp("a.json", b"{\"a\": 1}")).unwrap();
        assert_eq!(r.text, "{\"a\": 1}");
        assert!(!r.truncated);
    }

    #[test]
    fn rejects_binary() {
        assert!(read_text(temp("b.log", b"ab\0cd")).is_err());
    }

    #[test]
    fn rejects_other_extension() {
        assert!(read_text(temp("c.exe", b"hi")).is_err());
    }

    #[test]
    fn truncates_large_file_without_breaking_characters() {
        let mut data = "あ".repeat((MAX_TEXT_BYTES as usize) / 3 + 10).into_bytes();
        data.push(b'\n');
        let r = read_text(temp("d.txt", &data)).unwrap();
        assert!(r.truncated);
        assert!(!r.text.contains('\u{FFFD}'));
    }
}
