//! 表の列ごとの要約。空欄、値の種類、最小と最大、分布、多い値を、ファイル全体から数える。
//!
//! 数値とみなす規則は SQL (sql_commands.rs の csv_number) に合わせる。
//! 値そのものは持たず、ハッシュと初めて出てきた行だけを覚えて、大きなファイルでもメモリを使い過ぎないようにする。

use rusqlite::types::Value;
use serde::Serialize;
use std::collections::hash_map::{DefaultHasher, Entry};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use crate::csv_commands::{
    get_or_build_index, read_rows_from_index, try_parse_entire_number, CsvCache, CsvIndex, Declared,
};
use crate::sql_commands::{header_row, number_in, CANCELLED};
use crate::utils::catch_panic;
use crate::xlsx_commands::{read_sheet_cells, SheetCells, XlsxCell};

/// 数え分ける値の種類の上限。超えたら、それまでに出てきた値だけを数え続ける
const MAX_DISTINCT: usize = 1_000_000;
const MAX_DISTINCT_TOTAL: usize = 5_000_000;
const TOP_VALUES: usize = 10;
const BINS: usize = 20;
/// 数値でない値がこの割合 (1/20) までなら、数値の列に誤りが混ざっているとみなす
const ODD_RATIO: usize = 20;
const MAX_ODD_VALUES: usize = 5;

/// 表の 1 つのセル
enum Cell<'a> {
    Blank,
    /// 値と、数値としての値
    Number(&'a str, f64),
    /// 0600001 や +81... のように、数字でできていても数値にできない値
    Code(&'a str),
    Text(&'a str),
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Counted {
    value: String,
    count: usize,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Bin {
    from: f64,
    to: f64,
    count: usize,
}

#[derive(Debug, Default, Serialize)]
pub struct Profile {
    /// 何列目か (0 始まり)
    index: usize,
    /// "number" | "date" | "text" | "empty"
    kind: &'static str,
    blank: usize,
    distinct: usize,
    /// 種類が多すぎて、distinct より多いことしか分からない
    distinct_capped: bool,
    /// ファイルに書かれたままの、最小と最大の値。数値と日付の列だけ
    min: Option<String>,
    max: Option<String>,
    mean: Option<f64>,
    bins: Vec<Bin>,
    /// 2 回以上出てくる値。多い順
    top: Vec<Counted>,
    /// 数値の列に混ざっている、数値でない値の数と例
    odd: usize,
    odd_values: Vec<Counted>,
    /// 前後に空白のある値の数
    padded: usize,
}

#[derive(Debug, Serialize)]
pub struct Profiles {
    rows: usize,
    columns: Vec<Profile>,
    elapsed_ms: u64,
}

struct Seen {
    count: u32,
    first_row: u32,
}

#[derive(Default)]
struct Tally {
    filled: usize,
    numbers: usize,
    codes: usize,
    padded: usize,
    seen: HashMap<u64, Seen>,
    capped: bool,
    odd: Vec<Counted>,
    sum: f64,
    min: Option<(f64, i128, String)>,
    max: Option<(f64, i128, String)>,
    /// 倍精度で表せない整数と、小数。両方あると、SQL では文字の列になる
    big: bool,
    fraction: bool,
    /// すべての値がこの形の日付
    date: Option<DateShape>,
    not_date: bool,
    min_date: Option<String>,
    max_date: Option<String>,
}

/// 文字として並べれば日付の順になる書き方
#[derive(Clone, Copy, PartialEq)]
struct DateShape {
    separator: u8,
    len: usize,
}

fn date_shape(text: &str) -> Option<DateShape> {
    let b = text.as_bytes();
    let digits = |range: std::ops::Range<usize>| {
        b.get(range)
            .is_some_and(|s| s.iter().all(u8::is_ascii_digit))
    };
    let separator = *b.get(4)?;
    let is_date = digits(0..4)
        && matches!(separator, b'-' | b'/')
        && b.get(7) == Some(&separator)
        && digits(5..7)
        && digits(8..10)
        && (b.len() == 10 || matches!(b[10], b' ' | b'T'))
        // 時差が書かれた時刻は、文字の順が時刻の順にならない
        && b[10..].iter().all(|c| matches!(c, b'0'..=b'9' | b':' | b'.' | b' ' | b'T'));
    is_date.then_some(DateShape {
        separator,
        len: b.len(),
    })
}

fn hash_of(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

impl Tally {
    /// room は、すべての列を合わせて、あと何種類まで覚えられるか
    fn add(&mut self, row: usize, cell: Cell, room: &mut usize) {
        let text = match cell {
            Cell::Blank => return,
            Cell::Number(text, _) | Cell::Code(text) | Cell::Text(text) => text,
        };
        self.filled += 1;
        self.padded += usize::from(text.trim().len() != text.len());
        let known = self.seen.len();
        match self.seen.entry(hash_of(text)) {
            Entry::Occupied(mut seen) => {
                let seen = seen.get_mut();
                seen.count = seen.count.saturating_add(1);
            }
            Entry::Vacant(_) if known >= MAX_DISTINCT || *room == 0 => self.capped = true,
            Entry::Vacant(empty) => {
                *room -= 1;
                empty.insert(Seen {
                    count: 1,
                    first_row: row as u32,
                });
            }
        }
        match cell {
            Cell::Number(text, n) => self.add_number(text, n),
            Cell::Code(_) => self.codes += 1,
            _ => {
                if let Some(odd) = self.odd.iter_mut().find(|o| o.value == text) {
                    odd.count += 1;
                } else if self.odd.len() < MAX_ODD_VALUES {
                    self.odd.push(Counted {
                        value: text.to_string(),
                        count: 1,
                    });
                }
            }
        }
        self.add_date(text);
    }

    fn add_number(&mut self, text: &str, n: f64) {
        self.numbers += 1;
        self.sum += n;
        self.fraction |= n.fract() != 0.0;
        self.big |= n.abs() > (1u64 << 53) as f64;
        // 桁の多い整数は、倍精度では大小を比べられないことがある
        let exact = || text.replace(',', "").parse().unwrap_or(0);
        let beats = |old: &Option<(f64, i128, String)>, less: bool| match old {
            None => true,
            Some((m, whole, _)) if *m == n => {
                let new = exact();
                new != *whole && (new < *whole) == less
            }
            Some((m, ..)) => (n < *m) == less,
        };
        if beats(&self.min, true) {
            self.min = Some((n, exact(), text.to_string()));
        }
        if beats(&self.max, false) {
            self.max = Some((n, exact(), text.to_string()));
        }
    }

    fn add_date(&mut self, text: &str) {
        if self.not_date {
            return;
        }
        let shape = date_shape(text);
        if shape.is_none() || self.date.is_some_and(|d| Some(d) != shape) {
            self.not_date = true;
            return;
        }
        self.date = shape;
        if self.min_date.as_deref().is_none_or(|min| text < min) {
            self.min_date = Some(text.to_string());
        }
        if self.max_date.as_deref().is_none_or(|max| text > max) {
            self.max_date = Some(text.to_string());
        }
    }

    /// 数値でない値
    fn odd_count(&self) -> usize {
        self.filled - self.numbers
    }

    fn is_number(&self) -> bool {
        // 頭にゼロの付いた番号が 1 つでもあれば、番号の列とみなす
        self.numbers > 0
            && self.codes == 0
            && !(self.big && self.fraction)
            && self.odd_count() * ODD_RATIO <= self.filled
    }

    fn range(&self) -> Option<(f64, f64)> {
        match (&self.min, &self.max) {
            (Some((min, ..)), Some((max, ..))) if self.is_number() => Some((*min, *max)),
            _ => None,
        }
    }

    fn bins(&self) -> Vec<Bin> {
        let Some((min, max)) = self.range().filter(|(min, max)| (max - min).is_finite()) else {
            return Vec::new();
        };
        let span = max - min;
        if span == 0.0 {
            return Vec::new();
        }
        // 整数は、どの棒にも同じ数の整数が入る幅にする。種類が少なければ 1 つの値が 1 本になる
        let (width, count, gap) = if self.fraction {
            (span / BINS as f64, BINS, 0.0)
        } else {
            let width = ((span + 1.0) / BINS as f64).ceil();
            (width, ((span + 1.0) / width).ceil() as usize, 1.0)
        };
        (0..count)
            .map(|i| Bin {
                from: min + width * i as f64,
                to: (min + width * (i + 1) as f64 - gap).min(max),
                count: 0,
            })
            .collect()
    }
}

fn bin_of(bins: &[Bin], n: f64) -> usize {
    let first = bins[0].from;
    let width = bins[1].from - first;
    (((n - first) / width) as usize).min(bins.len() - 1)
}

/// 行を順に渡して数える。scan は、渡された関数に (行, 列, セル) を渡し、行の数を返す
fn profile(
    width: usize,
    scan: impl Fn(&mut dyn FnMut(usize, usize, Cell)) -> Result<usize, String>,
    text_at: impl Fn(usize, usize) -> Result<String, String>,
) -> Result<(usize, Vec<Profile>), String> {
    let mut tallies: Vec<Tally> = (0..width).map(|_| Tally::default()).collect();
    let mut room = MAX_DISTINCT_TOTAL;
    let rows = scan(&mut |row, col, cell| {
        if let Some(tally) = tallies.get_mut(col) {
            tally.add(row, cell, &mut room);
        }
    })?;
    let mut bins: Vec<Vec<Bin>> = tallies.iter().map(Tally::bins).collect();
    if bins.iter().any(|b| !b.is_empty()) {
        // 幅は最小と最大が分かってから決まるので、もう 1 度読む
        scan(&mut |_, col, cell| {
            if let (Cell::Number(_, n), Some(bins)) = (cell, bins.get_mut(col)) {
                if !bins.is_empty() {
                    let at = bin_of(bins, n);
                    bins[at].count += 1;
                }
            }
        })?;
    }
    let mut columns = Vec::with_capacity(width);
    for (index, (tally, bins)) in tallies.into_iter().zip(bins).enumerate() {
        let is_number = tally.is_number();
        let is_date = !is_number && tally.date.is_some() && !tally.not_date;
        let mut repeated: Vec<&Seen> = tally.seen.values().filter(|s| s.count > 1).collect();
        repeated.sort_by_key(|s| (std::cmp::Reverse(s.count), s.first_row));
        let top = repeated
            .into_iter()
            .take(TOP_VALUES)
            .map(|s| {
                Ok(Counted {
                    value: text_at(s.first_row as usize, index)?,
                    count: s.count as usize,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let odd = if is_number { tally.odd_count() } else { 0 };
        let (min, max) = if is_number {
            (tally.min.map(|m| m.2), tally.max.map(|m| m.2))
        } else if is_date {
            (tally.min_date, tally.max_date)
        } else {
            (None, None)
        };
        columns.push(Profile {
            index,
            kind: match () {
                _ if tally.filled == 0 => "empty",
                _ if is_number => "number",
                _ if is_date => "date",
                _ => "text",
            },
            blank: rows - tally.filled,
            distinct: tally.seen.len(),
            distinct_capped: tally.capped,
            min,
            max,
            mean: is_number.then_some(tally.sum / tally.numbers as f64),
            bins,
            top,
            odd,
            odd_values: if odd > 0 { tally.odd } else { Vec::new() },
            padded: tally.padded,
        });
    }
    Ok((rows, columns))
}

fn csv_cell<'a>(index: &CsvIndex, col: usize, text: &'a str) -> Cell<'a> {
    if text.trim().is_empty() {
        return Cell::Blank;
    }
    let known = index.declared(col);
    if matches!(known, Some(Declared::Text | Declared::Boolean)) {
        return Cell::Text(text);
    }
    match number_in(index, col, text) {
        Some(Value::Integer(n)) => Cell::Number(text, n as f64),
        Some(Value::Real(n)) => Cell::Number(text, n),
        _ if known.is_none() && try_parse_entire_number(text).is_some() => Cell::Code(text),
        _ => Cell::Text(text),
    }
}

fn profile_csv(
    index: &CsvIndex,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(usize, Vec<Profile>), String> {
    let scan = |visit: &mut dyn FnMut(usize, usize, Cell)| {
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(index.delimiter)
            .has_headers(false)
            .flexible(true)
            .from_reader(&index.content.as_bytes()[index.row_offsets[0]..]);
        let mut record = csv::StringRecord::new();
        let mut rows = 0;
        while reader.read_record(&mut record).map_err(|e| e.to_string())? {
            if rows % 4096 == 0 {
                check()?;
            }
            for (col, text) in record.iter().enumerate() {
                visit(rows, col, csv_cell(index, col, text));
            }
            rows += 1;
        }
        Ok(rows)
    };
    let text_at = |row, col: usize| {
        let mut found = read_rows_from_index(index, row, 1)?;
        Ok(found
            .pop()
            .and_then(|mut r| (col < r.len()).then(|| r.swap_remove(col)))
            .unwrap_or_default())
    };
    profile(index.headers.len(), scan, text_at)
}

fn sheet_cell(cell: &XlsxCell) -> Cell<'_> {
    let text = cell.value.as_str();
    if text.trim().is_empty() {
        return Cell::Blank;
    }
    if !matches!(cell.cell_type.as_str(), "number" | "integer") {
        return Cell::Text(text);
    }
    // 0600001 のように見せている番号は、数値として集計しない
    let digits = text.strip_prefix('-').unwrap_or(text).as_bytes();
    if digits.len() > 1 && digits[0] == b'0' && digits[1].is_ascii_digit() {
        return Cell::Code(text);
    }
    match cell.raw.parse() {
        Ok(n) => Cell::Number(text, n),
        Err(_) => Cell::Text(text),
    }
}

/// 見出しと数え方は SQL と同じ。書式だけが残った空の行は、行に数えない
fn profile_sheet(
    sheet: &SheetCells,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(usize, Vec<Profile>), String> {
    let first = header_row(&sheet.cells, sheet.frozen_rows).map_or(0, |row| row + 1);
    let scan = |visit: &mut dyn FnMut(usize, usize, Cell)| {
        let (mut rows, mut last) = (0, None);
        for (n, (row, col, cell)) in sheet.cells.iter().enumerate() {
            if n % 65_536 == 0 {
                check()?;
            }
            let cell = sheet_cell(cell);
            if *row < first || matches!(cell, Cell::Blank) {
                continue;
            }
            if last.replace(*row) != Some(*row) {
                rows += 1;
            }
            visit(*row, *col, cell);
        }
        Ok(rows)
    };
    let text_at = |row, col| {
        let at = sheet
            .cells
            .binary_search_by_key(&(row, col), |(r, c, _)| (*r, *c));
        Ok(at.map_or_else(|_| String::new(), |i| sheet.cells[i].2.value.clone()))
    };
    profile(sheet.cols, scan, text_at)
}

/// 計算している依頼の番号。変わったら、前の計算は止まる
#[derive(Default)]
pub struct ProfileState(AtomicU64);

/// 列ごとの要約。job は依頼ごとに違う番号で、次の依頼か中止が来たら前のものを止める
#[tauri::command(async)]
pub fn profile_columns(
    path: String,
    delimiter: Option<String>,
    sheet: Option<String>,
    job: u64,
    state: tauri::State<'_, ProfileState>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<Profiles, String> {
    state.0.store(job, Ordering::SeqCst);
    let keep_going = || state.0.load(Ordering::SeqCst) == job;
    let check = || {
        keep_going()
            .then_some(())
            .ok_or_else(|| CANCELLED.to_string())
    };
    catch_panic(|| {
        let started = Instant::now();
        let (rows, columns) = match sheet {
            Some(sheet) => {
                let cells = read_sheet_cells(&path, &sheet, keep_going)?;
                profile_sheet(&cells.ok_or(CANCELLED)?, &check)?
            }
            None => profile_csv(&*get_or_build_index(&cache, &path, delimiter)?, &check)?,
        };
        Ok(Profiles {
            rows,
            columns,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    })
}

/// 計算を止める。次の計算が始まっていれば、そちらは止めない
#[tauri::command(async)]
pub fn cancel_profile(job: u64, state: tauri::State<'_, ProfileState>) {
    let _ = state
        .0
        .compare_exchange(job, 0, Ordering::SeqCst, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_commands::build_index_from_content;

    fn csv(content: &str) -> (usize, Vec<Profile>) {
        let index = build_index_from_content("a.csv", content.to_string(), "UTF-8".into(), b',');
        profile_csv(&index.unwrap(), &|| Ok(())).unwrap()
    }

    fn counted(list: &[Counted]) -> Vec<(&str, usize)> {
        list.iter().map(|c| (c.value.as_str(), c.count)).collect()
    }

    #[test]
    fn counts_blanks_kinds_and_values_of_the_whole_file() {
        let (rows, columns) = csv(
            "n,店,日\n3,東京,2026-01-05\n-1.5,大阪,2025-12-31\n,東京,\n\"1,200\", ,2026-02-01\n",
        );
        assert_eq!(rows, 4);
        let [n, shop, day] = &columns[..] else {
            panic!()
        };
        assert_eq!((n.kind, n.blank, n.distinct), ("number", 1, 3));
        assert_eq!(n.min.as_deref(), Some("-1.5"));
        assert_eq!(n.max.as_deref(), Some("1,200"));
        assert_eq!(n.mean, Some(1201.5 / 3.0));
        assert_eq!(n.bins.iter().map(|b| b.count).sum::<usize>(), 3);
        assert_eq!((shop.kind, shop.blank, shop.distinct), ("text", 1, 2));
        assert_eq!(counted(&shop.top), [("東京", 2)]);
        assert_eq!(
            (day.kind, day.min.as_deref(), day.max.as_deref()),
            ("date", Some("2025-12-31"), Some("2026-02-01"))
        );
    }

    #[test]
    fn padded_codes_are_not_numbers_but_a_few_mistakes_are_reported() {
        let mut content = "郵便,数,混在\n".to_string();
        for i in 0..40 {
            let zip = if i == 0 {
                "0600001".into()
            } else {
                format!("{}", 1_000_000 + i)
            };
            let n = if i == 7 {
                "不明".into()
            } else {
                i.to_string()
            };
            let mixed = if i % 3 == 0 {
                "なし".into()
            } else {
                i.to_string()
            };
            content += &format!("{zip},{n},{mixed}\n");
        }
        let (_, columns) = csv(&content);
        assert_eq!(
            (columns[0].kind, columns[0].min.as_ref(), columns[0].odd),
            ("text", None, 0)
        );
        assert_eq!((columns[1].kind, columns[1].odd), ("number", 1));
        assert_eq!(counted(&columns[1].odd_values), [("不明", 1)]);
        assert_eq!(columns[1].bins.iter().map(|b| b.count).sum::<usize>(), 39);
        assert_eq!(columns[2].kind, "text");
        // 桁の多い整数も、下の桁まで比べる
        let (_, big) = csv("id\n9007199254740995\n9007199254740993\n9007199254740994\n");
        assert_eq!(big[0].min.as_deref(), Some("9007199254740993"));
        assert_eq!(big[0].max.as_deref(), Some("9007199254740995"));
    }

    #[test]
    fn few_whole_numbers_get_one_bar_each() {
        let (_, columns) = csv("評価,同じ\n1,5\n5,5\n5,5\n3,5\n");
        let bins: Vec<_> = columns[0]
            .bins
            .iter()
            .map(|b| (b.from, b.to, b.count))
            .collect();
        assert_eq!(
            bins,
            [
                (1.0, 1.0, 1),
                (2.0, 2.0, 0),
                (3.0, 3.0, 1),
                (4.0, 4.0, 0),
                (5.0, 5.0, 2)
            ]
        );
        assert!(columns[1].bins.is_empty());
    }

    #[test]
    fn reads_a_sheet_by_its_shown_values() {
        let cell =
            |r: &str, v: &str| format!(r#"<c r="{r}" t="inlineStr"><is><t>{v}</t></is></c>"#);
        let body = format!(
            r#"<sheetData><row r="1">{}{}</row><row r="2"><c r="A2"><v>3</v></c>{}</row><row r="3"><c r="A3"><v>7</v></c></row></sheetData>"#,
            cell("A1", "数"),
            cell("B1", "店"),
            cell("B2", "東京"),
        );
        let path = crate::xlsx_commands::tests::write_test_xlsx("profile", "<xf/>", &body);
        let sheet = read_sheet_cells(path.to_str().unwrap(), "Sheet1", || true)
            .unwrap()
            .unwrap();
        std::fs::remove_file(path).unwrap();
        let (rows, columns) = profile_sheet(&sheet, &|| Ok(())).unwrap();
        assert_eq!(
            (rows, columns[0].kind, columns[0].mean),
            (2, "number", Some(5.0))
        );
        assert_eq!((columns[1].blank, columns[1].distinct), (1, 1));
    }

    #[test]
    fn whole_numbers_share_the_bars_evenly() {
        let rows: String = (0..100).map(|i| format!("{}\n", i % 50)).collect();
        let (_, columns) = csv(&format!("n\n{rows}"));
        let bins: Vec<_> = columns[0]
            .bins
            .iter()
            .map(|b| (b.from, b.to, b.count))
            .collect();
        assert_eq!(bins.len(), 17);
        assert!(bins[..16]
            .iter()
            .all(|(from, to, n)| to - from == 2.0 && *n == 6));
        assert_eq!(bins[16], (48.0, 49.0, 4));
    }

    #[test]
    fn stops_when_cancelled() {
        let index =
            build_index_from_content("a.csv", "a\n1\n".into(), "UTF-8".into(), b',').unwrap();
        assert_eq!(
            profile_csv(&index, &|| Err(CANCELLED.into())).unwrap_err(),
            CANCELLED
        );
    }
}
