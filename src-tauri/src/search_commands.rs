//! 開いたフォルダの中を横断して検索する。
//!
//! 対象ファイルの一覧を返す list_search_files と、1 ファイルずつ検索する search_file に分け、
//! 順番や中断、進み具合の表示はフロントに任せる。PDF はビューアと同じ文字の並びで
//! 照合する必要があるため、フロントが pdf.js で検索する。

use regex::Regex;
use serde::Serialize;
use std::fs;
use std::ops::Range;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use crate::csv_commands::{
    build_csv_index, build_search_regex, get_or_build_index, read_rows_from_index, CsvCache,
    CsvIndex,
};
use crate::utils::{assert_regular_file, catch_panic, decode_file};

/// 検索するファイル数の上限
const MAX_FILES: usize = 5_000;
/// 名前で探すときに返すファイル数の上限。中身は読まないので、検索より多くてよい
const MAX_LISTED_FILES: usize = 50_000;
/// 1 ファイルから返す件数の上限。src/lib/folderSearch.ts の MAX_HITS_PER_FILE と揃える
const MAX_HITS: usize = 200;
/// これより大きいファイルは、検索のたびに全体を読むと重いので対象にしない
const MAX_FILE_SIZE: u64 = 100 * 1024 * 1024;
/// ライブラリの置き場で、数万のファイルが入っていることが多い
const SKIPPED_DIRS: &[&str] = &["node_modules"];

const BEFORE_CHARS: usize = 24;
const MATCH_CHARS: usize = 100;
const AFTER_CHARS: usize = 80;

#[derive(Debug, Serialize)]
pub struct SearchFile {
    pub path: String,
    /// 検索したフォルダからの相対パス
    pub relative: String,
    pub format: String,
    pub size: u64,
    /// 更新日時 (ミリ秒)。PDF から取り出した文字を使い回せるかの判定に使う
    pub modified: u64,
}

#[derive(Debug, Serialize)]
pub struct SearchFileList {
    pub files: Vec<SearchFile>,
    /// ファイルが多すぎて、先頭の MAX_FILES 件だけを返した
    pub truncated: bool,
}

/// 見つかった場所。番号はすべて 0 始まり
#[derive(Debug, Serialize, PartialEq, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum HitPlace {
    Cell {
        /// ビューアが表示する行と同じ数え方。None は CSV の見出し行
        row: Option<usize>,
        col: usize,
        column: String,
        sheet: Option<String>,
    },
    Line {
        line: usize,
    },
}

#[derive(Debug, Serialize, Clone)]
pub struct SearchHit {
    pub place: HitPlace,
    pub before: String,
    pub matched: String,
    pub after: String,
}

#[derive(Debug, Default, Serialize)]
pub struct FileHits {
    pub hits: Vec<SearchHit>,
    /// MAX_HITS 件で打ち切った
    pub truncated: bool,
}

/// セルや行の文字から、最初に一致する範囲を探す
pub(crate) trait Find {
    fn find_in(&self, text: &str) -> Option<Range<usize>>;
}

impl Find for Regex {
    /// `a*` のような空の一致は数えない
    fn find_in(&self, text: &str) -> Option<Range<usize>> {
        self.find_iter(text)
            .find(|m| !m.is_empty())
            .map(|m| m.range())
    }
}

/// ID などの値を、別の値の一部としてではなく、まるごと現れる箇所だけで探す。
/// 規則はフロントの valueRegex (src/lib/traceValue.ts) と揃える
/// (tests/fixtures/value-cases.json で両方を検査する)。
pub(crate) struct WholeValue(pub String);

impl Find for WholeValue {
    fn find_in(&self, text: &str) -> Option<Range<usize>> {
        let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
        // 値のすぐ隣から外側へ 2 文字を見て、続きの文字があるかを判定する
        let joined = |mut outward: Box<dyn Iterator<Item = char> + '_>| match outward.next() {
            Some('-') => outward.next().is_some_and(is_word),
            Some('.') => outward.next().is_some_and(|c| c.is_ascii_digit()),
            Some(c) => is_word(c),
            None => false,
        };
        text.match_indices(self.0.as_str())
            .map(|(start, m)| start..start + m.len())
            .find(|range| {
                !joined(Box::new(text[..range.start].chars().rev()))
                    && !joined(Box::new(text[range.end..].chars()))
            })
    }
}

impl FileHits {
    /// 上限に達したら false を返す
    pub(crate) fn push(&mut self, target: &dyn Find, text: &str, place: HitPlace) -> bool {
        let Some((before, matched, after)) = snippet(target, text) else {
            return true;
        };
        if self.hits.len() >= MAX_HITS {
            self.truncated = true;
            return false;
        }
        self.hits.push(SearchHit {
            place,
            before,
            matched,
            after,
        });
        true
    }
}

fn take_chars(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if out.len() < s.len() {
        out.push('…');
    }
    out
}

/// 最初に一致した部分と、その前後を短く切り出す
fn snippet(target: &dyn Find, text: &str) -> Option<(String, String, String)> {
    let range = target.find_in(text)?;
    let head = text[..range.start].trim_start();
    let skip = head.chars().count().saturating_sub(BEFORE_CHARS);
    let mut before: String = head.chars().skip(skip).collect();
    if skip > 0 {
        before.insert(0, '…');
    }
    Some((
        before,
        take_chars(&text[range.clone()], MATCH_CHARS),
        take_chars(text[range.end..].trim_end(), AFTER_CHARS),
    ))
}

/// 下の階層まで含め、開ける形式のファイルをサイドバーと同じ順 (フォルダが先、名前順) に
/// 1 つずつ visit へパスと形式で渡す。visit が false を返したらそこでやめ、false を返す
fn walk_files(dir: &Path, visit: &mut impl FnMut(&Path, String) -> bool) -> bool {
    // 権限のないフォルダなどは飛ばす
    let Ok(read) = fs::read_dir(dir) else {
        return true;
    };
    let mut dirs = Vec::new();
    let mut found = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // フォルダへのシンボリックリンクは、循環し得るのでたどらない
        if file_type.is_dir() {
            if !SKIPPED_DIRS.contains(&name.as_str()) {
                dirs.push((name.to_lowercase(), entry.path()));
            }
        } else {
            found.push((name.to_lowercase(), entry.path(), file_type.is_file()));
        }
    }
    dirs.sort();
    found.sort();
    for (_, path) in dirs {
        if !walk_files(&path, visit) {
            return false;
        }
    }
    for (_, path, is_file) in found {
        let Ok(format) = crate::detect_format(&path, &[]) else {
            continue;
        };
        // リンクは、リンク先がファイルのときだけ対象にする
        if (is_file || path.is_file()) && !visit(&path, format) {
            return false;
        }
    }
    true
}

fn relative_to(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

/// 検索の対象になるファイルを集める。上限に達したら false を返す
fn collect_files(root: &Path, files: &mut Vec<SearchFile>) -> bool {
    walk_files(root, &mut |path, format| {
        if matches!(format.as_str(), "image" | "sqlite" | "parquet") {
            return true;
        }
        let Ok(meta) = fs::metadata(path) else {
            return true;
        };
        if files.len() >= MAX_FILES {
            return false;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        files.push(SearchFile {
            relative: relative_to(root, path),
            path: path.to_string_lossy().into_owned(),
            format,
            size: meta.len(),
            modified,
        });
        true
    })
}

#[derive(Debug, Serialize)]
pub struct FolderFileList {
    /// フォルダからの相対パス
    pub files: Vec<String>,
    /// ファイルが多すぎて、先頭の MAX_LISTED_FILES 件だけを返した
    pub truncated: bool,
}

/// 名前で探して開くために、開ける形式のファイルを下の階層まで含めて返す。
#[tauri::command(async)]
pub fn list_folder_files(root: String) -> Result<FolderFileList, String> {
    catch_panic(move || {
        let root = Path::new(&root);
        fs::read_dir(root).map_err(|e| e.to_string())?;
        let mut files = Vec::new();
        let complete = walk_files(root, &mut |path, _| {
            if files.len() >= MAX_LISTED_FILES {
                return false;
            }
            files.push(relative_to(root, path));
            true
        });
        Ok(FolderFileList {
            files,
            truncated: !complete,
        })
    })
}

/// ログなどに書かれたパスの部品。`./` や、git の差分の `a/` のような飾りは呼び出し側で扱う
fn path_parts(text: &str) -> Vec<&str> {
    text.split(['/', '\\'])
        .filter(|part| !matches!(*part, "" | "." | ".."))
        .collect()
}

/// 書かれたとおりの場所にあるファイル。フォルダ、書いてあるファイルの場所とその上の階層の順に探す
fn literal_path(text: &str, root: Option<&Path>, from: Option<&Path>) -> Option<PathBuf> {
    let written = match text.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var_os("HOME")?).join(rest),
        None => PathBuf::from(text),
    };
    if written.is_absolute() {
        return written.is_file().then_some(written);
    }
    let bases = root.into_iter().chain(from?.parent()?.ancestors());
    bases
        .map(|base| base.join(&written))
        .find(|path| path.is_file())
}

/// `.` と `..` を取り除く。別の書き方で開いたタブと、同じファイルだと分かるようにする
fn tidy(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            _ => out.push(part),
        }
    }
    out
}

/// ログやスタックトレースに書かれたパスが指すファイルを探す。
/// 書かれたとおりの場所に無ければ (コンテナの中のパスなど)、フォルダの中から末尾が最も長く
/// 一致するものを返す。同じだけ一致するものが複数あれば、すべて返す。
#[tauri::command(async)]
pub fn find_mentioned_file(
    text: String,
    root: Option<String>,
    from: String,
) -> Result<Vec<String>, String> {
    catch_panic(move || {
        let root = root.as_deref().map(Path::new);
        let from = Path::new(&from);
        // git の差分では、パスの頭に a/ か b/ が付く
        let bare = text.strip_prefix("a/").or(text.strip_prefix("b/"));
        for written in [Some(text.as_str()), bare].into_iter().flatten() {
            if let Some(path) = literal_path(written, root, Some(from)) {
                let path = tidy(&path);
                return Ok(vec![path.to_string_lossy().into_owned()]);
            }
        }

        let parts = path_parts(&text);
        let (Some(root), Some(name)) = (root, parts.last()) else {
            return Ok(Vec::new());
        };
        let mut best = 0;
        let mut found = Vec::new();
        walk_files(root, &mut |path, _| {
            if path.file_name().and_then(|n| n.to_str()) != Some(name) {
                return true;
            }
            let relative = relative_to(root, path);
            let same = path_parts(&relative)
                .iter()
                .rev()
                .zip(parts.iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            if same > best {
                best = same;
                found.clear();
            }
            if same == best {
                found.push(path.to_string_lossy().into_owned());
            }
            true
        });
        Ok(found)
    })
}

fn search_regex(query: &str, use_regex: bool, case_sensitive: bool) -> Result<Regex, String> {
    build_search_regex(query, use_regex, case_sensitive)
        .map_err(|_| "正規表現が正しくありません".to_string())?
        .ok_or_else(|| "検索する文字がありません".to_string())
}

/// 検索の対象になるファイルを、下の階層まで含めて返す。
/// 正規表現の誤りを全ファイル分のエラーにしないよう、ここで先に確かめる。
#[tauri::command(async)]
pub fn list_search_files(
    root: String,
    query: String,
    use_regex: bool,
    case_sensitive: bool,
) -> Result<SearchFileList, String> {
    catch_panic(move || {
        search_regex(&query, use_regex, case_sensitive)?;
        let root = Path::new(&root);
        fs::read_dir(root).map_err(|e| e.to_string())?;
        let mut files = Vec::new();
        let complete = collect_files(root, &mut files);
        Ok(SearchFileList {
            files,
            truncated: !complete,
        })
    })
}

fn search_lines(path: &Path, target: &dyn Find) -> Result<FileHits, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.contains(&0) {
        return Err("バイナリファイルのため検索できません".to_string());
    }
    let (text, _) = decode_file(&bytes);
    let mut found = FileHits::default();
    for (line, content) in text.split('\n').enumerate() {
        let content = content.strip_suffix('\r').unwrap_or(content);
        if !found.push(target, content, HitPlace::Line { line }) {
            break;
        }
    }
    Ok(found)
}

fn search_csv_cells(index: &CsvIndex, target: &dyn Find) -> Result<FileHits, String> {
    const SCAN_CHUNK: usize = 2048;
    let place = |row: Option<usize>, col: usize| HitPlace::Cell {
        row,
        col,
        column: index.headers.get(col).cloned().unwrap_or_default(),
        sheet: None,
    };
    let mut found = FileHits::default();
    for (col, header) in index.headers.iter().enumerate() {
        if !found.push(target, header, place(None, col)) {
            return Ok(found);
        }
    }
    let mut offset = 0;
    while offset < index.row_count() {
        let rows = read_rows_from_index(index, offset, SCAN_CHUNK)?;
        if rows.is_empty() {
            break;
        }
        for (i, row) in rows.iter().enumerate() {
            for (col, value) in row.iter().enumerate() {
                if !found.push(target, value, place(Some(offset + i), col)) {
                    return Ok(found);
                }
            }
        }
        offset += rows.len();
    }
    Ok(found)
}

fn search_path(
    path: &str,
    target: &dyn Find,
    read_csv: impl FnOnce() -> Result<Arc<CsvIndex>, String>,
) -> Result<FileHits, String> {
    let p = Path::new(path);
    let format = crate::detect_format(p, &[])?;
    if assert_regular_file(p)? > MAX_FILE_SIZE {
        return Err("100 MB を超えるため検索していません".to_string());
    }
    match format.as_str() {
        "csv" | "tsv" | "parquet" => search_csv_cells(read_csv()?.as_ref(), target),
        "xlsx" => crate::xlsx_commands::search_xlsx(path, target),
        "markdown" | "text" => search_lines(p, target),
        _ => Err(format!("検索できない形式です: {format}")),
    }
}

/// 1 つのファイルを検索する。1 つのセルや 1 行に複数あっても 1 件と数える。
#[tauri::command(async)]
pub fn search_file(
    path: String,
    query: String,
    use_regex: bool,
    case_sensitive: bool,
    delimiter: Option<String>,
) -> Result<FileHits, String> {
    catch_panic(move || {
        let regex = search_regex(&query, use_regex, case_sensitive)?;
        search_path(&path, &regex, || {
            build_csv_index(&path, delimiter).map(Arc::new)
        })
    })
}

/// 開いているファイルから、同じ値が現れるセルや行を探す。
/// 値を選ぶたびに呼ばれるので、CSV はビューアが作った索引を使い回す。
#[tauri::command(async)]
pub fn find_value(
    path: String,
    value: String,
    delimiter: Option<String>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<FileHits, String> {
    if value.is_empty() {
        return Err("探す値がありません".to_string());
    }
    let cache = cache.inner();
    catch_panic(move || {
        search_path(&path, &WholeValue(value), || {
            get_or_build_index(cache, &path, delimiter)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("folio-search-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(dir: &Path, name: &str, data: &[u8]) -> String {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, data).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn list(dir: &Path) -> Vec<String> {
        list_search_files(dir.to_string_lossy().into_owned(), "x".into(), false, false)
            .unwrap()
            .files
            .into_iter()
            .map(|f| f.relative)
            .collect()
    }

    fn search(path: &str, query: &str) -> FileHits {
        search_file(path.into(), query.into(), false, false, None).unwrap()
    }

    fn cell(row: Option<usize>, col: usize, column: &str) -> HitPlace {
        HitPlace::Cell {
            row,
            col,
            column: column.into(),
            sheet: None,
        }
    }

    #[test]
    fn lists_searchable_files_in_subfolders() {
        let dir = temp_dir();
        for name in [
            "b.csv",
            "a.md",
            "sub/deep/c.pdf",
            "photo.png",
            "app.exe",
            ".git/config.txt",
            "node_modules/pkg/index.js",
        ] {
            write(&dir, name, b"x");
        }
        assert_eq!(list(&dir), ["sub/deep/c.pdf", "a.md", "b.csv"]);
    }

    #[test]
    fn folder_files_include_images_but_not_unsupported_ones() {
        let dir = temp_dir();
        for name in ["b.csv", "sub/photo.png", "app.exe", "node_modules/a.js"] {
            write(&dir, name, b"x");
        }
        let root = dir.to_string_lossy().into_owned();
        let list = list_folder_files(root.clone()).unwrap();
        assert_eq!(list.files, ["sub/photo.png", "b.csv"]);
        assert!(!list.truncated);
        assert!(list_folder_files(format!("{root}/none")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_folder_links() {
        let dir = temp_dir();
        write(&dir, "sub/a.txt", b"x");
        std::os::unix::fs::symlink(&dir, dir.join("sub/loop")).unwrap();
        assert_eq!(list(&dir), ["sub/a.txt"]);
    }

    #[test]
    fn invalid_regex_and_missing_folder_are_errors() {
        let dir = temp_dir().to_string_lossy().into_owned();
        assert!(list_search_files(dir.clone(), "(".into(), true, false).is_err());
        assert!(list_search_files(dir.clone(), "(".into(), false, false).is_ok());
        assert!(list_search_files(format!("{dir}/none"), "x".into(), false, false).is_err());
    }

    #[test]
    fn csv_reports_header_and_data_row() {
        let path = write(
            &temp_dir(),
            "a.csv",
            "id,東京支店\n1,大阪\n2,\"改行\nあり 東京\"\n".as_bytes(),
        );
        let found = search(&path, "東京");
        let places: Vec<_> = found.hits.iter().map(|h| h.place.clone()).collect();
        assert_eq!(
            places,
            [cell(None, 1, "東京支店"), cell(Some(1), 1, "東京支店")]
        );
    }

    #[test]
    fn shift_jis_csv_is_searchable() {
        let text = "名前,住所\n山田太郎,東京都千代田区\n鈴木花子,大阪府大阪市\n";
        let (bytes, _, _) = encoding_rs::SHIFT_JIS.encode(text);
        let path = write(&temp_dir(), "sjis.csv", &bytes);
        assert_eq!(
            search(&path, "千代田").hits[0].place,
            cell(Some(0), 1, "住所")
        );
    }

    #[test]
    fn text_reports_one_hit_per_line_with_context() {
        let path = write(&temp_dir(), "a.log", b"start\r\n  An ERROR, error\r\nend");
        let found = search(&path, "error");
        assert_eq!(found.hits.len(), 1);
        let hit = &found.hits[0];
        assert_eq!(hit.place, HitPlace::Line { line: 1 });
        assert_eq!(
            (&*hit.before, &*hit.matched, &*hit.after),
            ("An ", "ERROR", ", error")
        );
    }

    #[test]
    fn case_sensitivity_and_empty_matches() {
        let path = write(&temp_dir(), "a.txt", b"Folio\nfolio\nxyz");
        let count = |q: &str, regex, case| {
            search_file(path.clone(), q.into(), regex, case, None)
                .unwrap()
                .hits
                .len()
        };
        assert_eq!(count("folio", false, false), 2);
        assert_eq!(count("folio", false, true), 1);
        assert_eq!(count("o*", true, false), 2);
    }

    #[test]
    fn long_lines_are_cut_on_character_boundaries() {
        let line = format!("{}検索{}", "あ".repeat(500), "い".repeat(500));
        let path = write(&temp_dir(), "a.md", line.as_bytes());
        let hit = search(&path, "検索").hits.remove(0);
        assert_eq!(hit.before, format!("…{}", "あ".repeat(BEFORE_CHARS)));
        assert_eq!(hit.after, format!("{}…", "い".repeat(AFTER_CHARS)));
    }

    #[test]
    fn hits_are_capped_per_file() {
        let exact = write(&temp_dir(), "a.txt", "x\n".repeat(MAX_HITS).as_bytes());
        assert!(!search(&exact, "x").truncated);
        let over = write(&temp_dir(), "a.txt", "x\n".repeat(MAX_HITS + 1).as_bytes());
        let found = search(&over, "x");
        assert_eq!(found.hits.len(), MAX_HITS);
        assert!(found.truncated);
    }

    #[test]
    fn binary_and_unsupported_files_are_errors() {
        let dir = temp_dir();
        let run = |path: String| search_file(path, "x".into(), false, false, None);
        assert!(run(write(&dir, "a.txt", b"x\0x")).is_err());
        assert!(run(write(&dir, "a.exe", b"x")).is_err());
        assert!(run(write(&dir, "a.png", b"x")).is_err());
    }

    /// フロント (traceValue.ts) も同じ value-cases.json を読む。
    #[test]
    fn whole_value_follows_the_rules_shared_with_the_frontend() {
        #[derive(serde::Deserialize)]
        struct Case {
            value: String,
            text: String,
            found: bool,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../tests/fixtures/value-cases.json")).unwrap();
        for case in cases {
            assert_eq!(
                WholeValue(case.value.clone()).find_in(&case.text).is_some(),
                case.found,
                "{} / {}",
                case.value,
                case.text
            );
        }
    }

    #[test]
    fn whole_value_skips_partial_matches_in_csv_and_text() {
        let dir = temp_dir();
        let target = WholeValue("ORD-1042".into());
        let run = |path: String| {
            let read = || build_csv_index(&path, None).map(Arc::new);
            search_path(&path, &target, read)
                .unwrap()
                .hits
                .into_iter()
                .map(|h| h.place)
                .collect::<Vec<_>>()
        };
        let csv = write(
            &dir,
            "a.csv",
            b"id,memo\nORD-10421,x\nORD-1042,y\n3,re: ORD-1042.\n",
        );
        assert_eq!(run(csv), [cell(Some(1), 0, "id"), cell(Some(2), 1, "memo")]);
        let log = write(&dir, "a.log", b"id=XORD-1042\nid=ORD-10420 id=ORD-1042,\n");
        assert_eq!(run(log), [HitPlace::Line { line: 1 }]);
    }

    #[test]
    fn finds_files_mentioned_in_logs() {
        let dir = temp_dir();
        let root = dir.join("repo");
        let main = write(&root, "app/src/main.rs", b"");
        let other = write(&root, "lib/src/main.rs", b"");
        let log = write(&root, "logs/a.log", b"");
        let near = write(&root, "logs/near.txt", b"");
        let find = |text: &str| {
            let root = root.to_string_lossy().into_owned();
            find_mentioned_file(text.into(), Some(root), log.clone()).unwrap()
        };
        // 書かれたとおりの場所
        assert_eq!(find("app/src/main.rs"), std::slice::from_ref(&main));
        assert_eq!(
            find("./lib/../app/src/main.rs"),
            std::slice::from_ref(&main)
        );
        assert_eq!(find(&main), std::slice::from_ref(&main));
        assert_eq!(find("b/lib/src/main.rs"), std::slice::from_ref(&other));
        assert_eq!(find("near.txt"), std::slice::from_ref(&near));
        // コンテナの中などの別の場所は、末尾で探す
        assert_eq!(find("/work/app/src/main.rs"), std::slice::from_ref(&main));
        assert_eq!(find("src/main.rs"), [main, other]);
        assert!(find("/work/none.rs").is_empty());
        // フォルダを開いていなければ、書いてあるファイルの近くだけを探す
        let alone = |text: &str| find_mentioned_file(text.into(), None, log.clone()).unwrap();
        assert_eq!(alone("logs/near.txt"), [near]);
        assert!(alone("src/main.rs").is_empty());
    }
}
