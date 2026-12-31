//! オブジェクトの配列の JSON と JSON Lines を、CSV に直して表として扱う。
//!
//! CSV にしておけば、表示、並べ替え、絞り込み、検索、SQL は CSV の処理をそのまま使える。

use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;
use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::path::Path;

use crate::utils::{assert_regular_file, decode_file};

pub(crate) const JSON_TABLE_EXTENSIONS: &[&str] = &["json", "jsonl", "ndjson"];

const MAX_JSON_SIZE: u64 = 200 * 1024 * 1024;
/// これより深い入れ子は広げず、JSON の文字のまま 1 つのセルに入れる
const MAX_DEPTH: usize = 8;
/// ID をキーにしたデータなど、列が際限なく増えるものを断る (SQLite の列の上限と同じ)
const MAX_COLUMNS: usize = 2_000;
const MAX_CELLS: usize = 50_000_000;

pub(crate) struct JsonTable {
    pub csv: String,
    pub encoding: String,
    /// 除いた行や、どの配列を表にしたかの説明
    pub note: Option<String>,
}

fn has_extension(path: &str, allowed: &[&str]) -> bool {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| allowed.iter().any(|a| a.eq_ignore_ascii_case(ext)))
}

pub(crate) fn is_json(path: &str) -> bool {
    has_extension(path, JSON_TABLE_EXTENSIONS)
}

pub(crate) fn is_lines(path: &str) -> bool {
    is_json(path) && !has_extension(path, &["json"])
}

pub(crate) fn read(path: &str) -> Result<(String, String), String> {
    let size = assert_regular_file(Path::new(path))?;
    if size > MAX_JSON_SIZE {
        return Err("扱える JSON は 200 MB までです".into());
    }
    let raw = fs::read(path).map_err(|e| e.to_string())?;
    let body = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw);
    Ok(match std::str::from_utf8(body) {
        Ok(text) => (text.to_string(), "UTF-8".into()),
        Err(_) => decode_file(&raw),
    })
}

pub(crate) fn read_table(path: &str) -> Result<JsonTable, String> {
    let (text, encoding) = read(path)?;
    let (csv, note) = to_csv(&text, is_lines(path))?;
    Ok(JsonTable {
        csv,
        encoding,
        note,
    })
}

/// 表にできる形かどうかだけを、中身を直さずに調べる
pub(crate) fn check(path: &str) -> Result<(), String> {
    if is_lines(path) {
        return Ok(());
    }
    let (text, _) = read(path)?;
    find_rows(&text).map(|_| ())
}

// ─── 読み取り ─────────────────────────────────────────────────────────────────

/// オブジェクトのキーと値。値は書かれたままの文字で持ち、大きな整数を丸めない
struct Entries<'a>(Vec<(String, &'a RawValue)>);

impl<'de: 'a, 'a> Deserialize<'de> for Entries<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EntriesVisitor;
        impl<'de> Visitor<'de> for EntriesVisitor {
            type Value = Entries<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(Entries(entries))
            }
        }
        deserializer.deserialize_map(EntriesVisitor)
    }
}

fn entries(raw: &RawValue) -> Option<Vec<(String, &RawValue)>> {
    let object = raw.get().starts_with('{');
    object.then(|| serde_json::from_str::<Entries>(raw.get()).ok().map(|e| e.0))?
}

pub(crate) fn syntax_error(e: &serde_json::Error) -> String {
    format!(
        "JSON として読めません ({} 行目の {} 文字目)",
        e.line(),
        e.column()
    )
}

type Found<'a> = (String, Vec<&'a RawValue>);

/// 表にする配列を探す。最上位が配列でなければ、中にあるオブジェクトの配列を使う
fn find_rows(text: &str) -> Result<Found<'_>, String> {
    if text.trim().is_empty() {
        return Err("データがありません".into());
    }
    let root: &RawValue = serde_json::from_str(text).map_err(|e| syntax_error(&e))?;
    let mut found = Vec::new();
    collect_arrays(root, String::new(), 0, &mut found);
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err("表にできるのは、オブジェクトの配列だけです。このファイルにはありません".into()),
        n => {
            let names: Vec<String> = found
                .iter()
                .take(5)
                .map(|(name, _)| format!("「{name}」"))
                .collect();
            Err(format!(
                "オブジェクトの配列が {n} 個あり、どれを表にするか決められません ({}{})",
                names.join("、"),
                if n > 5 { " など" } else { "" }
            ))
        }
    }
}

fn collect_arrays<'a>(raw: &'a RawValue, label: String, depth: usize, found: &mut Vec<Found<'a>>) {
    if raw.get().starts_with('[') {
        let items: Vec<&RawValue> = serde_json::from_str(raw.get()).unwrap_or_default();
        if items.iter().any(|item| item.get().starts_with('{')) {
            found.push((label, items));
        }
    } else if depth < MAX_DEPTH {
        for (key, value) in entries(raw).unwrap_or_default() {
            let label = if label.is_empty() {
                key
            } else {
                format!("{label}.{key}")
            };
            collect_arrays(value, label, depth + 1, found);
        }
    }
}

// ─── 表にする ─────────────────────────────────────────────────────────────────

struct Cell {
    /// キーをたどった場所。"user.name" というキーと、user の中の name を区別する
    path: Vec<String>,
    value: String,
}

fn flatten(raw: &RawValue, path: &mut Vec<String>, cells: &mut Vec<Cell>) {
    let text = raw.get();
    if path.len() < MAX_DEPTH {
        if let Some(entries) = entries(raw).filter(|e| !e.is_empty()) {
            for (key, value) in entries {
                path.push(key);
                flatten(value, path, cells);
                path.pop();
            }
            return;
        }
    }
    let value = match text.as_bytes().first() {
        Some(b'"') => serde_json::from_str(text).unwrap_or_else(|_| text.to_string()),
        Some(b'n') => String::new(),
        Some(b'{' | b'[') => compact(text),
        _ => text.to_string(),
    };
    cells.push(Cell {
        path: path.clone(),
        value,
    });
}

/// 文字列の外の空白を除く。数値は書かれたまま残す
fn compact(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    let mut in_string = false;
    let mut escaped = false;
    for c in json.chars() {
        if in_string {
            in_string = escaped || c != '"';
            escaped = !escaped && c == '\\';
        } else if c == '"' {
            in_string = true;
        } else if c.is_ascii_whitespace() {
            continue;
        }
        out.push(c);
    }
    out
}

/// 除いたものの数と、最初の場所 (1 始まり)
#[derive(Default)]
struct Skipped {
    count: usize,
    first: usize,
}

impl Skipped {
    fn add(&mut self, place: usize) {
        if self.count == 0 {
            self.first = place;
        }
        self.count += 1;
    }

    fn note(&self, what: &str, unit: &str) -> Option<String> {
        (self.count > 0).then(|| {
            format!(
                "{what}を {} {unit}除いています (最初は {} {unit}目)",
                self.count, self.first
            )
        })
    }
}

#[derive(Default)]
struct Builder {
    columns: HashMap<Vec<String>, usize>,
    names: Vec<String>,
    rows: Vec<Vec<(usize, String)>>,
}

impl Builder {
    fn push(&mut self, object: &RawValue) -> Result<(), String> {
        let mut cells = Vec::new();
        if entries(object).is_some_and(|e| !e.is_empty()) {
            flatten(object, &mut Vec::new(), &mut cells);
        }
        let mut row = Vec::with_capacity(cells.len());
        for Cell { path, value } in cells {
            let next = self.names.len();
            let column = match self.columns.get(&path) {
                Some(&column) => column,
                None if next == MAX_COLUMNS => {
                    return Err(format!(
                        "キーの種類が {MAX_COLUMNS} を超えるため、表にできません"
                    ))
                }
                None => {
                    self.names.push(path.join("."));
                    self.columns.insert(path, next);
                    next
                }
            };
            row.push((column, value));
        }
        self.rows.push(row);
        Ok(())
    }

    fn into_csv(self) -> Result<String, String> {
        let width = self.names.len();
        if width == 0 {
            return Err("表にできる項目がありません".into());
        }
        if width.saturating_mul(self.rows.len()) > MAX_CELLS {
            return Err("行と列が多すぎるため、表にできません".into());
        }
        let mut writer = csv::Writer::from_writer(Vec::new());
        writer
            .write_record(&self.names)
            .map_err(|e| e.to_string())?;
        for row in self.rows {
            let mut record = vec![""; width];
            // 同じキーが 2 度書かれていたら、後のものを使う (JSON.parse と同じ)
            for (column, value) in &row {
                record[*column] = value;
            }
            writer.write_record(record).map_err(|e| e.to_string())?;
        }
        let bytes = writer.into_inner().map_err(|e| e.to_string())?;
        String::from_utf8(bytes).map_err(|e| e.to_string())
    }
}

fn to_csv(text: &str, lines: bool) -> Result<(String, Option<String>), String> {
    let mut builder = Builder::default();
    let mut broken = Skipped::default();
    let mut others = Skipped::default();
    let mut notes = Vec::new();
    if lines {
        for (i, line) in text.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<&RawValue>(line) {
                Ok(raw) if entries(raw).is_some() => builder.push(raw)?,
                Ok(raw) if !raw.get().starts_with('{') => others.add(i + 1),
                _ => broken.add(i + 1),
            }
        }
        notes.extend(broken.note("JSON として読めない行", "行"));
        notes.extend(others.note("オブジェクトでない行", "行"));
        if builder.rows.is_empty() {
            return Err(match notes.is_empty() {
                true => "データがありません".into(),
                false => format!("表にできる行がありません。{}", notes.join("。")),
            });
        }
    } else {
        let (label, items) = find_rows(text)?;
        if !label.is_empty() {
            notes.push(format!("「{label}」の配列を表にしています"));
        }
        for (i, item) in items.into_iter().enumerate() {
            match entries(item) {
                Some(_) => builder.push(item)?,
                None => others.add(i + 1),
            }
        }
        notes.extend(others.note("オブジェクトでない項目", "件"));
    }
    let note = (!notes.is_empty()).then(|| notes.join("。"));
    Ok((builder.into_csv()?, note))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &str, lines: bool) -> Vec<Vec<String>> {
        let (csv, _) = to_csv(text, lines).unwrap();
        csv::ReaderBuilder::new()
            .has_headers(false)
            .from_reader(csv.as_bytes())
            .records()
            .map(|r| r.unwrap().iter().map(str::to_string).collect())
            .collect()
    }

    #[test]
    fn merges_keys_and_expands_nested_objects() {
        let table = rows(
            r#"[{"id": 1, "user": {"name": "a", "tags": [1, "x y"]}},
                {"id": 2, "extra": true, "user": null},
                {"user": {"name": "b\nc", "geo": {"lat": 1.50}}, "empty": {}}]"#,
            false,
        );
        assert_eq!(
            table,
            [
                [
                    "id",
                    "user.name",
                    "user.tags",
                    "extra",
                    "user",
                    "user.geo.lat",
                    "empty"
                ],
                ["1", "a", r#"[1,"x y"]"#, "", "", "", ""],
                ["2", "", "", "true", "", "", ""],
                ["", "b\nc", "", "", "", "1.50", "{}"],
            ]
        );
    }

    #[test]
    fn keeps_numbers_as_written() {
        let table = rows(r#"[{"id": 12345678901234567890, "x": 1e400}]"#, false);
        assert_eq!(table[1], ["12345678901234567890", "1e400"]);
    }

    #[test]
    fn keeps_dotted_keys_apart_from_nested_ones() {
        let table = rows(r#"[{"a.b": 1, "a": {"b": 2}}]"#, false);
        assert_eq!(table, [["a.b", "a.b"], ["1", "2"]]);
    }

    #[test]
    fn skips_broken_lines_and_says_so() {
        let text = "{\"a\":1}\n{\"a\":\n\n{\"a\":3}\r\n[1]\n{\"a\":4";
        assert_eq!(rows(text, true), [["a"], ["1"], ["3"]]);
        let (_, note) = to_csv(text, true).unwrap();
        let note = note.unwrap();
        assert!(note.contains("読めない行を 2 行除いています (最初は 2 行目)"));
        assert!(note.contains("オブジェクトでない行を 1 行"));
        assert!(to_csv("x\ny", true)
            .unwrap_err()
            .contains("表にできる行がありません"));
    }

    #[test]
    fn keeps_rows_without_values() {
        assert_eq!(
            rows("{\"a\":null}\n{}\n{\"a\":\"\"}", true),
            [["a"], [""], [""], [""]]
        );
    }

    #[test]
    fn uses_the_only_array_inside() {
        let (csv, note) = to_csv(
            r#"{"total": 1, "errors": [], "data": {"items": [{"a": 1}, 5]}}"#,
            false,
        )
        .unwrap();
        assert_eq!(csv, "a\n1\n");
        let note = note.unwrap();
        assert!(note.contains("「data.items」"));
        assert!(note.contains("オブジェクトでない項目を 1 件"));
    }

    #[test]
    fn explains_why_it_is_not_a_table() {
        let reason = |text: &str| to_csv(text, false).unwrap_err();
        assert!(reason(r#"{"a": 1}"#).contains("オブジェクトの配列だけ"));
        assert!(reason("[1, 2]").contains("オブジェクトの配列だけ"));
        assert!(reason(r#"{"a": [{"x": 1}], "b": [{"y": 1}]}"#).contains("「a」、「b」"));
        assert!(reason("[{\"a\": 1},\n{]").contains("2 行目"));
        assert!(reason(" ").contains("データがありません"));
        assert!(reason("[{}]").contains("項目がありません"));
        let many: Vec<String> = (0..=MAX_COLUMNS).map(|i| format!("\"k{i}\": 1")).collect();
        assert!(reason(&format!("[{{{}}}]", many.join(","))).contains("超えるため"));
    }

    #[test]
    fn stops_expanding_very_deep_values() {
        let deep = format!("[{}1{}]", "{\"a\":".repeat(500), "}".repeat(500));
        let table = rows(&deep, false);
        assert_eq!(table[0], ["a.a.a.a.a.a.a.a"]);
        assert!(table[1][0].starts_with("{\"a\":{"));
    }
}
