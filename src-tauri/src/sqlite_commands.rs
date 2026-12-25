//! SQLite のデータベースファイルを、変更せずに読む。

use rusqlite::functions::FunctionFlags;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use crate::csv_commands::build_search_regex;
use crate::sql_commands::{cell_text, quote_identifier, sqlite_message, CANCELLED};
use crate::utils::{assert_regular_file, catch_panic};

/// SQLite のデータベースとして開く拡張子 (小文字)
pub(crate) const SQLITE_EXTENSIONS: &[&str] = &["db", "db3", "sqlite", "sqlite3"];
pub(crate) const SQLITE_MAGIC: &[u8] = b"SQLite format 3\0";

/// 1 回に返す行数の上限
const MAX_PAGE_ROWS: usize = 1_000;
/// 表に出す 1 つの値の長さの上限。長い JSON などが並ぶ表でも、画面を止めない
const MAX_CELL_CHARS: usize = 20_000;
/// 関数 1 回に渡せる引数の数には上限がある
const COLUMNS_PER_MATCH: usize = 100;

#[derive(Debug, Serialize, PartialEq)]
pub struct SqliteTable {
    pub name: String,
    /// "table" | "view"
    pub kind: &'static str,
    /// CREATE 文
    pub definition: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct SqliteSort {
    pub column: String,
    pub descending: bool,
}

/// 検索欄に入れた文字。どれかの列に含まれる行だけにする
#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SqliteFilter {
    pub query: String,
    pub use_regex: bool,
    pub case_sensitive: bool,
}

#[derive(Debug, Serialize)]
pub struct SqliteRows {
    pub columns: Vec<String>,
    /// NULL は None
    pub rows: Vec<Vec<Option<String>>>,
}

/// 新しい依頼が来たら、同じファイルの同じ種類の古い処理を止める
#[derive(Default)]
pub struct SqliteState(Mutex<HashMap<String, Arc<AtomicU64>>>);

impl SqliteState {
    fn take_over(&self, kind: &str, path: &str) -> impl Fn() -> bool + Send + 'static {
        let mut epochs = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let epoch = Arc::clone(epochs.entry(format!("{kind}\0{path}")).or_default());
        let mine = epoch.fetch_add(1, Ordering::Relaxed) + 1;
        move || epoch.load(Ordering::Relaxed) != mine
    }
}

/// 先頭のバイト列で、SQLite のファイルかを見る
pub(crate) fn is_sqlite(path: &Path) -> bool {
    let mut head = [0; SQLITE_MAGIC.len()];
    fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .is_ok()
        && head == SQLITE_MAGIC
}

pub(crate) fn wal_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push("-wal");
    name.into()
}

/// ファイルが変わったかを見分ける印。WAL 方式では、本体を変えずに -wal だけに書かれることがある
pub(crate) fn wal_stamp(path: &str) -> Option<(u64, Option<SystemTime>)> {
    let meta = fs::metadata(wal_path(Path::new(path))).ok()?;
    Some((meta.len(), meta.modified().ok()))
}

/// 読み取り専用で開くための URI。SQLite のファイルでなければエラーにする
pub(crate) fn readonly_uri(path: &str) -> Result<String, String> {
    let file = Path::new(path);
    let size = assert_regular_file(file)?;
    let mut head = Vec::new();
    fs::File::open(file)
        .and_then(|f| f.take(20).read_to_end(&mut head))
        .map_err(|e| e.to_string())?;
    if size > 0 && !head.starts_with(SQLITE_MAGIC) {
        return Err("SQLite のデータベースではないか、暗号化されています".to_string());
    }
    // WAL 方式のファイルは、読むだけでも隣に -wal と -shm が作られる。使っているアプリが
    // 無ければ (-wal が無ければ)、変わらないファイルとして開いて、何も作らせない
    let idle_wal = head.get(18) == Some(&2) && !wal_path(file).exists();
    let mut uri = String::from("file:");
    for byte in path.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'.' | b'_' | b'-' => {
                uri.push(byte as char)
            }
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri.push_str(if idle_wal { "?immutable=1" } else { "?mode=ro" });
    Ok(uri)
}

fn open(path: &str) -> Result<Connection, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
    let conn = Connection::open_with_flags(readonly_uri(path)?, flags).map_err(explain)?;
    // 受け取ったファイルのビューなどから、危険な関数を呼ばせない
    conn.execute_batch("PRAGMA trusted_schema = OFF")
        .map_err(explain)?;
    Ok(conn)
}

pub(crate) fn explain(error: rusqlite::Error) -> String {
    use rusqlite::ErrorCode;
    match error.sqlite_error_code() {
        Some(ErrorCode::OperationInterrupted) => CANCELLED.to_string(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => {
            "ほかのアプリが書き込んでいるため読めません。少し待って読み直してください".to_string()
        }
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => {
            "SQLite のファイルが壊れています".to_string()
        }
        _ => format!("SQLite のエラー: {}", sqlite_message(&error)),
    }
}

/// 表とビューの一覧。SQLite や全文検索が内部で使う表は除く
pub(crate) fn list_tables(
    conn: &Connection,
    schema: &str,
) -> rusqlite::Result<Vec<(String, &'static str)>> {
    let mut statement = conn.prepare(
        "SELECT name, type FROM pragma_table_list
         WHERE schema = ?1 AND type <> 'shadow' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY type = 'view', name COLLATE NOCASE",
    )?;
    let rows = statement.query_map([schema], |row| {
        let kind: String = row.get(1)?;
        Ok((row.get(0)?, if kind == "view" { "view" } else { "table" }))
    })?;
    rows.collect()
}

#[tauri::command(async)]
pub fn sqlite_tables(path: String) -> Result<Vec<SqliteTable>, String> {
    catch_panic(move || {
        let conn = open(&path)?;
        let tables = list_tables(&conn, "main").map_err(explain)?;
        let mut statement = conn
            .prepare("SELECT sql FROM sqlite_schema WHERE name = ?1 AND type IN ('table', 'view')")
            .map_err(explain)?;
        Ok(tables
            .into_iter()
            .map(|(name, kind)| SqliteTable {
                definition: statement.query_row([&name], |row| row.get(0)).ok(),
                name,
                kind,
            })
            .collect())
    })
}

fn column_names(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let sql = format!("SELECT * FROM {} LIMIT 0", quote_identifier(table));
    let statement = conn.prepare(&sql).map_err(explain)?;
    Ok(statement.column_names().map(str::to_string).collect())
}

/// `FROM 表 WHERE 条件`。条件では、検索欄の文字を調べる関数に列を渡す
fn from_clause(
    conn: &Connection,
    table: &str,
    columns: &[String],
    filter: Option<&SqliteFilter>,
) -> Result<String, String> {
    let mut sql = format!("FROM {}", quote_identifier(table));
    let Some(filter) = filter else {
        return Ok(sql);
    };
    let Some(regex) = build_search_regex(&filter.query, filter.use_regex, filter.case_sensitive)
        .map_err(|_| "正規表現が正しくありません".to_string())?
    else {
        return Ok(sql);
    };
    conn.create_scalar_function(
        "folio_match",
        -1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        move |ctx| {
            Ok((0..ctx.len()).any(|i| match ctx.get_raw(i) {
                ValueRef::Text(text) => regex.is_match(&String::from_utf8_lossy(text)),
                ValueRef::Integer(n) => regex.is_match(&n.to_string()),
                value @ ValueRef::Real(_) => cell_text(value).is_some_and(|t| regex.is_match(&t)),
                ValueRef::Null | ValueRef::Blob(_) => false,
            }))
        },
    )
    .map_err(explain)?;
    let conditions: Vec<String> = columns
        .chunks(COLUMNS_PER_MATCH)
        .map(|chunk| {
            let names: Vec<String> = chunk.iter().map(|c| quote_identifier(c)).collect();
            format!("folio_match({})", names.join(", "))
        })
        .collect();
    sql.push_str(&format!(" WHERE {}", conditions.join(" OR ")));
    Ok(sql)
}

fn has_rowid(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND name = ?1 AND type = 'table' AND wr = 0",
        [table],
        |_| Ok(()),
    )
    .is_ok()
}

fn shorten(text: String) -> String {
    match text.char_indices().nth(MAX_CELL_CHARS) {
        Some((end, _)) => format!("{}…（全 {} 文字）", &text[..end], text.chars().count()),
        None => text,
    }
}

fn read_rows(
    conn: &Connection,
    table: &str,
    offset: usize,
    limit: usize,
    sort: Option<&SqliteSort>,
    filter: Option<&SqliteFilter>,
) -> Result<SqliteRows, String> {
    let columns = column_names(conn, table)?;
    let from = from_clause(conn, table, &columns, filter)?;
    let order = match sort {
        Some(SqliteSort { column, descending }) => {
            let name = quote_identifier(column);
            let direction = if *descending { "DESC" } else { "ASC" };
            // 同じ値の行の順が、ページごとに変わらないようにする
            let tie = if has_rowid(conn, table) {
                ", rowid"
            } else {
                ""
            };
            format!(" ORDER BY {name} IS NULL, {name} {direction}{tie}")
        }
        None => String::new(),
    };
    let limit = limit.min(MAX_PAGE_ROWS);
    let sql = format!("SELECT * {from}{order} LIMIT {limit} OFFSET {offset}");
    let mut statement = conn.prepare(&sql).map_err(explain)?;
    let rows = statement
        .query_map([], |row| {
            (0..columns.len())
                .map(|i| Ok(cell_text(row.get_ref(i)?).map(shorten)))
                .collect()
        })
        .and_then(|rows| rows.collect())
        .map_err(explain)?;
    Ok(SqliteRows { columns, rows })
}

fn count_rows(
    conn: &Connection,
    table: &str,
    filter: Option<&SqliteFilter>,
) -> Result<usize, String> {
    let columns = column_names(conn, table)?;
    let from = from_clause(conn, table, &columns, filter)?;
    conn.query_row(&format!("SELECT count(*) {from}"), [], |row| {
        row.get::<_, i64>(0)
    })
    .map(|n| n as usize)
    .map_err(explain)
}

#[tauri::command(async)]
pub fn read_sqlite_rows(
    path: String,
    table: String,
    offset: usize,
    limit: usize,
    sort: Option<SqliteSort>,
    filter: Option<SqliteFilter>,
    state: tauri::State<'_, SqliteState>,
) -> Result<SqliteRows, String> {
    let stopped = state.take_over("rows", &path);
    catch_panic(move || {
        let mut conn = open(&path)?;
        conn.progress_handler(10_000, Some(stopped))
            .map_err(explain)?;
        read_rows(&conn, &table, offset, limit, sort.as_ref(), filter.as_ref())
    })
}

/// 行数。大きな表では時間がかかるので、行を読むのとは別に数える
#[tauri::command(async)]
pub fn count_sqlite_rows(
    path: String,
    table: String,
    filter: Option<SqliteFilter>,
    state: tauri::State<'_, SqliteState>,
) -> Result<usize, String> {
    let stopped = state.take_over("count", &path);
    catch_panic(move || {
        let mut conn = open(&path)?;
        conn.progress_handler(10_000, Some(stopped))
            .map_err(explain)?;
        count_rows(&conn, &table, filter.as_ref())
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn make_db(name: &str, sql: &str) -> (PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("folio_sqlite_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // URI で意味を持つ文字が名前に入っていても開けること
        let path = dir.join("a b%#?.db");
        Connection::open(&path).unwrap().execute_batch(sql).unwrap();
        let path = path.to_string_lossy().into_owned();
        (dir, path)
    }

    fn filter(query: &str) -> Option<SqliteFilter> {
        Some(SqliteFilter {
            query: query.into(),
            use_regex: false,
            case_sensitive: false,
        })
    }

    #[test]
    fn lists_tables_and_views_without_internal_ones() {
        let (dir, path) = make_db(
            "list",
            "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
             INSERT INTO users (name) VALUES ('a');
             CREATE TABLE \"Order\" (id);
             CREATE VIEW names AS SELECT name FROM users;
             CREATE VIRTUAL TABLE docs USING fts5(body);",
        );
        let tables = sqlite_tables(path).unwrap();
        let names: Vec<_> = tables.iter().map(|t| (t.name.as_str(), t.kind)).collect();
        assert_eq!(
            names,
            [
                ("docs", "table"),
                ("Order", "table"),
                ("users", "table"),
                ("names", "view")
            ]
        );
        assert!(tables[2]
            .definition
            .as_ref()
            .unwrap()
            .starts_with("CREATE TABLE users"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_sorts_filters_and_pages() {
        let (dir, path) = make_db(
            "rows",
            "CREATE TABLE t (id INTEGER PRIMARY KEY, \"a \"\"b\" TEXT, n REAL, data BLOB);
             INSERT INTO t VALUES (1, 'Apple', 0.1, x'0102'), (2, NULL, 2, NULL), (3, 'apple pie', NULL, NULL), (4, 'b', 30, NULL);",
        );
        let conn = open(&path).unwrap();
        let ids = |sort: Option<(&str, bool)>, f: Option<SqliteFilter>, offset, limit| {
            let sort = sort.map(|(column, descending)| SqliteSort {
                column: column.into(),
                descending,
            });
            let rows = read_rows(&conn, "t", offset, limit, sort.as_ref(), f.as_ref()).unwrap();
            rows.rows
                .into_iter()
                .map(|r| r[0].clone().unwrap())
                .collect::<Vec<_>>()
        };
        let all = read_rows(&conn, "t", 0, 10, None, None).unwrap();
        assert_eq!(all.columns, ["id", "a \"b", "n", "data"]);
        assert_eq!(all.rows[0][3].as_deref(), Some("(バイナリ 2 バイト)"));
        assert_eq!(all.rows[1][1], None);
        // NULL は、昇順でも降順でも最後に置く
        assert_eq!(ids(Some(("n", false)), None, 0, 10), ["1", "2", "4", "3"]);
        assert_eq!(ids(Some(("n", true)), None, 0, 10), ["4", "2", "1", "3"]);
        assert_eq!(ids(Some(("n", true)), None, 1, 2), ["2", "1"]);
        assert_eq!(ids(None, filter("APPLE"), 0, 10), ["1", "3"]);
        assert_eq!(ids(None, filter("30"), 0, 10), ["4"]);
        assert_eq!(count_rows(&conn, "t", None).unwrap(), 4);
        assert_eq!(count_rows(&conn, "t", filter("apple").as_ref()).unwrap(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn never_changes_the_file_or_leaves_anything_beside_it() {
        let (dir, path) = make_db(
            "wal",
            "PRAGMA journal_mode = WAL; CREATE TABLE t (id); INSERT INTO t VALUES (1);",
        );
        let files = || {
            let mut names: Vec<_> = fs::read_dir(&dir)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        assert_eq!(files().len(), 1);
        let conn = open(&path).unwrap();
        assert_eq!(count_rows(&conn, "t", None).unwrap(), 1);
        assert!(conn.execute_batch("INSERT INTO t VALUES (2)").is_err());
        drop(conn);
        assert_eq!(files().len(), 1);

        // ほかのアプリが使っている間は、まだ本体に書かれていない行も読める
        let writer = Connection::open(&path).unwrap();
        writer.execute_batch("INSERT INTO t VALUES (2)").unwrap();
        assert!(wal_stamp(&path).is_some());
        assert_eq!(count_rows(&open(&path).unwrap(), "t", None).unwrap(), 2);
        drop(writer);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_other_files_and_stops_old_requests() {
        let dir = std::env::temp_dir().join(format!("folio_sqlite_bad_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("thumbs.db").to_string_lossy().into_owned();
        fs::write(&path, b"something else").unwrap();
        assert!(sqlite_tables(path).unwrap_err().contains("SQLite"));
        fs::remove_dir_all(dir).unwrap();

        let state = SqliteState::default();
        let first = state.take_over("rows", "/a.db");
        let other = state.take_over("count", "/a.db");
        let second = state.take_over("rows", "/a.db");
        assert!(first() && !second() && !other());
    }
}
