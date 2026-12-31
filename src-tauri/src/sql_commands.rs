//! 開いている CSV / TSV / Excel / JSON / SQLite を SQL の表として扱う。
//!
//! SQLite の一時データベースへ、問い合わせに出てきた表だけを写してから実行する。
//! SQLite のファイルは写さずに、読み取り専用でつなぐ。
//! 元のファイルは読むだけで、利用者の SQL も SELECT だけを許可する。

use icu_normalizer::ComposingNormalizerBorrowed;
use rusqlite::config::DbConfig;
use rusqlite::functions::FunctionFlags;
use rusqlite::hooks::{AuthAction, Authorization};
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params_from_iter, Connection, Statement};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::csv_commands::{
    file_stamp, get_or_build_index, try_parse_entire_number, write_csv_export, CsvCache, CsvIndex,
    Declared, ExportEncoding, FileStamp,
};
use crate::json_table;
use crate::number_trace;
use crate::sqlite_commands::{explain, is_sqlite, list_tables, readonly_uri, wal_stamp};
use crate::utils::catch_panic;
use crate::xlsx_commands::{column_letters, read_sheet_cells, read_xlsx, SheetCells, XlsxCell};

/// 画面に出す結果の上限。全件は CSV への書き出しで取り出せる
const MAX_RESULT_ROWS: usize = 10_000;
const MAX_RESULT_BYTES: usize = 32 * 1024 * 1024;
/// SQLite の既定の上限 (SQLITE_MAX_COLUMN)
const MAX_COLUMNS: usize = 2_000;
/// 数字の逆引きで、一度にメモリへ載せるセルの上限
const MAX_TRACE_CELLS: usize = 20_000_000;
pub(crate) const CANCELLED: &str = "中止しました";
const ONLY_SELECT: &str = "実行できるのは SELECT だけです。ファイルは変更できません";

// ─── フロントとやり取りする型 ─────────────────────────────────────────────────

#[derive(Debug, Deserialize, Clone)]
pub struct SqlFile {
    pub path: String,
    /// CSV の区切り文字。None なら自動判定
    pub delimiter: Option<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SqlTable {
    pub name: String,
    /// SQL にそのまま書ける形 (必要なら "" で囲む)
    pub sql: String,
    pub path: String,
    /// Excel のシート名か、SQLite の表の名前
    pub sheet: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SqlFileError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct SqlTables {
    pub tables: Vec<SqlTable>,
    pub errors: Vec<SqlFileError>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SqlColumn {
    pub name: String,
    /// SQL にそのまま書ける形 (必要なら "" で囲む)
    pub sql: String,
    /// "integer" | "real" | "text" | "mixed"
    pub kind: &'static str,
}

#[derive(Debug, Serialize, Clone)]
pub struct SqlTableInfo {
    pub columns: Vec<SqlColumn>,
    pub rows: usize,
}

#[derive(Debug, Serialize)]
pub struct SqlResult {
    pub columns: Vec<String>,
    /// NULL は None
    pub rows: Vec<Vec<Option<String>>>,
    /// 上限を超えたので、先頭だけを返した
    pub truncated: bool,
    pub elapsed_ms: u64,
}

// ─── 中止 ─────────────────────────────────────────────────────────────────────

/// 中止するたびに epoch を進める。処理は、受け付けた時点の epoch から変わっていたら止まる。
/// 順番を待っている処理も、待っている間の中止で止まる。
#[derive(Default)]
struct Control {
    epoch: AtomicU64,
    running: AtomicU64,
    /// 後始末の間は、中止されていても SQLite を止めない
    cleaning: AtomicBool,
    /// 利用者の SQL を準備している間だけ、SELECT 以外を拒否する
    user_sql: AtomicBool,
    /// 時間の上限があるとき、これを過ぎたら中止とみなす
    deadline: Mutex<Option<Instant>>,
}

impl Control {
    fn cancelled(&self) -> bool {
        !self.cleaning.load(Ordering::Relaxed)
            && (self.epoch.load(Ordering::Relaxed) != self.running.load(Ordering::Relaxed)
                || self.is_late())
    }

    fn is_late(&self) -> bool {
        let deadline = self.deadline.lock().unwrap_or_else(|e| e.into_inner());
        deadline.is_some_and(|at| Instant::now() > at)
    }

    fn set_deadline(&self, at: Option<Instant>) {
        *self.deadline.lock().unwrap_or_else(|e| e.into_inner()) = at;
    }

    fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err(CANCELLED.to_string())
        } else {
            Ok(())
        }
    }
}

#[derive(Default)]
pub struct SqlState {
    engine: Mutex<Option<Engine>>,
    control: Arc<Control>,
}

impl SqlState {
    pub(crate) fn with_engine<T>(
        &self,
        files: &[SqlFile],
        f: impl FnOnce(&mut Engine) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_engine_within(files, None, f)
    }

    /// limit を過ぎたら、中止したときと同じように止める。順番を待つ時間は数えない
    pub(crate) fn with_engine_within<T>(
        &self,
        files: &[SqlFile],
        limit: Option<Duration>,
        f: impl FnOnce(&mut Engine) -> Result<T, String>,
    ) -> Result<T, String> {
        let epoch = self.control.epoch.load(Ordering::Relaxed);
        let mut guard = self.engine.lock().unwrap_or_else(|poisoned| {
            // 途中で panic したデータベースは使い回さない
            self.engine.clear_poison();
            let mut guard = poisoned.into_inner();
            *guard = None;
            guard
        });
        self.control.running.store(epoch, Ordering::Relaxed);
        self.control
            .set_deadline(limit.map(|limit| Instant::now() + limit));
        self.control.check()?;
        let engine = match guard.as_mut() {
            Some(engine) => engine,
            None => guard.insert(Engine::open(Arc::clone(&self.control))?),
        };
        engine.sync(files)?;
        f(engine)
    }

    /// 実行中と順番待ちの処理を止める
    pub(crate) fn cancel(&self) {
        self.control.epoch.fetch_add(1, Ordering::Relaxed);
    }

    /// 写した表をすべて捨てる
    pub(crate) fn release(&self) {
        self.cancel();
        *self.engine.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

// ─── 名前 ─────────────────────────────────────────────────────────────────────

fn is_keyword(name: &str) -> bool {
    // SAFETY: ポインタと長さは同じ文字列のもので、SQLite は読むだけ
    unsafe { rusqlite::ffi::sqlite3_keyword_check(name.as_ptr().cast(), name.len() as i32) != 0 }
}

fn is_plain_char(c: char) -> bool {
    // SQLite は ASCII 以外の文字をすべて識別子に使える
    c == '_' || c.is_ascii_alphanumeric() || (!c.is_ascii() && !c.is_whitespace())
}

/// "" で囲まずに書ける名前にする。"2024-売上 (確定)" → "t_2024_売上_確定"
fn table_name_for(text: &str) -> String {
    let text = ComposingNormalizerBorrowed::new_nfc().normalize(text);
    let words: Vec<&str> = text
        .split(|c| c == '_' || !is_plain_char(c))
        .filter(|word| !word.is_empty())
        .collect();
    let name = words.join("_");
    let needs_prefix = name.is_empty()
        || name.starts_with(|c: char| c.is_ascii_digit())
        // sqlite_ で始まる名前は SQLite が内部で使う
        || name.to_ascii_lowercase().starts_with("sqlite_")
        || is_keyword(&name);
    if needs_prefix {
        format!("t_{name}").trim_end_matches('_').to_string()
    } else {
        name
    }
}

pub(crate) fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub(crate) fn sql_identifier(name: &str) -> String {
    let plain = !name.is_empty()
        && name.chars().all(is_plain_char)
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && !is_keyword(name);
    if plain {
        name.to_string()
    } else {
        quote_identifier(name)
    }
}

/// 使われていない名前にして返す。SQLite の名前は ASCII の大文字と小文字を区別しない
fn unique_name(base: String, used: &mut HashSet<String>) -> String {
    let mut name = base.clone();
    let mut n = 2;
    while !used.insert(name.to_ascii_lowercase()) {
        name = format!("{base}_{n}");
        n += 1;
    }
    name
}

fn column_names(headers: impl Iterator<Item = String>) -> Vec<String> {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let mut used = HashSet::new();
    headers
        .enumerate()
        .map(|(i, header)| {
            // SQLite に渡す文字列は NUL で終わるので、名前には使えない
            let header = nfc.normalize(header.trim()).replace('\0', "");
            let base = if header.is_empty() {
                format!("column_{}", i + 1)
            } else {
                header
            };
            unique_name(base, &mut used)
        })
        .collect()
}

// ─── 値と列の型 ───────────────────────────────────────────────────────────────

/// 倍精度で桁を落とさずに持てる整数の範囲
const MAX_EXACT_INTEGER: i64 = 1 << 53;

/// CSV のセルを数値として読む。数値にすると元の文字を復元できなくなるもの
/// ("007" や "+81..." のような番号、桁が多すぎる値) は None を返し、文字のまま残す。
pub(crate) fn csv_number(cell: &str) -> Option<Value> {
    let number = try_parse_entire_number(cell)?;
    let s = cell.trim();
    let s = s.strip_prefix(['¥', '$', '€', '£']).unwrap_or(s);
    let s = s.strip_suffix('%').unwrap_or(s);
    if s.starts_with('+') {
        return None;
    }
    let unsigned = s.strip_prefix('-').unwrap_or(s);
    let int_part = unsigned.split(['.', 'e', 'E']).next().unwrap_or("");
    if int_part.contains(',') {
        // "1,2" のような並びを 12 にしない
        let mut groups = int_part.split(',');
        let first_ok = groups.next().is_some_and(|g| (1..=3).contains(&g.len()));
        if !first_ok || !groups.all(|g| g.len() == 3) {
            return None;
        }
    }
    let digits: String = s.chars().filter(|c| *c != ',').collect();
    let int_digits = int_part.chars().filter(char::is_ascii_digit).count();
    if int_digits > 1 && int_part.starts_with('0') {
        return None;
    }
    if digits
        .strip_prefix('-')
        .unwrap_or(&digits)
        .bytes()
        .all(|b| b.is_ascii_digit())
    {
        return digits.parse().ok().map(Value::Integer);
    }
    let significant = digits
        .split(['e', 'E'])
        .next()
        .unwrap_or("")
        .chars()
        .filter(char::is_ascii_digit)
        .skip_while(|c| *c == '0')
        .count();
    (significant <= 15).then_some(Value::Real(number))
}

/// 表の値を数値として読む。列の型が分かっていれば、それに従う。文字として扱うなら None
pub(crate) fn number_in(index: &CsvIndex, col: usize, cell: &str) -> Option<Value> {
    match index.declared(col) {
        None => csv_number(cell),
        Some(Declared::Text) => None,
        Some(Declared::Boolean) => Some(Value::Integer(i64::from(cell == "true"))),
        Some(Declared::Integer) => cell.parse().ok().map(Value::Integer),
        // SQLite に NaN は無い
        Some(Declared::Real) => cell.parse().ok().map(|n: f64| {
            if n.is_nan() {
                Value::Null
            } else {
                Value::Real(n)
            }
        }),
    }
}

/// Excel のシートの見出しの行。固定行があればその最後の行、無ければ文字だけの 1 行目。
/// どちらでもなければ、見出しの無い表とみなす
pub(crate) fn header_row(cells: &[(usize, usize, XlsxCell)], frozen_rows: usize) -> Option<usize> {
    if frozen_rows > 0 {
        return Some(frozen_rows - 1);
    }
    cells
        .iter()
        .take_while(|(row, ..)| *row == 0)
        .all(|(_, _, cell)| cell.cell_type == "string")
        .then_some(0)
}

fn xlsx_value(cell: XlsxCell) -> Value {
    match cell.cell_type.as_str() {
        "number" | "integer" => match cell.raw.parse::<f64>() {
            Ok(n) if n.fract() == 0.0 && n.abs() < MAX_EXACT_INTEGER as f64 => {
                Value::Integer(n as i64)
            }
            Ok(n) if n.is_finite() => Value::Real(n),
            _ => Value::Null,
        },
        "boolean" => Value::Integer(i64::from(cell.raw == "true")),
        // #N/A などが混じっていても、その列を集計できるようにする
        "empty" | "error" => Value::Null,
        _ if cell.value.is_empty() => Value::Null,
        _ => Value::Text(cell.value),
    }
}

/// 列にどの種類の値が入っているか
#[derive(Default, Clone, Copy)]
struct ColumnKind {
    integer: bool,
    big_integer: bool,
    real: bool,
    text: bool,
}

impl ColumnKind {
    fn add(&mut self, value: &Value) {
        match value {
            Value::Integer(n) => {
                self.integer = true;
                self.big_integer |= n.unsigned_abs() > MAX_EXACT_INTEGER as u64;
            }
            Value::Real(_) => self.real = true,
            Value::Text(_) | Value::Blob(_) => self.text = true,
            Value::Null => {}
        }
    }

    fn label(self) -> &'static str {
        match (self.integer || self.real, self.text) {
            (true, true) => "mixed",
            (true, false) if self.real => "real",
            (true, false) => "integer",
            (false, _) => "text",
        }
    }
}

/// SQLite の表に書かれた型を、SQLite と同じ規則で分ける
fn declared_kind(declared: &str) -> &'static str {
    let declared = declared.to_ascii_uppercase();
    let has = |words: &[&str]| words.iter().any(|w| declared.contains(w));
    if has(&["INT"]) {
        "integer"
    } else if has(&["CHAR", "CLOB", "TEXT", "DATE", "TIME", "JSON", "UUID"]) {
        "text"
    } else if has(&["REAL", "FLOA", "DOUB", "NUM", "DEC"]) {
        "real"
    } else {
        "mixed"
    }
}

/// CREATE TABLE に書く型。混在する列に型を付けると、SQLite が値を変換してしまう
fn declared_type(kind: &str) -> &'static str {
    match kind {
        "integer" => " INTEGER",
        "real" => " REAL",
        "text" => " TEXT",
        _ => "",
    }
}

fn make_columns(names: Vec<String>, kinds: &[ColumnKind]) -> Vec<SqlColumn> {
    names
        .into_iter()
        .zip(kinds)
        .map(|(name, kind)| SqlColumn {
            sql: sql_identifier(&name),
            name,
            kind: kind.label(),
        })
        .collect()
}

/// 行番号 (1 始まり) を持つ SQLite の隠れた列を指す名前。同じ名前の列があると使えない
pub(crate) fn row_id_name(columns: &[SqlColumn]) -> Option<&'static str> {
    ["rowid", "_rowid_", "oid"]
        .into_iter()
        .find(|name| !columns.iter().any(|c| c.name.eq_ignore_ascii_case(name)))
}

fn with_row_id(row: usize, values: impl IntoIterator<Item = Value>) -> impl Iterator<Item = Value> {
    std::iter::once(Value::Integer(row as i64 + 1)).chain(values)
}

// ─── 一時データベース ─────────────────────────────────────────────────────────

pub(crate) struct LoadedTable {
    pub(crate) data: number_trace::Table,
    pub(crate) columns: Vec<SqlColumn>,
}

/// 開いているファイルの種類
#[derive(Debug, Clone, Copy, PartialEq)]
enum FileKind {
    Csv,
    Xlsx,
    Sqlite,
}

impl FileKind {
    fn of(path: &str) -> Self {
        let ext = Path::new(path).extension().unwrap_or_default();
        if is_sqlite(Path::new(path)) {
            Self::Sqlite
        } else if ext.eq_ignore_ascii_case("xlsx") {
            Self::Xlsx
        } else {
            Self::Csv
        }
    }
}

/// ファイルが変わったかを見分ける印。後ろは SQLite の -wal ファイルのもの
type Stamp = (FileStamp, Option<FileStamp>);

/// 読み取り専用でつないだ SQLite のファイル
struct Attached {
    path: String,
    stamp: Stamp,
    schema: String,
}

struct Source {
    table: SqlTable,
    kind: FileKind,
    delimiter: Option<String>,
    stamp: Stamp,
    /// 読み込み済みなら列の情報
    info: Option<SqlTableInfo>,
}

pub(crate) struct Engine {
    conn: Connection,
    control: Arc<Control>,
    sources: Vec<Source>,
    errors: Vec<SqlFileError>,
    attached: Vec<Attached>,
    /// つなぐたびに増やし、別の名前を付ける
    attach_count: usize,
}

impl Engine {
    fn open(control: Arc<Control>) -> Result<Self, String> {
        let setup = || -> rusqlite::Result<Connection> {
            // 名前が空のデータベースは、メモリに収まらない分だけ一時ファイルに書かれ、閉じると消える
            let mut conn = Connection::open("")?;
            conn.execute_batch(
                "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -65536;",
            )?;
            // 受け取った SQLite ファイルのビューなどから、危険な関数を呼ばせない
            conn.execute_batch("PRAGMA trusted_schema = OFF")?;
            // 既定では、存在しない列を "" で囲むと文字列として扱われ、書き間違いに気づけない
            conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DML, false)?;
            // CSV の "1,234" や "12%" を含む文字の列を、問い合わせの中で数値にする
            conn.create_scalar_function(
                "num",
                1,
                FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
                |ctx| {
                    Ok(match ctx.get_raw(0) {
                        ValueRef::Integer(n) => Value::Integer(n),
                        ValueRef::Real(n) => Value::Real(n),
                        ValueRef::Text(text) => std::str::from_utf8(text)
                            .ok()
                            .and_then(try_parse_entire_number)
                            .map_or(Value::Null, |n| {
                                if n.fract() == 0.0 && n.abs() < MAX_EXACT_INTEGER as f64 {
                                    Value::Integer(n as i64)
                                } else {
                                    Value::Real(n)
                                }
                            }),
                        _ => Value::Null,
                    })
                },
            )?;
            let progress = Arc::clone(&control);
            conn.progress_handler(10_000, Some(move || progress.cancelled()))?;
            let authorizer = Arc::clone(&control);
            conn.authorizer(Some(move |ctx: rusqlite::hooks::AuthContext<'_>| {
                let allowed = matches!(
                    ctx.action,
                    AuthAction::Select
                        | AuthAction::Read { .. }
                        | AuthAction::Function { .. }
                        | AuthAction::Recursive
                );
                if allowed || !authorizer.user_sql.load(Ordering::Relaxed) {
                    Authorization::Allow
                } else {
                    Authorization::Deny
                }
            }))?;
            Ok(conn)
        };
        let conn = setup().map_err(|e| e.to_string())?;
        Ok(Self {
            conn,
            control,
            sources: Vec::new(),
            errors: Vec::new(),
            attached: Vec::new(),
            attach_count: 0,
        })
    }

    fn drop_table(&mut self, name: &str) -> Result<(), String> {
        self.control.cleaning.store(true, Ordering::Relaxed);
        let result = self.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS temp.{name}; DROP TABLE IF EXISTS main.{name}",
            name = quote_identifier(name)
        ));
        self.control.cleaning.store(false, Ordering::Relaxed);
        result.map_err(|e| e.to_string())
    }

    /// 表の一覧を files に合わせる。閉じたファイルと、読み込んだ後に変わったファイルの表は捨てる。
    /// 開いたままのファイルの表は、ほかのファイルを閉じても名前を変えない。
    fn sync(&mut self, files: &[SqlFile]) -> Result<(), String> {
        let mut old = std::mem::take(&mut self.sources);
        self.errors.clear();
        let mut listed: Vec<(&SqlFile, FileKind, Stamp, Vec<Option<String>>)> = Vec::new();
        for file in files {
            if listed.iter().any(|(f, ..)| f.path == file.path) {
                continue;
            }
            let sheets = file_stamp(&file.path).and_then(|stamp| {
                let kind = FileKind::of(&file.path);
                let wal = (kind == FileKind::Sqlite).then(|| wal_stamp(&file.path));
                let stamp = (stamp, wal.flatten());
                let known: Vec<Option<String>> = old
                    .iter()
                    .filter(|s| s.table.path == file.path && s.stamp == stamp)
                    .map(|s| s.table.sheet.clone())
                    .collect();
                if !known.is_empty() {
                    return Ok((kind, stamp, known));
                }
                let sheets = match kind {
                    FileKind::Csv => {
                        if json_table::is_json(&file.path) {
                            json_table::check(&file.path)?;
                        }
                        vec![None]
                    }
                    FileKind::Xlsx => {
                        let info = read_xlsx(file.path.clone())?;
                        info.sheets.into_iter().map(|s| Some(s.name)).collect()
                    }
                    FileKind::Sqlite => {
                        let schema = self.attach(&file.path, stamp)?;
                        let tables = list_tables(&self.conn, &schema).map_err(explain)?;
                        tables.into_iter().map(|(name, _)| Some(name)).collect()
                    }
                };
                Ok((kind, stamp, sheets))
            });
            match sheets {
                Ok((kind, stamp, sheets)) => listed.push((file, kind, stamp, sheets)),
                Err(message) => self.errors.push(SqlFileError {
                    path: file.path.clone(),
                    message,
                }),
            }
        }

        // 引き継ぐ名前を先に押さえてから、新しい表に名前を付ける
        let mut used = HashSet::new();
        let mut next: Vec<(Source, bool)> = Vec::new();
        for (file, kind, stamp, sheets) in listed {
            let stem = Path::new(&file.path)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let single = sheets.len() == 1;
            for sheet in sheets {
                let kept = old
                    .iter()
                    .position(|s| s.table.path == file.path && s.table.sheet == sheet)
                    .map(|i| old.swap_remove(i));
                let source = match kept {
                    Some(kept) if kept.stamp == stamp && kept.delimiter == file.delimiter => kept,
                    kept => {
                        let name = kept.as_ref().map(|s| s.table.name.clone());
                        if let Some(Source { info: Some(_), .. }) = &kept {
                            self.drop_table(name.as_deref().unwrap_or_default())?;
                        }
                        let base = match &sheet {
                            // SQL を書き慣れた名前のまま使えるようにする
                            Some(table) if kind == FileKind::Sqlite => table.clone(),
                            Some(sheet) if !single => format!("{stem}_{sheet}"),
                            _ => stem.clone(),
                        };
                        let named = name.is_some();
                        let name = name.unwrap_or_else(|| match kind {
                            FileKind::Sqlite => base,
                            _ => table_name_for(&base),
                        });
                        let source = Source {
                            kind,
                            table: SqlTable {
                                sql: sql_identifier(&name),
                                name,
                                path: file.path.clone(),
                                sheet,
                            },
                            delimiter: file.delimiter.clone(),
                            stamp,
                            info: None,
                        };
                        if !named {
                            next.push((source, false));
                            continue;
                        }
                        source
                    }
                };
                used.insert(source.table.name.to_ascii_lowercase());
                next.push((source, true));
            }
        }
        for source in old {
            if source.info.is_some() {
                self.drop_table(&source.table.name)?;
            }
        }
        self.sources = next
            .into_iter()
            .map(|(mut source, named)| {
                if !named {
                    source.table.name = unique_name(source.table.name, &mut used);
                    source.table.sql = sql_identifier(&source.table.name);
                }
                source
            })
            .collect();
        self.detach_unused()
    }

    /// SQLite のファイルをつなぎ、SQL の中で指すための名前を返す
    fn attach(&mut self, path: &str, stamp: Stamp) -> Result<String, String> {
        let known = |a: &&Attached| a.path == path && a.stamp == stamp;
        if let Some(attached) = self.attached.iter().find(known) {
            return Ok(attached.schema.clone());
        }
        let uri = readonly_uri(path)?;
        self.attach_count += 1;
        let schema = format!("folio_db_{}", self.attach_count);
        self.conn
            .execute(&format!("ATTACH ?1 AS {schema}"), [uri])
            .map_err(|e| match sqlite_message(&e) {
                m if m.contains("too many attached") => {
                    "SQL で同時に使える SQLite のファイルは 10 個までです".to_string()
                }
                _ => explain(e),
            })?;
        self.attached.push(Attached {
            path: path.to_string(),
            stamp,
            schema: schema.clone(),
        });
        Ok(schema)
    }

    /// 閉じたファイルや、つないだ後に変わったファイルを切り離す
    fn detach_unused(&mut self) -> Result<(), String> {
        let (used, unused): (Vec<_>, Vec<_>) = std::mem::take(&mut self.attached)
            .into_iter()
            .partition(|a| {
                self.sources
                    .iter()
                    .any(|s| s.table.path == a.path && s.stamp == a.stamp)
            });
        self.attached = used;
        for Attached { schema, .. } in unused {
            self.conn
                .execute_batch(&format!("DETACH {schema}"))
                .map_err(explain)?;
        }
        Ok(())
    }

    /// つないだファイルの表を、ほかの表と同じように名前だけで指せるようにする
    fn load_attached(&mut self, index: usize) -> Result<SqlTableInfo, String> {
        let source = &self.sources[index];
        let (path, stamp) = (source.table.path.clone(), source.stamp);
        let original = source.table.sheet.clone().unwrap_or_default();
        let view = quote_identifier(&source.table.name);
        let schema = self.attach(&path, stamp)?;
        let table = format!("{schema}.{}", quote_identifier(&original));
        self.conn
            .execute_batch(&format!("CREATE TEMP VIEW {view} AS SELECT * FROM {table}"))
            .map_err(explain)?;
        let mut columns = self
            .conn
            .prepare("SELECT name, type FROM pragma_table_xinfo(?1, ?2) WHERE hidden <> 1")
            .map_err(explain)?;
        let columns = columns
            .query_map([&original, &schema], |row| {
                let name: String = row.get(0)?;
                let declared: String = row.get(1)?;
                Ok(SqlColumn {
                    sql: sql_identifier(&name),
                    name,
                    kind: declared_kind(&declared),
                })
            })
            .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
            .map_err(explain)?;
        let rows: i64 = self
            .conn
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .map_err(explain)?;
        Ok(SqlTableInfo {
            columns,
            rows: rows as usize,
        })
    }

    fn find(&self, name: &str) -> Option<usize> {
        self.sources
            .iter()
            .position(|s| s.table.name.eq_ignore_ascii_case(name))
    }

    /// 表をデータベースへ写す。読み込み済みなら何もしない
    pub(crate) fn load(&mut self, index: usize, cache: &CsvCache) -> Result<SqlTableInfo, String> {
        let source = &self.sources[index];
        if let Some(info) = &source.info {
            return Ok(info.clone());
        }
        let name = source.table.name.clone();
        let result = match &source.table.sheet {
            Some(_) if source.kind == FileKind::Sqlite => self.load_attached(index),
            None => {
                let index = get_or_build_index(cache, &source.table.path, source.delimiter.clone());
                index.and_then(|index| self.load_csv(&name, &index))
            }
            Some(sheet) => {
                let control = Arc::clone(&self.control);
                read_sheet_cells(&source.table.path, sheet, || !control.cancelled())
                    .and_then(|sheet| sheet.ok_or_else(|| CANCELLED.to_string()))
                    .and_then(|sheet| self.load_sheet(&name, sheet))
            }
        };
        match result {
            Ok(info) => {
                self.sources[index].info = Some(info.clone());
                Ok(info)
            }
            Err(message) => {
                // 途中まで入った表を残さない
                self.control.cleaning.store(true, Ordering::Relaxed);
                if !self.conn.is_autocommit() {
                    let _ = self.conn.execute_batch("COMMIT");
                }
                self.drop_table(&name)?;
                if message == CANCELLED || self.control.cancelled() {
                    return Err(CANCELLED.to_string());
                }
                Err(format!("表「{name}」を読み込めません: {message}"))
            }
        }
    }

    pub(crate) fn table_count(&self) -> usize {
        self.sources.len()
    }

    pub(crate) fn table(&self, index: usize) -> &SqlTable {
        &self.sources[index].table
    }

    /// 表の行に、元のファイルでの行番号があるか
    pub(crate) fn has_row_numbers(&self, index: usize) -> bool {
        self.sources[index].kind != FileKind::Sqlite
    }

    pub(crate) fn keep_going(&self) -> bool {
        !self.control.cancelled()
    }

    /// 開けなかったファイル
    pub(crate) fn take_errors(&mut self) -> Vec<SqlFileError> {
        std::mem::take(&mut self.errors)
    }

    /// 表の中身を、列ごとの値として取り出す
    pub(crate) fn read_table(
        &mut self,
        index: usize,
        cache: &CsvCache,
    ) -> Result<LoadedTable, String> {
        let info = self.load(index, cache)?;
        let name = self.sources[index].table.name.clone();
        if info.rows.saturating_mul(info.columns.len()) > MAX_TRACE_CELLS {
            return Err(format!("表「{name}」は大きすぎるため、調べていません"));
        }
        let mut columns: Vec<number_trace::Column> = info
            .columns
            .iter()
            .map(|c| number_trace::Column {
                name: c.name.clone(),
                cells: Vec::with_capacity(info.rows),
            })
            .collect();
        let error = |e: rusqlite::Error| match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::OperationInterrupted) => CANCELLED.to_string(),
            _ => e.to_string(),
        };
        let mut statement = self
            .conn
            .prepare(&format!("SELECT * FROM {}", quote_identifier(&name)))
            .map_err(error)?;
        let mut rows = statement.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            for (i, column) in columns.iter_mut().enumerate() {
                column.cells.push(match row.get_ref(i).map_err(error)? {
                    ValueRef::Integer(n) => number_trace::Cell::Number(n as f64),
                    ValueRef::Real(n) => number_trace::Cell::Number(n),
                    ValueRef::Text(t) => {
                        number_trace::Cell::Text(String::from_utf8_lossy(t).into_owned())
                    }
                    _ => number_trace::Cell::Null,
                });
            }
        }
        Ok(LoadedTable {
            data: number_trace::Table {
                name,
                rows: info.rows,
                columns,
            },
            columns: info.columns,
        })
    }

    fn load_csv(&mut self, table: &str, index: &CsvIndex) -> Result<SqlTableInfo, String> {
        let width = index.headers.len();
        let mut kinds = vec![ColumnKind::default(); width];
        let mut has_text = vec![false; width];
        self.for_each_csv_row(index, |record| {
            for (i, cell) in record.iter().enumerate().take(width) {
                if has_text[i] || cell.is_empty() {
                    continue;
                }
                match number_in(index, i, cell) {
                    Some(value) => kinds[i].add(&value),
                    None => has_text[i] = true,
                }
            }
            Ok(())
        })?;
        for (kind, has_text) in kinds.iter_mut().zip(has_text) {
            // 1 つでも数値でない値があれば、列全体を元の文字のまま扱う。
            // 倍精度にすると桁が落ちる整数が、小数と同じ列にあるときも同じ
            if has_text || (kind.real && kind.big_integer) {
                *kind = ColumnKind {
                    text: true,
                    ..ColumnKind::default()
                };
            }
        }

        let columns = make_columns(column_names(index.headers.iter().cloned()), &kinds);
        let rows = index.row_count();
        let mut row_index = 0;
        self.insert_rows(table, &columns, |engine, insert| {
            engine.for_each_csv_row(index, |record| {
                let row = (0..width).map(|i| match record.get(i) {
                    None | Some("") => Value::Null,
                    Some(cell) if kinds[i].text => Value::Text(cell.to_string()),
                    Some(cell) => number_in(index, i, cell).unwrap_or(Value::Null),
                });
                row_index += 1;
                insert
                    .execute(params_from_iter(with_row_id(row_index - 1, row)))
                    .map(|_| ())
                    .map_err(|e| e.to_string())
            })
        })?;
        Ok(SqlTableInfo { columns, rows })
    }

    fn for_each_csv_row(
        &self,
        index: &CsvIndex,
        mut f: impl FnMut(&csv::StringRecord) -> Result<(), String>,
    ) -> Result<(), String> {
        let start = index.row_offsets[0];
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(index.delimiter)
            .has_headers(false)
            .flexible(true)
            .from_reader(&index.content.as_bytes()[start..]);
        let mut record = csv::StringRecord::new();
        let mut n = 0usize;
        while reader.read_record(&mut record).map_err(|e| e.to_string())? {
            if n.is_multiple_of(4096) {
                self.control.check()?;
            }
            n += 1;
            f(&record)?;
        }
        Ok(())
    }

    fn load_sheet(&mut self, table: &str, sheet: SheetCells) -> Result<SqlTableInfo, String> {
        let SheetCells {
            cells,
            rows,
            cols,
            frozen_rows,
            ..
        } = sheet;
        if cols == 0 {
            return Err("シートにデータがありません".to_string());
        }
        // 見出しが無ければ、列の英字を名前にする
        let header_row = header_row(&cells, frozen_rows);
        let mut headers: Vec<String> = (0..cols).map(column_letters).collect();
        let first_row = header_row.map_or(0, |row| row + 1);
        let mut kinds = vec![ColumnKind::default(); cols];
        let mut values: Vec<(usize, usize, Value)> = Vec::with_capacity(cells.len());
        for (row, col, cell) in cells {
            if Some(row) == header_row && !cell.value.trim().is_empty() {
                headers[col] = cell.value;
            } else if row >= first_row {
                let value = xlsx_value(cell);
                kinds[col].add(&value);
                values.push((row, col, value));
            }
        }

        let columns = make_columns(column_names(headers.into_iter()), &kinds);
        let mut inserted = 0;
        self.insert_rows(table, &columns, |engine, insert| {
            let mut values = values.into_iter().peekable();
            for row in first_row..rows {
                if row % 4096 == 0 {
                    engine.control.check()?;
                }
                let mut line = vec![Value::Null; cols];
                let mut has_value = false;
                while let Some((_, col, value)) = values.next_if(|(r, ..)| *r == row) {
                    has_value |= value != Value::Null;
                    line[col] = value;
                }
                // 書式だけが残った空の行は、件数に入れない
                if has_value {
                    insert
                        .execute(params_from_iter(with_row_id(row, line)))
                        .map_err(|e| e.to_string())?;
                    inserted += 1;
                }
            }
            Ok(())
        })?;
        Ok(SqlTableInfo {
            columns,
            rows: inserted,
        })
    }

    fn insert_rows(
        &self,
        table: &str,
        columns: &[SqlColumn],
        fill: impl FnOnce(&Self, &mut Statement<'_>) -> Result<(), String>,
    ) -> Result<(), String> {
        if columns.len() > MAX_COLUMNS {
            return Err(format!(
                "列が多すぎます ({} 列。上限は {MAX_COLUMNS} 列)",
                columns.len()
            ));
        }
        let table = quote_identifier(table);
        let definitions: Vec<String> = columns
            .iter()
            .map(|c| format!("{}{}", quote_identifier(&c.name), declared_type(c.kind)))
            .collect();
        // 列に無い名前で、元のファイルの行番号を rowid に入れる
        let row_id = row_id_name(columns);
        let names: Vec<String> = row_id
            .iter()
            .map(|name| name.to_string())
            .chain(columns.iter().map(|c| quote_identifier(&c.name)))
            .collect();
        // rowid の別名がすべて列名に使われていたら、行番号は捨てる
        let first = if row_id.is_some() { 1 } else { 2 };
        let marks: Vec<String> = (first..=columns.len() + 1)
            .map(|i| format!("?{i}"))
            .collect();
        let marks = marks.join(",");
        let error = |e: rusqlite::Error| e.to_string();
        self.conn
            .execute_batch(&format!(
                "BEGIN; CREATE TABLE {table} ({})",
                definitions.join(", ")
            ))
            .map_err(error)?;
        let mut insert = self
            .conn
            .prepare(&format!(
                "INSERT INTO {table} ({}) VALUES ({marks})",
                names.join(",")
            ))
            .map_err(error)?;
        fill(self, &mut insert)?;
        self.conn.execute_batch("COMMIT").map_err(error)
    }

    fn prepare_user_sql(&self, query: &str) -> rusqlite::Result<Statement<'_>> {
        self.control.user_sql.store(true, Ordering::Relaxed);
        let result = self.conn.prepare(query);
        self.control.user_sql.store(false, Ordering::Relaxed);
        result
    }

    /// 問い合わせに出てくる表を読み込みながら、実行できる状態にする
    fn prepare(&mut self, query: &str, cache: &CsvCache) -> Result<Statement<'_>, String> {
        loop {
            self.control.check()?;
            let error = match self.prepare_user_sql(query) {
                // VACUUM INTO のように、許可の確認を通らずにファイルを書く文がある
                Ok(statement) if !statement.readonly() || statement.column_count() == 0 => {
                    return Err(ONLY_SELECT.to_string());
                }
                Ok(_) => break,
                Err(error) => error,
            };
            let unloaded = missing_table(&error)
                .and_then(|name| self.find(&name))
                .filter(|&i| self.sources[i].info.is_none());
            match unloaded {
                Some(index) => {
                    self.load(index, cache)?;
                }
                None => return Err(self.explain(&error)),
            }
        }
        self.prepare_user_sql(query).map_err(|e| e.to_string())
    }

    fn explain(&self, error: &rusqlite::Error) -> String {
        use rusqlite::{Error, ErrorCode};
        if let Some(name) = missing_table(error) {
            let names: Vec<&str> = self.sources.iter().map(|s| s.table.name.as_str()).collect();
            return if names.is_empty() {
                format!("表「{name}」はありません。CSV か Excel のファイルを開いてください")
            } else {
                format!("表「{name}」はありません。使える表: {}", names.join("、"))
            };
        }
        match error {
            Error::Empty => "SQL を入力してください".to_string(),
            Error::MultipleStatement => "SQL は 1 つずつ実行してください".to_string(),
            _ if error.sqlite_error_code() == Some(ErrorCode::AuthorizationForStatementDenied) => {
                ONLY_SELECT.to_string()
            }
            _ if error.sqlite_error_code() == Some(ErrorCode::OperationInterrupted) => {
                CANCELLED.to_string()
            }
            // つないだ SQLite の表は、ビューを通して見せている
            _ if sqlite_message(error).ends_with("because it is a view") => ONLY_SELECT.to_string(),
            _ => {
                let message = sqlite_message(error);
                match message.strip_prefix("no such column: ") {
                    Some(rest) => {
                        let name = rest.split(" - should").next().unwrap_or(rest);
                        format!(
                            "列 {name} はありません。文字の値は 'このように' 一重の引用符で囲みます"
                        )
                    }
                    None => format!("SQL エラー: {message}"),
                }
            }
        }
    }

    pub(crate) fn run(
        &mut self,
        query: &str,
        cache: &CsvCache,
        max_rows: usize,
        max_bytes: usize,
    ) -> Result<SqlResult, String> {
        let started = Instant::now();
        let mut rows: Vec<Vec<Option<String>>> = Vec::new();
        let mut bytes = 0usize;
        let mut truncated = false;
        let columns = self.for_each_result(query, cache, |row| {
            if rows.len() >= max_rows || bytes >= max_bytes {
                truncated = true;
                return Ok(false);
            }
            bytes += row.iter().flatten().map(|s| s.len() + 8).sum::<usize>();
            rows.push(row);
            Ok(true)
        })?;
        Ok(SqlResult {
            columns,
            rows,
            truncated,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    }

    /// 結果を 1 行ずつ `f` に渡し、列名を返す。`f` が false を返したら終える
    pub(crate) fn for_each_result(
        &mut self,
        query: &str,
        cache: &CsvCache,
        mut f: impl FnMut(Vec<Option<String>>) -> Result<bool, String>,
    ) -> Result<Vec<String>, String> {
        let result = {
            let mut statement = self.prepare(query, cache)?;
            let columns: Vec<String> = statement.column_names().map(str::to_string).collect();
            let mut read = || -> rusqlite::Result<Result<(), String>> {
                let mut rows = statement.query([])?;
                while let Some(row) = rows.next()? {
                    let cells = (0..columns.len())
                        .map(|i| row.get_ref(i).map(cell_text))
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    match f(cells) {
                        Ok(true) => {}
                        Ok(false) => break,
                        Err(message) => return Ok(Err(message)),
                    }
                }
                Ok(Ok(()))
            };
            read().map(|inner| inner.map(|()| columns))
        };
        result.map_err(|e| self.explain(&e))?
    }
}

pub(crate) fn sqlite_message(error: &rusqlite::Error) -> String {
    match error {
        rusqlite::Error::SqlInputError { msg, .. } => msg.clone(),
        rusqlite::Error::SqliteFailure(_, Some(msg)) => msg.clone(),
        other => other.to_string(),
    }
}

fn missing_table(error: &rusqlite::Error) -> Option<String> {
    let message = sqlite_message(error);
    let name = message.strip_prefix("no such table: ")?;
    Some(name.strip_prefix("main.").unwrap_or(name).to_string())
}

pub(crate) fn cell_text(value: ValueRef<'_>) -> Option<String> {
    match value {
        ValueRef::Null => None,
        ValueRef::Integer(n) => Some(n.to_string()),
        ValueRef::Real(n) => Some(real_text(n)),
        ValueRef::Text(text) => Some(String::from_utf8_lossy(text).into_owned()),
        ValueRef::Blob(blob) => Some(format!("(バイナリ {} バイト)", blob.len())),
    }
}

/// 有効数字 15 桁に丸める。0.1 + 0.2 を 0.30000000000000004 と出さない (SQLite の CLI と同じ桁数)
fn real_text(n: f64) -> String {
    let rounded = format!("{n:.14e}").parse::<f64>().unwrap_or(n);
    if rounded != 0.0 && !(1e-6..1e21).contains(&rounded.abs()) {
        format!("{rounded:e}")
    } else {
        rounded.to_string()
    }
}

// ─── Tauri コマンド ───────────────────────────────────────────────────────────

/// files から作れる表の一覧を返す。表の中身はまだ読まない。
/// files に無いファイルの表は捨てるので、空の一覧を渡すとすべて解放する。
#[tauri::command(async)]
pub fn sql_tables(
    files: Vec<SqlFile>,
    state: tauri::State<'_, SqlState>,
) -> Result<SqlTables, String> {
    catch_panic(|| {
        state.with_engine(&files, |engine| {
            Ok(SqlTables {
                tables: engine.sources.iter().map(|s| s.table.clone()).collect(),
                errors: std::mem::take(&mut engine.errors),
            })
        })
    })
}

/// 表を読み込み、列の名前と型、行数を返す。
#[tauri::command(async)]
pub fn sql_columns(
    files: Vec<SqlFile>,
    table: String,
    state: tauri::State<'_, SqlState>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<SqlTableInfo, String> {
    catch_panic(|| {
        state.with_engine(&files, |engine| {
            let index = engine
                .find(&table)
                .ok_or_else(|| format!("表「{table}」はありません"))?;
            engine.load(index, &cache)
        })
    })
}

/// SQL を実行し、結果の先頭を返す。
#[tauri::command(async)]
pub fn run_sql(
    files: Vec<SqlFile>,
    query: String,
    state: tauri::State<'_, SqlState>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<SqlResult, String> {
    catch_panic(|| {
        state.with_engine(&files, |engine| {
            engine.run(&query, &cache, MAX_RESULT_ROWS, MAX_RESULT_BYTES)
        })
    })
}

fn export_result(
    engine: &mut Engine,
    query: &str,
    cache: &CsvCache,
    output_path: &str,
) -> Result<(), String> {
    // 元のファイルを上書きすると、読み込んだ表の中身が失われる
    let output = std::fs::canonicalize(output_path).ok();
    let is_source = |s: &Source| std::fs::canonicalize(&s.table.path).ok() == output;
    if output.is_some() && engine.sources.iter().any(is_source) {
        return Err("開いているファイルには上書きできません。別の名前にしてください".to_string());
    }
    let delimiter = if output_path.to_ascii_lowercase().ends_with(".tsv") {
        b'\t'
    } else {
        b','
    };
    // 見出しは最初の行より先に書くので、列名を先に調べる
    let columns: Vec<String> = engine
        .prepare(query, cache)?
        .column_names()
        .map(str::to_string)
        .collect();
    write_csv_export(output_path, delimiter, &ExportEncoding::EXCEL_UTF8, |out| {
        out.write_record(&columns).map_err(|e| e.to_string())?;
        engine.for_each_result(query, cache, |row| {
            out.write_record(row.iter().map(|cell| cell.as_deref().unwrap_or("")))
                .map_err(|e| e.to_string())?;
            Ok(true)
        })?;
        Ok(())
    })
}

/// SQL を実行し、結果の全行を CSV / TSV に書き出す。
#[tauri::command(async)]
pub fn export_sql(
    files: Vec<SqlFile>,
    query: String,
    output_path: String,
    state: tauri::State<'_, SqlState>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<(), String> {
    catch_panic(|| {
        state.with_engine(&files, |engine| {
            export_result(engine, &query, &cache, &output_path)
        })
    })
}

/// 実行中と順番待ちの処理を止める。
#[tauri::command(async)]
pub fn cancel_sql(state: tauri::State<'_, SqlState>) {
    state.cancel();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xlsx_commands::tests::write_test_xlsx;
    use std::path::PathBuf;

    /// テストごとの一時フォルダ
    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("folio_sql_{name}_{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self, name: &str, content: &str) -> SqlFile {
            let path = self.0.join(name);
            std::fs::write(&path, content).unwrap();
            SqlFile {
                path: path.to_string_lossy().into_owned(),
                delimiter: None,
            }
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn query(state: &SqlState, files: &[SqlFile], sql: &str) -> Result<SqlResult, String> {
        let cache = CsvCache::default();
        state.with_engine(files, |e| {
            e.run(sql, &cache, MAX_RESULT_ROWS, MAX_RESULT_BYTES)
        })
    }

    fn rows(state: &SqlState, files: &[SqlFile], sql: &str) -> Vec<Vec<String>> {
        query(state, files, sql)
            .unwrap()
            .rows
            .into_iter()
            .map(|r| {
                r.into_iter()
                    .map(|c| c.unwrap_or_else(|| "NULL".to_string()))
                    .collect()
            })
            .collect()
    }

    fn info(state: &SqlState, files: &[SqlFile], table: &str) -> SqlTableInfo {
        let cache = CsvCache::default();
        state
            .with_engine(files, |e| {
                let index = e.find(table).unwrap();
                e.load(index, &cache)
            })
            .unwrap()
    }

    fn table_names(state: &SqlState, files: &[SqlFile]) -> Vec<String> {
        state
            .with_engine(files, |e| {
                Ok(e.sources.iter().map(|s| s.table.name.clone()).collect())
            })
            .unwrap()
    }

    #[test]
    fn aggregates_and_joins_across_csv_files() {
        let dir = Dir::new("join");
        let state = SqlState::default();
        let files = [
            dir.file("売上.csv", "店舗ID,金額\n1,\"1,200\"\n1,800\n2,¥500\n3,\n"),
            dir.file("店舗.tsv", "ID\t名前\n1\t東京\n2\t大阪\n3\t福岡\n"),
        ];
        assert_eq!(
            rows(
                &state,
                &files,
                "SELECT 名前, SUM(金額), COUNT(金額) FROM 売上 JOIN 店舗 ON 店舗ID = ID
                 GROUP BY 名前 ORDER BY 2 DESC;"
            ),
            [
                ["東京", "2000", "2"],
                ["大阪", "500", "1"],
                ["福岡", "NULL", "0"]
            ]
        );
    }

    #[test]
    fn joins_json_with_csv() {
        let dir = Dir::new("json");
        let files = [
            dir.file(
                "events.jsonl",
                "{\"user\":{\"id\":9007199254740993},\"n\":2}\nbroken\n{\"user\":{\"id\":7},\"n\":3}\n",
            ),
            dir.file("users.csv", "id,name\n9007199254740993,佐藤\n"),
            dir.file("items.json", "[{\"a\": 1}]"),
            dir.file("config.json", "{\"a\": 1}"),
        ];
        let state = SqlState::default();
        assert_eq!(table_names(&state, &files), ["events", "users", "items"]);
        assert_eq!(
            rows(
                &state,
                &files,
                r#"SELECT u.name, sum(e.n) FROM events e JOIN users u ON u.id = e."user.id" GROUP BY 1"#
            ),
            [["佐藤", "2"]]
        );
    }

    #[test]
    fn joins_parquet_with_csv_using_the_declared_types() {
        use crate::parquet_table::tests::Temp;
        use arrow_array::{ArrayRef, BooleanArray, Float64Array, Int64Array, StringArray};
        use std::sync::Arc;
        let columns: Vec<(&str, ArrayRef)> = vec![
            (
                "id",
                Arc::new(Int64Array::from(vec![9_007_199_254_740_993, 7])),
            ),
            // 数字だけの文字の列は、文字のまま
            ("code", Arc::new(StringArray::from(vec!["10", "20"]))),
            // 17 桁の小数も数値のまま
            ("n", Arc::new(Float64Array::from(vec![0.1 + 0.2, 1.5]))),
            ("ok", Arc::new(BooleanArray::from(vec![Some(true), None]))),
        ];
        let temp = Temp::write("sql", columns, parquet::basic::Compression::SNAPPY);
        let dir = Dir::new("parquet");
        let files = [
            SqlFile {
                path: temp.path(),
                delimiter: None,
            },
            dir.file("users.csv", "id,name\n9007199254740993,佐藤\n"),
        ];
        let state = SqlState::default();
        let table = table_names(&state, &files)[0].clone();
        assert_eq!(
            rows(
                &state,
                &files,
                &format!(
                    r#"SELECT u.name, typeof(p.id), typeof(p.code), typeof(p.n), p.ok
                       FROM "{table}" p JOIN users u ON u.id = p.id"#
                )
            ),
            [["佐藤", "integer", "text", "real", "1"]]
        );
        assert_eq!(
            rows(
                &state,
                &files,
                &format!(r#"SELECT ok IS NULL, n + 1 FROM "{table}" WHERE id = 7"#)
            ),
            [["1", "2.5"]]
        );
    }

    #[test]
    fn joins_csv_with_excel_even_when_one_side_stores_numbers_as_text() {
        let dir = Dir::new("xlsx");
        let state = SqlState::default();
        let sheet = r#"<sheetData>
            <row r="1"><c r="A1" t="inlineStr"><is><t>code</t></is></c><c r="B1" t="inlineStr"><is><t>day</t></is></c><c r="C1" t="inlineStr"><is><t>price</t></is></c></row>
            <row r="2"><c r="A2" t="inlineStr"><is><t>10</t></is></c><c r="B2" s="1"><v>45292</v></c><c r="C2"><v>1.5</v></c></row>
            <row r="3"><c r="A3" t="inlineStr"><is><t>20</t></is></c><c r="B3" s="1"><v>45293</v></c><c r="C3" t="e"><v>#N/A</v></c></row>
        </sheetData>"#;
        let xlsx = write_test_xlsx(
            "sql_join",
            r#"<xf numFmtId="0"/><xf numFmtId="14"/>"#,
            sheet,
        );
        let book = SqlFile {
            path: xlsx.to_string_lossy().into_owned(),
            delimiter: None,
        };
        let files = [dir.file("item.csv", "id,label\n10,a\n20,b\n"), book];
        let table = table_names(&state, &files)[1].clone();
        let columns = info(&state, &files, &table).columns;
        assert_eq!(
            columns.iter().map(|c| c.kind).collect::<Vec<_>>(),
            ["text", "text", "real"]
        );
        assert_eq!(
            rows(
                &state,
                &files,
                &format!(
                    "SELECT label, day, price FROM item JOIN {table} ON id = code ORDER BY day"
                )
            ),
            [["a", "2024-01-01", "1.5"], ["b", "2024-01-02", "NULL"]]
        );
        std::fs::remove_file(xlsx).unwrap();
    }

    #[test]
    fn excel_header_is_the_last_frozen_row_or_column_letters() {
        let state = SqlState::default();
        let cell = |r: &str, v: &str| match v.parse::<f64>() {
            Ok(_) => format!(r#"<c r="{r}"><v>{v}</v></c>"#),
            Err(_) => format!(r#"<c r="{r}" t="str"><v>{v}</v></c>"#),
        };
        let frozen = format!(
            r#"<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" state="frozen"/></sheetView></sheetViews><sheetData><row r="1">{}</row><row r="2">{}{}</row><row r="3">{}{}</row><row r="5">{}</row></sheetData>"#,
            cell("A1", "集計表"),
            cell("A2", "名前"),
            cell("C2", "数"),
            cell("A3", "x"),
            cell("C3", "3"),
            cell("A5", "y"),
        );
        let no_header = format!(
            r#"<sheetData><row r="1">{}{}</row></sheetData>"#,
            cell("A1", "x"),
            cell("B1", "3")
        );
        for (name, sheet, expected, count) in [
            ("sql_frozen", frozen, vec!["名前", "B", "数"], 2),
            ("sql_no_header", no_header, vec!["A", "B"], 1),
        ] {
            let path = write_test_xlsx(name, r#"<xf numFmtId="0"/>"#, &sheet);
            let files = [SqlFile {
                path: path.to_string_lossy().into_owned(),
                delimiter: None,
            }];
            let table = table_names(&state, &files)[0].clone();
            let info = info(&state, &files, &table);
            let names: Vec<&str> = info.columns.iter().map(|c| c.name.as_str()).collect();
            assert_eq!(names, expected);
            assert_eq!(info.rows, count);
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn csv_numbers_that_would_lose_characters_stay_text() {
        for text in [
            "007",
            "+819012345678",
            "1,2",
            "1,23,456",
            "99999999999999999999",
            "3.14159265358979323846",
            "2024-01-01",
            "",
        ] {
            assert_eq!(csv_number(text), None, "{text}");
        }
        for (text, value) in [
            ("0", Value::Integer(0)),
            ("-12", Value::Integer(-12)),
            ("1,234,567", Value::Integer(1_234_567)),
            ("¥1,200", Value::Integer(1_200)),
            ("12%", Value::Integer(12)),
            ("0.5", Value::Real(0.5)),
            ("1234567890123456789", Value::Integer(1234567890123456789)),
        ] {
            assert_eq!(csv_number(text), Some(value), "{text}");
        }
    }

    #[test]
    fn one_text_value_keeps_the_whole_column_as_written() {
        let dir = Dir::new("mixed");
        let state = SqlState::default();
        let files = [dir.file("t.csv", "zip,price\n001,\"1,000\"\n100,未定\n")];
        let kinds: Vec<_> = info(&state, &files, "t")
            .columns
            .iter()
            .map(|c| c.kind)
            .collect();
        assert_eq!(kinds, ["text", "text"]);
        assert_eq!(
            rows(&state, &files, "SELECT zip, price, num(price) FROM t"),
            [["001", "1,000", "1000"], ["100", "未定", "NULL"]]
        );
    }

    #[test]
    fn duplicate_empty_and_reserved_headers_become_usable_columns() {
        let dir = Dir::new("headers");
        let state = SqlState::default();
        let files = [dir.file("order.csv", "a,A,,order,単価 (円)\n1,2,3,4,5,6\n")];
        assert_eq!(table_names(&state, &files), ["t_order"]);
        let columns = info(&state, &files, "t_order").columns;
        let sql: Vec<&str> = columns.iter().map(|c| c.sql.as_str()).collect();
        assert_eq!(
            sql,
            [
                "a",
                "A_2",
                "column_3",
                "\"order\"",
                "\"単価 (円)\"",
                "\"Column 6\""
            ]
        );
        let all = format!("SELECT {} FROM t_order", sql.join(", "));
        assert_eq!(rows(&state, &files, &all), [["1", "2", "3", "4", "5", "6"]]);
    }

    #[test]
    fn table_names_need_no_quotes() {
        assert_eq!(table_name_for("2024-売上 (確定)"), "t_2024_売上_確定");
        assert_eq!(table_name_for("select"), "t_select");
        assert_eq!(table_name_for("---"), "t");
        assert_eq!(table_name_for("sqlite_master"), "t_sqlite_master");
        // Finder で付けた名前は濁点が分かれていることがある
        assert_eq!(table_name_for("テ\u{3099}ータ"), "データ");
    }

    #[test]
    fn names_stay_the_same_while_files_are_open() {
        let dir = Dir::new("names");
        std::fs::create_dir(dir.0.join("b")).unwrap();
        let state = SqlState::default();
        let first = dir.file("data.csv", "x\n1\n");
        let second = dir.file("b/data.csv", "x\n2\n");
        let both = [first.clone(), second.clone()];
        assert_eq!(table_names(&state, &both), ["data", "data_2"]);
        assert_eq!(rows(&state, &both, "SELECT x FROM data_2"), [["2"]]);
        let second = [second];
        assert_eq!(table_names(&state, &second), ["data_2"]);
        assert_eq!(rows(&state, &second, "SELECT x FROM data_2"), [["2"]]);
        assert!(query(&state, &second, "SELECT x FROM data").is_err());
        let reopened = [first, second[0].clone()];
        assert_eq!(table_names(&state, &reopened), ["data", "data_2"]);
    }

    #[test]
    fn changed_file_is_read_again() {
        let dir = Dir::new("reload");
        let state = SqlState::default();
        let files = [dir.file("t.csv", "x\n1\n")];
        assert_eq!(rows(&state, &files, "SELECT SUM(x) FROM t"), [["1"]]);
        let files = [dir.file("t.csv", "x,y\n10,1\n20,2\n")];
        assert_eq!(
            rows(&state, &files, "SELECT SUM(x), SUM(y) FROM t"),
            [["30", "3"]]
        );
    }

    #[test]
    fn unreadable_file_does_not_hide_the_others() {
        let dir = Dir::new("broken");
        let state = SqlState::default();
        let files = [
            dir.file("bad.xlsx", "not a zip"),
            dir.file("ok.csv", "x\n1\n"),
        ];
        let errors = state
            .with_engine(&files, |e| Ok(std::mem::take(&mut e.errors)))
            .unwrap();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].path, files[0].path);
        assert_eq!(rows(&state, &files, "SELECT x FROM ok"), [["1"]]);
    }

    #[test]
    fn only_select_is_allowed() {
        let dir = Dir::new("readonly");
        let state = SqlState::default();
        let files = [dir.file("t.csv", "x\n1\n")];
        rows(&state, &files, "SELECT * FROM t");
        let target = dir.0.join("out.db");
        for sql in [
            "DELETE FROM t".to_string(),
            "UPDATE t SET x = 2".to_string(),
            "DROP TABLE t".to_string(),
            "CREATE TABLE u (x)".to_string(),
            "PRAGMA journal_mode".to_string(),
            "BEGIN".to_string(),
            format!("ATTACH '{}' AS o", target.display()),
            format!("VACUUM INTO '{}'", target.display()),
        ] {
            let error = query(&state, &files, &sql).unwrap_err();
            assert!(error.contains("SELECT だけ"), "{sql}: {error}");
        }
        assert!(!target.exists());
        assert_eq!(rows(&state, &files, "SELECT x FROM t"), [["1"]]);
        assert_eq!(
            rows(
                &state,
                &files,
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3)
                 SELECT i, SUM(i) OVER (ORDER BY i) FROM n"
            ),
            [["1", "1"], ["2", "3"], ["3", "6"]]
        );
    }

    #[test]
    fn mistakes_are_explained() {
        let dir = Dir::new("errors");
        let state = SqlState::default();
        let files = [dir.file("t.csv", "x\n1\n")];
        for (sql, expected) in [
            ("SELECT * FROM missing", "使える表: t"),
            ("SELECT \"typo\" FROM t", "列 \"typo\" はありません"),
            ("SELECT typo FROM t", "列 typo はありません"),
            ("SELEC 1", "SQL エラー"),
            ("SELECT 1; SELECT 2", "1 つずつ"),
            ("  -- comment", "入力してください"),
        ] {
            let error = query(&state, &files, sql).unwrap_err();
            assert!(error.contains(expected), "{sql}: {error}");
        }
    }

    #[test]
    fn long_results_are_cut_and_exported_in_full() {
        let dir = Dir::new("export");
        let state = SqlState::default();
        let cache = CsvCache::default();
        let body: String = (0..50).map(|i| format!("{i},\n")).collect();
        let files = [dir.file("t.csv", &format!("x,空\n{body}"))];
        let output = dir.0.join("out.csv");
        state
            .with_engine(&files, |e| {
                let result = e.run("SELECT * FROM t", &cache, 10, usize::MAX)?;
                assert_eq!((result.rows.len(), result.truncated), (10, true));
                let result = e.run("SELECT * FROM t", &cache, 50, usize::MAX)?;
                assert_eq!((result.rows.len(), result.truncated), (50, false));
                export_result(e, "SELECT * FROM t", &cache, &output.to_string_lossy())?;
                // 元のファイルは守る
                let error = export_result(e, "SELECT 1", &cache, &files[0].path).unwrap_err();
                assert!(error.contains("上書きできません"));
                Ok(())
            })
            .unwrap();
        let text = std::fs::read_to_string(&output).unwrap();
        assert!(text.starts_with("\u{feff}x,空\n0,\n"));
        assert_eq!(text.lines().count(), 51);
    }

    #[test]
    fn cancel_stops_a_running_query_and_the_next_one_works() {
        let dir = Dir::new("cancel");
        let state = SqlState::default();
        let files = [dir.file("t.csv", "x\n1\n")];
        let endless = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)
                       SELECT COUNT(*) FROM n";
        std::thread::scope(|scope| {
            let running = scope.spawn(|| query(&state, &files, endless));
            std::thread::sleep(std::time::Duration::from_millis(200));
            state.control.epoch.fetch_add(1, Ordering::Relaxed);
            assert_eq!(running.join().unwrap().unwrap_err(), CANCELLED);
        });
        assert_eq!(rows(&state, &files, "SELECT x FROM t"), [["1"]]);
    }

    #[test]
    fn numbers_are_shown_without_rounding_noise() {
        assert_eq!(real_text(0.1 + 0.2), "0.3");
        assert_eq!(real_text(1234567.25), "1234567.25");
        assert_eq!(real_text(-2.0), "-2");
        assert_eq!(real_text(0.0), "0");
        assert_eq!(real_text(1e300), "1e300");
    }

    #[test]
    fn sqlite_files_join_with_csv_and_follow_changes() {
        let (dir, db) = crate::sqlite_commands::tests::make_db(
            "engine",
            "CREATE TABLE users (id INTEGER, name TEXT, score NUMERIC);
             INSERT INTO users VALUES (1, 'x', 1.5), (2, 'y', 2);
             CREATE TABLE \"order items\" (id INT); INSERT INTO \"order items\" VALUES (7);
             CREATE VIEW named AS SELECT name FROM users;",
        );
        let csv = dir.join("sales.csv").to_string_lossy().into_owned();
        std::fs::write(&csv, "user_id,amount\n1,100\n1,50\n2,10\n").unwrap();
        let cache = CsvCache::default();
        let state = SqlState::default();
        let file = |path: &str| SqlFile {
            path: path.into(),
            delimiter: None,
        };
        let files = [file(&csv), file(&db)];
        let run = |files: &[SqlFile], sql: &str| {
            state.with_engine(files, |e| {
                e.run(sql, &cache, 100, 1_000_000).map(|r| r.rows)
            })
        };
        let names = state
            .with_engine(&files, |e| {
                let info = e.load(e.find("users").unwrap(), &cache)?;
                assert_eq!(info.rows, 2);
                let kinds: Vec<_> = info.columns.iter().map(|c| c.kind).collect();
                assert_eq!(kinds, ["integer", "text", "real"]);
                Ok(e.sources
                    .iter()
                    .map(|s| s.table.sql.clone())
                    .collect::<Vec<_>>())
            })
            .unwrap();
        assert_eq!(names, ["sales", "\"order items\"", "users", "named"]);
        let joined = "SELECT name, SUM(amount) FROM sales JOIN users ON user_id = id GROUP BY name";
        let row = |a: &str, b: &str| vec![Some(a.to_string()), Some(b.to_string())];
        assert_eq!(
            run(&files, joined).unwrap(),
            [row("x", "150"), row("y", "10")]
        );
        assert_eq!(
            run(&files, "SELECT * FROM \"order items\"").unwrap().len(),
            1
        );
        assert_eq!(run(&files, "SELECT * FROM named").unwrap().len(), 2);
        // 元のファイルは、つないだ名前を使っても変えられない
        for sql in ["DELETE FROM users", "DELETE FROM folio_db_1.users"] {
            assert_eq!(run(&files, sql).unwrap_err(), ONLY_SELECT);
        }

        let writer = Connection::open(&db).unwrap();
        writer
            .execute_batch("CREATE TABLE more (id); INSERT INTO more VALUES (1); INSERT INTO users VALUES (3, 'z', 0)")
            .unwrap();
        assert_eq!(run(&files, "SELECT * FROM users, more").unwrap().len(), 3);
        // 閉じると切り離され、同じ名前の表が別のファイルにあれば番号が付く
        assert!(run(&files[..1], "SELECT * FROM users").is_err());
        state
            .with_engine(&files[..1], |e| {
                assert!(e.attached.is_empty());
                Ok(())
            })
            .unwrap();
        let (dir2, db2) =
            crate::sqlite_commands::tests::make_db("engine2", "CREATE TABLE users (id)");
        let both = [file(&db), file(&db2)];
        assert!(run(&both, "SELECT * FROM users_2").unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(dir2).unwrap();
    }
}
