//! 表の行に付けたコメントが、書き換わった後のファイルの何行目にあるかを探す。

use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::HashSet;
use std::sync::Arc;

use crate::csv_commands::{get_or_build_index, CsvCache, CsvIndex};
use crate::utils::catch_panic;
use crate::xlsx_commands::read_sheet_cells;

/// コメントを付けたときの行。位置はすべて 0 始まり
#[derive(Debug, Deserialize, Clone)]
pub struct RowAnchor {
    /// Excel のシート
    pub sheet: Option<String>,
    /// 控えた列の位置と名前。Excel では名前を使わない
    pub cols: Vec<usize>,
    pub names: Vec<String>,
    /// コメントを付けた列。cols のうちの何番目か
    pub marked: Vec<usize>,
    /// 控えた行の位置と、cols の順に並べた値
    pub rows: Vec<(usize, Vec<String>)>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Located {
    /// anchor の rows と同じ順の、今の位置
    pub rows: Vec<usize>,
    /// anchor の marked と同じ順の、今の列の位置
    pub cols: Vec<usize>,
    /// 表の左上が、シートの何行目の何列目か
    pub start: (usize, usize),
}

enum Table {
    Csv(Arc<CsvIndex>),
    Sheet {
        rows: Vec<Vec<String>>,
        start: (usize, usize),
    },
}

impl Table {
    fn read(
        cache: &CsvCache,
        path: &str,
        delimiter: Option<String>,
        sheet: Option<&str>,
    ) -> Result<Self, String> {
        let Some(sheet) = sheet else {
            return get_or_build_index(cache, path, delimiter).map(Self::Csv);
        };
        let cells = read_sheet_cells(path, sheet, || true)?.ok_or("中断しました")?;
        let mut rows = vec![Vec::new(); cells.rows];
        for (row, col, cell) in cells.cells {
            let row: &mut Vec<String> = &mut rows[row];
            row.resize(col, String::new());
            row.push(cell.value);
        }
        Ok(Self::Sheet {
            rows,
            start: cells.start,
        })
    }

    /// each に、行の位置と、列の値を返す関数を渡す
    fn each_row(
        &self,
        mut each: impl FnMut(usize, &dyn Fn(usize) -> String),
    ) -> Result<(), String> {
        match self {
            Self::Csv(index) => {
                let mut reader = csv::ReaderBuilder::new()
                    .delimiter(index.delimiter)
                    .has_headers(false)
                    .flexible(true)
                    .from_reader(&index.content.as_bytes()[index.row_offsets[0]..]);
                let mut record = csv::StringRecord::new();
                let mut at = 0;
                while reader.read_record(&mut record).map_err(|e| e.to_string())? {
                    each(at, &|col| record.get(col).unwrap_or_default().to_string());
                    at += 1;
                }
            }
            Self::Sheet { rows, .. } => {
                for (at, row) in rows.iter().enumerate() {
                    each(at, &|col| row.get(col).cloned().unwrap_or_default());
                }
            }
        }
        Ok(())
    }

    /// 控えた列の、今の位置。無くなった列は None
    fn columns(&self, anchor: &RowAnchor) -> Vec<Option<usize>> {
        let Self::Csv(index) = self else {
            return anchor.cols.iter().copied().map(Some).collect();
        };
        let names = anchor.cols.iter().zip(&anchor.names);
        names
            .map(|(&col, name)| {
                if index.headers.get(col) == Some(name) {
                    return Some(col);
                }
                index.headers.iter().position(|h| h == name)
            })
            .collect()
    }

    /// どの行でも値の違う、一番左の列。行を見分けるのに使う
    fn key_column(&self, cols: &[Option<usize>]) -> Result<Option<usize>, String> {
        let mut candidates: Vec<(usize, usize, HashSet<String>)> = cols
            .iter()
            .enumerate()
            .filter_map(|(i, col)| col.map(|col| (i, col, HashSet::new())))
            .collect();
        self.each_row(|_, value| {
            candidates.retain_mut(|(_, col, seen)| {
                let value = value(*col);
                !value.is_empty() && seen.insert(value)
            });
        })?;
        Ok(candidates.first().map(|(i, ..)| *i))
    }
}

/// 値がすべて同じ行を探し、無ければ、行を見分ける列とコメントを付けた列が同じ行を探す。
/// 同じ行が複数あれば、元の位置に一番近いものにする。1 行でも見つからなければ None
fn locate(table: &Table, anchor: &RowAnchor) -> Result<Option<Located>, String> {
    let cols = table.columns(anchor);
    let Some(marked): Option<Vec<usize>> = anchor
        .marked
        .iter()
        .map(|&i| cols.get(i).copied().flatten())
        .collect()
    else {
        return Ok(None);
    };
    // 行ごとの (同じ値の数, 近さ, 位置) の候補
    let mut exact: Vec<Vec<usize>> = vec![Vec::new(); anchor.rows.len()];
    table.each_row(|at, value| {
        for ((_, cells), found) in anchor.rows.iter().zip(&mut exact) {
            let mut pairs = cols.iter().zip(cells);
            if pairs.all(|(col, cell)| col.is_none_or(|col| value(col) == *cell)) {
                found.push(at);
            }
        }
    })?;
    if exact.iter().any(Vec::is_empty) {
        if let Some(key) = table.key_column(&cols)? {
            let same: Vec<usize> = anchor.marked.iter().copied().chain([key]).collect();
            table.each_row(|at, value| {
                for ((_, cells), found) in anchor.rows.iter().zip(&mut exact) {
                    let mut pairs = same.iter().map(|&i| (cols[i], &cells[i]));
                    if found.is_empty()
                        && pairs.all(|(c, cell)| c.is_some_and(|c| value(c) == *cell))
                    {
                        found.push(at);
                    }
                }
            })?;
        }
    }
    let mut used = HashSet::new();
    let mut rows = Vec::new();
    for ((from, _), found) in anchor.rows.iter().zip(&exact) {
        let nearest = found
            .iter()
            .filter(|at| !used.contains(*at))
            .min_by_key(|at| (at.abs_diff(*from), Reverse(**at)));
        let Some(&at) = nearest else {
            return Ok(None);
        };
        used.insert(at);
        rows.push(at);
    }
    Ok(Some(Located {
        rows,
        cols: marked,
        start: match table {
            Table::Csv(_) => (0, 0),
            Table::Sheet { start, .. } => *start,
        },
    }))
}

fn locate_all(
    cache: &CsvCache,
    path: &str,
    delimiter: Option<String>,
    anchors: &[RowAnchor],
) -> Result<Vec<Option<Located>>, String> {
    let mut tables: Vec<(Option<&str>, Result<Table, String>)> = Vec::new();
    let mut located = Vec::new();
    for anchor in anchors {
        let sheet = anchor.sheet.as_deref();
        if !tables.iter().any(|(name, _)| *name == sheet) {
            tables.push((sheet, Table::read(cache, path, delimiter.clone(), sheet)));
        }
        let table = tables.iter().find(|(name, _)| *name == sheet);
        located.push(match table.map(|(_, table)| table) {
            Some(Ok(table)) => locate(table, anchor)?,
            // シートが無くなったときは、行も無くなったとみなす。ファイルごと読めなければ、分からないままにする
            Some(Err(error)) if sheet.is_none() => return Err(error.clone()),
            _ => {
                crate::xlsx_commands::read_xlsx(path.to_string())?;
                None
            }
        });
    }
    Ok(located)
}

/// anchors と同じ順に、今の位置を返す
#[tauri::command(async)]
pub fn locate_rows(
    path: String,
    delimiter: Option<String>,
    anchors: Vec<RowAnchor>,
    state: tauri::State<'_, CsvCache>,
) -> Result<Vec<Option<Located>>, String> {
    catch_panic(|| locate_all(&state, &path, delimiter, &anchors))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_commands::build_index_from_content;

    fn table(content: &str) -> Table {
        Table::Csv(Arc::new(
            build_index_from_content("t.csv", content.into(), "UTF-8".into(), b',').unwrap(),
        ))
    }

    fn anchor(marked: &[usize], rows: &[(usize, &str)]) -> RowAnchor {
        RowAnchor {
            sheet: None,
            cols: vec![0, 1, 2],
            names: ["id", "店", "金額"].map(str::to_string).to_vec(),
            marked: marked.to_vec(),
            rows: rows
                .iter()
                .map(|(at, row)| (*at, row.split(',').map(str::to_string).collect()))
                .collect(),
        }
    }

    fn rows(table: &Table, anchor: &RowAnchor) -> Option<Vec<usize>> {
        locate(table, anchor).unwrap().map(|l| l.rows)
    }

    #[test]
    fn follows_rows_when_others_are_added_or_edited() {
        let now = table("id,店,金額\n9,大阪,1\n1,東京,100\n2,東京,250\n3,名古屋,300\n");
        assert_eq!(
            rows(
                &now,
                &anchor(&[2], &[(0, "1,東京,100"), (2, "3,名古屋,300")])
            ),
            Some(vec![1, 3])
        );
        // ほかの列だけが変わった行は、id で見分ける
        assert_eq!(
            rows(&now, &anchor(&[1], &[(1, "2,東京,200")])),
            Some(vec![2])
        );
        // コメントを付けた値が変わったか、行が消えた
        assert_eq!(rows(&now, &anchor(&[2], &[(1, "2,東京,200")])), None);
        assert_eq!(rows(&now, &anchor(&[1], &[(1, "5,東京,100")])), None);
    }

    #[test]
    fn picks_the_nearest_of_equal_rows_and_follows_moved_columns() {
        let now = table("金額,店,id\n5,東京,1\n5,東京,1\n5,東京,1\n6,東京,1\n");
        let found = locate(&now, &anchor(&[2], &[(2, "1,東京,5")]))
            .unwrap()
            .unwrap();
        assert_eq!((found.rows, found.cols), (vec![2], vec![0]));
        assert_eq!(
            rows(&now, &anchor(&[2], &[(0, "1,東京,5"), (1, "1,東京,5")])),
            Some(vec![0, 1])
        );
        // 行を見分けられる列が無ければ、似た行には移らない
        assert_eq!(rows(&now, &anchor(&[1], &[(0, "1,東京,7")])), None);
        let removed = table("id,店\n1,東京\n");
        assert_eq!(rows(&removed, &anchor(&[2], &[(0, "1,東京,5")])), None);
        assert_eq!(
            rows(&removed, &anchor(&[1], &[(0, "1,東京,5")])),
            Some(vec![0])
        );
    }

    #[test]
    fn finds_rows_in_a_sheet_that_starts_below_the_corner() {
        let cell =
            |r: &str, v: &str| format!(r#"<c r="{r}" t="inlineStr"><is><t>{v}</t></is></c>"#);
        let body = format!(
            r#"<sheetData><row r="3">{}{}</row><row r="4">{}</row><row r="5">{}{}</row></sheetData>"#,
            cell("B3", "id"),
            cell("C3", "店"),
            cell("B4", "8"),
            cell("B5", "9"),
            cell("C5", "東京"),
        );
        let path = crate::xlsx_commands::tests::write_test_xlsx("locate", "<xf/>", &body);
        let anchor = |sheet: &str| RowAnchor {
            sheet: Some(sheet.into()),
            cols: vec![0, 1],
            names: vec!["id".into(), "店".into()],
            marked: vec![1],
            rows: vec![(1, vec!["9".into(), "東京".into()])],
        };
        let cache = CsvCache::default();
        let path = path.to_str().unwrap();
        let found = locate_all(&cache, path, None, &[anchor("Sheet1"), anchor("消えた")]).unwrap();
        std::fs::remove_file(path).unwrap();
        let expected = Located {
            rows: vec![2],
            cols: vec![1],
            start: (2, 1),
        };
        assert_eq!(found, [Some(expected), None]);
        assert!(locate_all(&cache, path, None, &[anchor("Sheet1")]).is_err());
    }
}
