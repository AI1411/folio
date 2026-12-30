//! 報告書の数字を選んで、開いている表のどの集計から出たものかを探すコマンド。

use serde::Serialize;

use crate::csv_commands::CsvCache;
use crate::json_table;
use crate::number_trace::{parse_target, trace, Candidate, Condition, Context, Rounding, Test};
use crate::sql_commands::{
    row_id_name, sql_identifier, Engine, LoadedTable, SqlColumn, SqlFile, SqlFileError, SqlState,
    CANCELLED,
};
use crate::utils::catch_panic;

/// 画面に出す候補の数
const MAX_CANDIDATES: usize = 20;
/// 最初の候補を「有力」とみなす条件。公開データの表 123 個で測り、有力としたものの
/// 95% 以上が正しく、表と関係のない数字では 2% ほどしか有力にならない値を選んだ
const LIKELY_COST: f64 = 5.0;
const LIKELY_GAP: f64 = 0.7;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct TraceCondition {
    pub column: String,
    pub value: String,
    /// 選んだ数字の前後の文に出てくる
    pub mentioned: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct TraceCandidate {
    pub table: String,
    pub path: String,
    pub sheet: Option<String>,
    /// 合計した列。件数なら None
    pub sum_column: Option<String>,
    pub conditions: Vec<TraceCondition>,
    pub value: f64,
    pub rows: usize,
    /// "exact" | "nearest" | "down" | "up"
    pub rounding: &'static str,
    /// この集計を求める SQL
    pub sql: String,
    /// 集計した行を取り出す SQL。has_row_number なら、最初の列は元の行番号 (1 始まり)
    pub rows_sql: String,
    pub has_row_number: bool,
}

#[derive(Debug, Serialize)]
pub struct TraceResult {
    /// 最初の候補が、偶然の一致とは考えにくい
    pub likely: bool,
    pub candidates: Vec<TraceCandidate>,
    /// 調べられなかったファイルや表
    pub errors: Vec<SqlFileError>,
}

fn condition_sql(column: &SqlColumn, test: &Test) -> String {
    let quote = |text: &str| format!("'{}'", text.replace('\'', "''"));
    match test {
        Test::Text(text) => format!("{} = {}", column.sql, quote(text)),
        Test::Number(n) => format!("{} = {n}", column.sql),
        Test::Prefix(prefix) => format!("{} LIKE {}", column.sql, quote(&format!("{prefix}%"))),
    }
}

fn condition_label(test: &Test) -> String {
    match test {
        Test::Text(text) => text.clone(),
        Test::Number(n) => n.to_string(),
        Test::Prefix(prefix) => prefix.trim_end_matches(['-', '/']).to_string(),
    }
}

fn describe(loaded: &LoadedTable, engine: &Engine, index: usize, c: Candidate) -> TraceCandidate {
    let table = engine.table(index);
    let name = sql_identifier(&table.name);
    let filter: Vec<String> = c
        .conditions
        .iter()
        .map(|Condition { column, test, .. }| condition_sql(&loaded.columns[*column], test))
        .collect();
    let filter = if filter.is_empty() {
        String::new()
    } else {
        format!("\nWHERE {}", filter.join(" AND "))
    };
    let measure = match c.sum {
        Some(column) => format!("SUM({})", loaded.columns[column].sql),
        None => "COUNT(*)".to_string(),
    };
    let row_id = row_id_name(&loaded.columns).filter(|_| engine.has_row_numbers(index));
    let selected = row_id.map_or("*".to_string(), |id| format!("{id}, *"));
    TraceCandidate {
        table: table.name.clone(),
        path: table.path.clone(),
        sheet: table.sheet.clone(),
        sum_column: c.sum.map(|column| loaded.columns[column].name.clone()),
        conditions: c
            .conditions
            .iter()
            .map(|condition| TraceCondition {
                column: loaded.columns[condition.column].name.clone(),
                value: condition_label(&condition.test),
                mentioned: condition.mentioned,
            })
            .collect(),
        value: c.value,
        rows: c.rows,
        rounding: match c.rounding {
            Rounding::Exact => "exact",
            Rounding::Nearest => "nearest",
            Rounding::Down => "down",
            Rounding::Up => "up",
        },
        sql: format!("SELECT {measure}\nFROM {name}{filter}"),
        rows_sql: format!("SELECT {selected}\nFROM {name}{filter}"),
        has_row_number: row_id.is_some(),
    }
}

fn trace_in(
    engine: &mut Engine,
    cache: &CsvCache,
    text: &str,
    before: &str,
    after: &str,
) -> Result<TraceResult, String> {
    let target = parse_target(text)?;
    let context = Context::new(before, after);
    let mut errors = engine.take_errors();
    // 設定ファイルなど、表でない JSON を開いているのは普通のことなので知らせない
    errors.retain(|e| !json_table::is_json(&e.path));
    let mut found: Vec<(f64, TraceCandidate)> = Vec::new();
    for index in 0..engine.table_count() {
        let loaded = match engine.read_table(index, cache) {
            Ok(loaded) => loaded,
            Err(message) if message == CANCELLED => return Err(message),
            Err(message) => {
                errors.push(SqlFileError {
                    path: engine.table(index).path.clone(),
                    message,
                });
                continue;
            }
        };
        let candidates = trace(&loaded.data, &target, &context, || engine.keep_going())
            .ok_or_else(|| CANCELLED.to_string())?;
        for candidate in candidates.into_iter().take(MAX_CANDIDATES) {
            let cost = candidate.cost;
            found.push((cost, describe(&loaded, engine, index, candidate)));
        }
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    let likely = match found.as_slice() {
        [] => false,
        [first] => first.0 <= LIKELY_COST,
        [first, second, ..] => first.0 <= LIKELY_COST && second.0 - first.0 >= LIKELY_GAP,
    };
    found.truncate(MAX_CANDIDATES);
    Ok(TraceResult {
        likely,
        candidates: found.into_iter().map(|(_, c)| c).collect(),
        errors,
    })
}

/// text に書かれた数字になる、合計と件数を探す。before と after は、その前後の文。
#[tauri::command(async)]
pub fn trace_number(
    files: Vec<SqlFile>,
    text: String,
    before: String,
    after: String,
    state: tauri::State<'_, SqlState>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<TraceResult, String> {
    catch_panic(|| {
        state.with_engine(&files, |engine| {
            trace_in(engine, &cache, &text, &before, &after)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xlsx_commands::tests::write_test_xlsx;

    const SALES: &str = "日付,店舗,商品,数量,金額\n\
        2026-10-03,東京,ペン,2,\"1,200\"\n\
        2026-11-05,東京,ペン,5,\"3,140\"\n\
        2026-11-09,大阪,ノート,1,\"800\"\n\
        2026-11-21,東京,ノート,4,\"5,270\"\n\
        2026-12-01,大阪,ペン,3,\"1,810\"\n";

    fn csv(name: &str, content: &str) -> SqlFile {
        let dir = std::env::temp_dir().join(format!("folio_trace_{name}_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("売上.csv");
        std::fs::write(&path, content).unwrap();
        SqlFile {
            path: path.to_string_lossy().into_owned(),
            delimiter: None,
        }
    }

    /// 逆引きの結果と、最初の候補の SQL を実際に実行した値
    fn run(file: SqlFile, text: &str, before: &str, after: &str) -> (TraceResult, Vec<String>) {
        let state = SqlState::default();
        let cache = CsvCache::default();
        state
            .with_engine(&[file], |engine| {
                let result = trace_in(engine, &cache, text, before, after)?;
                let mut values = Vec::new();
                if let Some(first) = result.candidates.first() {
                    for sql in [&first.sql, &first.rows_sql] {
                        for row in engine.run(sql, &cache, 100, 10_000)?.rows {
                            values.push(row[0].clone().unwrap());
                        }
                    }
                }
                Ok((result, values))
            })
            .unwrap()
    }

    #[test]
    fn finds_the_filtered_sum_and_its_source_rows() {
        let (result, values) = run(
            csv("sum", SALES),
            "8,410 円",
            "11 月の売上のうち、11月の東京の金額は",
            "だった。",
        );
        assert!(result.likely);
        let first = &result.candidates[0];
        assert_eq!(first.sum_column.as_deref(), Some("金額"));
        let conditions: Vec<_> = first
            .conditions
            .iter()
            .map(|c| (c.column.as_str(), c.value.as_str()))
            .collect();
        assert_eq!(conditions, [("日付", "2026-11"), ("店舗", "東京")]);
        assert_eq!(
            first.sql,
            "SELECT SUM(金額)\nFROM 売上\nWHERE 日付 LIKE '2026-11-%' AND 店舗 = '東京'"
        );
        // 1 つ目が集計、残りは元のファイルでの行番号
        assert_eq!(values, ["8410", "2", "4"]);
    }

    #[test]
    fn reads_rounded_amounts_and_counts() {
        let (result, _) = run(csv("total", SALES), "1.2万円", "売上の合計は", "。");
        assert_eq!(result.candidates[0].value, 12220.0);
        assert_eq!(result.candidates[0].rounding, "nearest");
        assert!(result.candidates[0].conditions.is_empty());

        let (result, _) = run(csv("count", SALES), "3 件", "東京の注文は", "だった");
        assert_eq!(result.candidates[0].sum_column, None);
        assert_eq!(result.candidates[0].conditions[0].value, "東京");
    }

    #[test]
    fn an_unrelated_number_has_no_likely_candidate() {
        let (result, _) = run(csv("none", SALES), "98,765 円", "売上は", "。");
        assert!(!result.likely);
        assert!(result.candidates.is_empty());
    }

    #[test]
    fn quotes_names_and_values_in_sql() {
        let (result, values) = run(
            csv(
                "quote",
                "rowid,shop name,amount\n7,O'Neil,12\n8,O'Neil,30\n9,Bob,5\n",
            ),
            "42",
            "O'Neil sold a total amount of",
            "",
        );
        assert!(result.candidates[0]
            .sql
            .contains("\"shop name\" = 'O''Neil'"));
        assert_eq!(values, ["42", "1", "2"]);
    }

    #[test]
    fn excel_rows_keep_their_position_when_blank_rows_are_skipped() {
        let sheet = r#"<sheetData>
            <row r="1"><c r="A1" t="inlineStr"><is><t>店舗</t></is></c><c r="B1" t="inlineStr"><is><t>金額</t></is></c></row>
            <row r="2"><c r="A2" t="inlineStr"><is><t>東京</t></is></c><c r="B2"><v>100</v></c></row>
            <row r="5"><c r="A5" t="inlineStr"><is><t>大阪</t></is></c><c r="B5"><v>250</v></c></row>
        </sheetData>"#;
        let path = write_test_xlsx("trace_rows", r#"<xf numFmtId="0"/>"#, sheet);
        let file = SqlFile {
            path: path.to_string_lossy().into_owned(),
            delimiter: None,
        };
        let (_, values) = run(file, "250円", "大阪の金額は", "");
        assert_eq!(values, ["250", "5"]);
    }
}
