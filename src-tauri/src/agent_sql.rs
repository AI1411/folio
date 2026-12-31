//! AI エージェントに、開いている表の列と、SELECT の結果を返す。
//!
//! 利用者の SQL パネルとは別のデータベースを使う。渡してよいファイルだけを写すので、
//! ほかのファイルは名前も分からず、パネルの実行を待たせたり中止したりすることもない。

use serde::Serialize;
use std::time::Duration;

use crate::csv_commands::CsvCache;
use crate::sql_commands::{SqlFile, SqlFileError, SqlState, SqlTable, SqlTableInfo, CANCELLED};
use crate::utils::catch_panic;

/// 1 回の依頼に使ってよい時間。agent.rs で答えを待つ時間より短くする
const TIME_LIMIT: Duration = Duration::from_secs(30);
/// 会話に収まるよう、画面に出す結果よりずっと小さくする
const DEFAULT_ROWS: usize = 200;
const MAX_ROWS: usize = 1_000;
const MAX_BYTES: usize = 100 * 1024;
const MAX_CELL_CHARS: usize = 2_000;
/// 一覧で返す列の数の合計
const MAX_LISTED_COLUMNS: usize = 1_000;

#[derive(Default)]
pub struct AgentSql(SqlState);

#[derive(Debug, Serialize)]
pub struct AgentTable {
    #[serde(flatten)]
    table: SqlTable,
    /// 読み込めなかったか、時間が足りなければ None
    info: Option<SqlTableInfo>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AgentTables {
    tables: Vec<AgentTable>,
    errors: Vec<SqlFileError>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct AgentRows {
    columns: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    /// 行数か大きさの上限を超えたので、先頭だけを返した
    truncated: bool,
    /// 長すぎて途中で切ったセルの数
    cut_cells: usize,
}

fn list(
    state: &AgentSql,
    cache: &CsvCache,
    files: &[SqlFile],
    only: Option<&str>,
    limit: Duration,
) -> Result<AgentTables, String> {
    state.0.with_engine_within(files, Some(limit), |engine| {
        let wanted: Vec<usize> = (0..engine.table_count())
            .filter(|&i| only.is_none_or(|name| engine.table(i).name.eq_ignore_ascii_case(name)))
            .collect();
        if let (Some(name), true) = (only, wanted.is_empty()) {
            return Err(format!(
                "No table is named {name}. Call list_tables without `table`."
            ));
        }
        let mut listed = 0;
        let mut tables = Vec::new();
        for i in wanted {
            let table = engine.table(i).clone();
            let loaded = if listed < MAX_LISTED_COLUMNS && engine.keep_going() {
                engine.load(i, cache).map(Some)
            } else {
                Ok(None)
            };
            let (info, error) = match loaded {
                Ok(info) => (info, None),
                Err(message) if message == CANCELLED => (None, None),
                Err(message) => (None, Some(message)),
            };
            listed += info.as_ref().map_or(0, |info| info.columns.len());
            tables.push(AgentTable { table, info, error });
        }
        Ok(AgentTables {
            tables,
            errors: engine.take_errors(),
        })
    })
}

fn query(
    state: &AgentSql,
    cache: &CsvCache,
    files: &[SqlFile],
    sql: &str,
    max_rows: Option<usize>,
    limit: Duration,
) -> Result<AgentRows, String> {
    let max_rows = max_rows.unwrap_or(DEFAULT_ROWS).clamp(1, MAX_ROWS);
    let result = state.0.with_engine_within(files, Some(limit), |engine| {
        let mut rows: Vec<Vec<Option<String>>> = Vec::new();
        let (mut bytes, mut truncated, mut cut_cells) = (0, false, 0);
        let columns = engine.for_each_result(sql, cache, |mut row| {
            for cell in row.iter_mut().flatten() {
                if let Some((at, _)) = cell.char_indices().nth(MAX_CELL_CHARS) {
                    cell.truncate(at);
                    cell.push('…');
                    cut_cells += 1;
                }
            }
            bytes += row.iter().flatten().map(|s| s.len() + 3).sum::<usize>();
            if rows.is_empty() && bytes > MAX_BYTES {
                return Err("One row is over 100 KB. Select fewer columns.".to_string());
            }
            if rows.len() >= max_rows || bytes > MAX_BYTES {
                truncated = true;
                return Ok(false);
            }
            rows.push(row);
            Ok(true)
        })?;
        Ok(AgentRows {
            columns,
            rows,
            truncated,
            cut_cells,
        })
    });
    result.map_err(|e| match e.as_str() {
        CANCELLED => format!(
            "The query was stopped because it took over {} seconds. Narrow it down or aggregate less data.",
            limit.as_secs()
        ),
        _ => e,
    })
}

/// 開いている表と列。table があれば、その表だけを返す
#[tauri::command(async)]
pub fn agent_tables(
    files: Vec<SqlFile>,
    table: Option<String>,
    state: tauri::State<'_, AgentSql>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<AgentTables, String> {
    catch_panic(|| list(&state, &cache, &files, table.as_deref(), TIME_LIMIT))
}

/// SELECT を 1 つ実行し、結果の先頭を返す
#[tauri::command(async)]
pub fn agent_query(
    files: Vec<SqlFile>,
    query: String,
    max_rows: Option<usize>,
    state: tauri::State<'_, AgentSql>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<AgentRows, String> {
    catch_panic(|| self::query(&state, &cache, &files, &query, max_rows, TIME_LIMIT))
}

/// エージェントのために写した表を捨て、メモリとディスクを返す
#[tauri::command(async)]
pub fn release_agent_tables(state: tauri::State<'_, AgentSql>) {
    state.0.release();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn csv(name: &str, content: &str) -> (PathBuf, SqlFile) {
        let dir = std::env::temp_dir().join(format!("folio-agent-sql-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, content).unwrap();
        let file = SqlFile {
            path: path.to_string_lossy().into_owned(),
            delimiter: None,
        };
        (path, file)
    }

    const LONG: Duration = Duration::from_secs(20);

    #[test]
    fn lists_columns_and_answers_only_selects() {
        let (path, file) = csv("agent_sales.csv", "店,金額\n東京,100\n大阪,\n");
        let (state, cache) = (AgentSql::default(), CsvCache::default());
        let files = [file];
        let listed = list(&state, &cache, &files, None, LONG).unwrap();
        let info = listed.tables[0].info.as_ref().unwrap();
        assert_eq!((info.rows, info.columns[1].kind), (2, "integer"));
        assert!(list(&state, &cache, &files, Some("none"), LONG).is_err());

        let run = |sql: &str, rows| query(&state, &cache, &files, sql, rows, LONG);
        let all = run("SELECT 店, 金額 FROM agent_sales", None).unwrap();
        assert_eq!(all.rows[1], [Some("大阪".to_string()), None]);
        assert!(!all.truncated);
        assert!(run("SELECT * FROM agent_sales", Some(1)).unwrap().truncated);
        for bad in [
            "DELETE FROM agent_sales",
            "PRAGMA table_list",
            "SELECT 1; SELECT 2",
        ] {
            assert!(run(bad, None).is_err(), "{bad}");
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn results_are_limited_in_rows_size_and_time() {
        let (state, cache) = (AgentSql::default(), CsvCache::default());
        let run = |sql: &str, rows, limit| query(&state, &cache, &[], sql, rows, limit);
        let numbers = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)";
        let many = run(&format!("{numbers} SELECT i FROM n"), Some(9_999), LONG).unwrap();
        assert_eq!((many.rows.len(), many.truncated), (MAX_ROWS, true));
        let wide = format!("{numbers} SELECT replace(printf('%5000d', i), ' ', 'あ') FROM n");
        let wide = run(&wide, None, LONG).unwrap();
        assert!(wide.truncated && wide.rows.len() < 20 && wide.cut_cells >= wide.rows.len());

        let endless = format!("{numbers} SELECT count(*) FROM n");
        let late = run(&endless, None, Duration::from_millis(100)).unwrap_err();
        assert!(late.contains("took over"), "{late}");
        // 止めた後も、次の依頼に答える
        assert_eq!(run("SELECT 1", None, LONG).unwrap().rows.len(), 1);
    }
}
