use serde::Serialize;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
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

/// 末尾を読むときに、読み始める位置をそろえる単位。追記のたびにずらすと、全部の行を描き直すことになる
const TAIL_STEP: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct TextResult {
    pub text: String,
    pub encoding: String,
    /// ファイルが上限より大きく、先頭か末尾だけを読んだ
    pub truncated: bool,
    pub size: u64,
}

/// tail なら、上限より大きいファイルの先頭ではなく末尾を読む
#[tauri::command(async)]
pub fn read_text(path: String, tail: bool) -> Result<TextResult, String> {
    catch_panic(move || {
        let p = Path::new(&path);
        require_extension(p, TEXT_EXTENSIONS)?;
        let size = assert_regular_file(p)?;
        let mut bytes = Vec::new();
        let truncated = size > MAX_TEXT_BYTES;
        let mut file = fs::File::open(p).map_err(|e| e.to_string())?;
        if tail && truncated {
            let start = (size - MAX_TEXT_BYTES).div_ceil(TAIL_STEP) * TAIL_STEP;
            file.seek(SeekFrom::Start(start))
                .map_err(|e| e.to_string())?;
        }
        file.take(MAX_TEXT_BYTES)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        // 途中から始まる行は除く
        if tail && truncated {
            if let Some(end) = bytes.iter().position(|b| *b == b'\n') {
                bytes.drain(..=end);
            }
        }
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
        let r = read_text(temp("a.json", b"{\"a\": 1}"), false).unwrap();
        assert_eq!(r.text, "{\"a\": 1}");
        assert!(!r.truncated);
    }

    #[test]
    fn rejects_binary() {
        assert!(read_text(temp("b.log", b"ab\0cd"), false).is_err());
    }

    #[test]
    fn rejects_other_extension() {
        assert!(read_text(temp("c.exe", b"hi"), false).is_err());
    }

    #[test]
    fn truncates_large_file_without_breaking_characters() {
        let mut data = "あ".repeat((MAX_TEXT_BYTES as usize) / 3 + 10).into_bytes();
        data.push(b'\n');
        let r = read_text(temp("d.txt", &data), false).unwrap();
        assert!(r.truncated);
        assert!(!r.text.contains('\u{FFFD}'));
    }

    #[test]
    fn reads_the_end_of_a_large_log_from_a_line_start() {
        let line = "2026-12-25 あいう 0123456789\n";
        let count = MAX_TEXT_BYTES as usize / line.len() + 100_000;
        let mut data = line.repeat(count);
        data.push_str("last");
        let path = temp("tail.log", data.as_bytes());
        let r = read_text(path.clone(), true).unwrap();
        assert!(r.truncated && r.text.starts_with("2026-12-25 あ") && r.text.ends_with("last"));
        assert!(r.text.len() > 3 * TAIL_STEP as usize);
        // 少し追記されても、読み始める行は変わらない
        data.push_str("\nmore");
        fs::write(&path, &data).unwrap();
        let more = read_text(path, true).unwrap().text;
        assert!(more == format!("{}\nmore", r.text));
        // 小さいファイルは、全体を読む
        let r = read_text(temp("small.log", b"a\nb"), true).unwrap();
        assert!(r.text == "a\nb" && !r.truncated);
    }
}
