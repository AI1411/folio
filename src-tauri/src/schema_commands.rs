//! データ全体を調べて、型やテーブルの定義を作るのに要る事実を集める。
//! 文を組み立てるのは src/lib/schemaText.ts。

use serde::de::{DeserializeSeed, Error, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserializer, Serialize};
use std::collections::HashMap;
use std::fmt;

use crate::csv_commands::{get_or_build_index, CsvCache, CsvIndex, Declared};
use crate::json_table;
use crate::sql_commands::header_row;
use crate::utils::catch_panic;
use crate::xlsx_commands::{column_letters, read_sheet_cells, SheetCells, XlsxCell};

/// ID をキーにしたデータとみなし、キーを並べるのをやめる数
const MAX_FIELDS: usize = 500;
const MAX_EXACT_INTEGER: u64 = 1 << 53;

#[derive(Debug, Default, Serialize)]
pub struct Column {
    /// ファイルに書かれた見出し。空のこともある
    name: String,
    integer: bool,
    real: bool,
    boolean: bool,
    text: bool,
    /// 値の無い行がある
    empty: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Shape {
    null: bool,
    boolean: bool,
    number: bool,
    string: bool,
    /// 配列の要素
    items: Option<Box<Shape>>,
    fields: Option<Vec<Field>>,
    /// キーが多すぎるオブジェクトの、すべての値をまとめたもの
    map: Option<Box<Shape>>,
    #[serde(skip)]
    objects: usize,
    #[serde(skip)]
    index: HashMap<String, usize>,
}

#[derive(Debug, Serialize)]
pub struct Field {
    name: String,
    /// 一部のオブジェクトにしか無い
    optional: bool,
    shape: Shape,
    #[serde(skip)]
    seen: usize,
    /// 最後に見たオブジェクト。同じキーが 2 度書かれていても 1 回と数える
    #[serde(skip)]
    last: usize,
}

#[derive(Debug, Default, Serialize)]
pub struct Schema {
    /// JSON の値の形。JSON Lines では 1 行分
    shape: Option<Shape>,
    /// 表の列。表にできない JSON では None
    columns: Option<Vec<Column>>,
    /// 表にできない理由
    no_table: Option<String>,
    rows: usize,
    notes: Vec<String>,
}

// ─── JSON ─────────────────────────────────────────────────────────────────────

impl Shape {
    fn merge(&mut self, other: Shape) {
        self.null |= other.null;
        self.boolean |= other.boolean;
        self.number |= other.number;
        self.string |= other.string;
        if let Some(items) = other.items {
            self.items.get_or_insert_default().merge(*items);
        }
        if let Some(map) = other.map {
            self.become_map();
            self.map.get_or_insert_default().merge(*map);
        }
        if let Some(fields) = other.fields {
            if self.map.is_some() {
                let map = self.map.get_or_insert_default();
                fields.into_iter().for_each(|f| map.merge(f.shape));
                return;
            }
            self.fields.get_or_insert_default();
            let base = self.objects;
            self.objects += other.objects;
            for field in fields {
                let seen = field.seen;
                let own = self.field(field.name);
                own.seen += seen;
                own.last = base;
                own.shape.merge(field.shape);
            }
            self.limit_fields();
        }
    }

    fn field(&mut self, name: String) -> &mut Field {
        let fields = self.fields.get_or_insert_default();
        let at = *self.index.entry(name).or_insert_with_key(|name| {
            fields.push(Field {
                name: name.clone(),
                optional: false,
                shape: Shape::default(),
                seen: 0,
                last: 0,
            });
            fields.len() - 1
        });
        &mut fields[at]
    }

    fn limit_fields(&mut self) {
        if self.index.len() > MAX_FIELDS {
            self.become_map();
        }
    }

    fn become_map(&mut self) {
        self.index = HashMap::new();
        let fields = self.fields.take().unwrap_or_default();
        let map = self.map.get_or_insert_default();
        fields.into_iter().for_each(|f| map.merge(f.shape));
    }

    fn finish(&mut self) {
        let objects = self.objects;
        for field in self.fields.iter_mut().flatten() {
            field.optional = field.seen < objects;
            field.shape.finish();
        }
        self.items.iter_mut().for_each(|s| s.finish());
        self.map.iter_mut().for_each(|s| s.finish());
    }
}

/// 値を読みながら、形に足していく。値そのものは残さない
struct Collect<'a> {
    shape: &'a mut Shape,
    /// 倍精度で表せない整数があったか
    big: &'a mut bool,
}

impl<'de> DeserializeSeed<'de> for Collect<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Collect<'_> {
    type Value = ();

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a JSON value")
    }
    fn visit_unit<E: Error>(self) -> Result<(), E> {
        self.shape.null = true;
        Ok(())
    }
    fn visit_bool<E: Error>(self, _: bool) -> Result<(), E> {
        self.shape.boolean = true;
        Ok(())
    }
    fn visit_u64<E: Error>(self, n: u64) -> Result<(), E> {
        self.shape.number = true;
        *self.big |= n > MAX_EXACT_INTEGER;
        Ok(())
    }
    fn visit_i64<E: Error>(self, n: i64) -> Result<(), E> {
        self.visit_u64(n.unsigned_abs())
    }
    fn visit_f64<E: Error>(self, n: f64) -> Result<(), E> {
        self.shape.number = true;
        *self.big |= n.fract() == 0.0 && n.abs() > MAX_EXACT_INTEGER as f64;
        Ok(())
    }
    fn visit_str<E: Error>(self, _: &str) -> Result<(), E> {
        self.shape.string = true;
        Ok(())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let items = self.shape.items.get_or_insert_default();
        while seq
            .next_element_seed(Collect {
                shape: items,
                big: self.big,
            })?
            .is_some()
        {}
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let Collect { shape, big } = self;
        if shape.map.is_none() {
            shape.fields.get_or_insert_default();
            shape.objects += 1;
        }
        let object = shape.objects;
        while let Some(key) = map.next_key::<String>()? {
            if let Some(values) = &mut shape.map {
                map.next_value_seed(Collect { shape: values, big })?;
                continue;
            }
            let field = shape.field(key);
            if field.last != object {
                field.last = object;
                field.seen += 1;
            }
            map.next_value_seed(Collect {
                shape: &mut field.shape,
                big,
            })?;
            shape.limit_fields();
        }
        Ok(())
    }
}

fn json_shape(text: &str, lines: bool, notes: &mut Vec<String>) -> Result<Shape, String> {
    let mut shape = Shape::default();
    let mut big = false;
    let mut add = |text: &str| -> serde_json::Result<()> {
        let mut deserializer = serde_json::Deserializer::from_str(text);
        Collect {
            shape: &mut shape,
            big: &mut big,
        }
        .deserialize(&mut deserializer)?;
        deserializer.end()
    };
    if lines {
        let (mut read, mut broken) = (0, 0);
        for line in text.lines().filter(|line| !line.trim().is_empty()) {
            // 途中で壊れている行を半分だけ足さないよう、先に確かめる
            let valid = serde_json::from_str::<IgnoredAny>(line).is_ok() && add(line).is_ok();
            *(if valid { &mut read } else { &mut broken }) += 1;
        }
        if read == 0 {
            return Err("JSON として読める行がありません".into());
        }
        if broken > 0 {
            notes.push(format!("JSON として読めない {broken} 行は除いています"));
        }
    } else {
        if text.trim().is_empty() {
            return Err("データがありません".into());
        }
        add(text).map_err(|e| json_table::syntax_error(&e))?;
    }
    if big {
        notes.push(
            "桁の多い整数があります。JavaScript の数値では、下の桁が変わることがあります".into(),
        );
    }
    shape.finish();
    Ok(shape)
}

// ─── 表 ───────────────────────────────────────────────────────────────────────

/// 数値にしても値が変わらない表記なら、整数か小数かを返す。src/lib/rowFormats.ts の isSafeNumber と同じ規則
fn number_kind(text: &str) -> Option<bool> {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (int, fraction) = match unsigned.split_once('.') {
        Some((int, fraction)) => (int, Some(fraction)),
        None => (unsigned, None),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(int) || (int.len() > 1 && int.starts_with('0')) || !fraction.is_none_or(digits) {
        return None;
    }
    let significant = int
        .bytes()
        .chain(fraction.unwrap_or("").bytes())
        .skip_while(|b| *b == b'0')
        .count();
    (significant <= 15).then_some(fraction.is_none())
}

fn csv_columns(index: &CsvIndex) -> Result<(Vec<Column>, usize), String> {
    let mut columns: Vec<Column> = index
        .headers
        .iter()
        .map(|name| Column {
            name: name.clone(),
            ..Column::default()
        })
        .collect();
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(index.delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(&index.content.as_bytes()[index.row_offsets[0]..]);
    let mut record = csv::StringRecord::new();
    let mut rows = 0;
    while reader.read_record(&mut record).map_err(|e| e.to_string())? {
        rows += 1;
        for (i, column) in columns.iter_mut().enumerate() {
            match record.get(i) {
                None | Some("") => column.empty = true,
                Some(_) if column.text => {}
                Some(cell) => match (index.declared(i), number_kind(cell)) {
                    (Some(Declared::Boolean), _) => column.boolean = true,
                    (Some(Declared::Real), _) => column.real = true,
                    (Some(Declared::Text), _) | (_, None) => column.text = true,
                    (_, Some(true)) => column.integer = true,
                    (_, Some(false)) => column.real = true,
                },
            }
        }
    }
    for column in columns.iter_mut().filter(|c| c.text) {
        // 1 つでも数値でない値があれば、列全体が文字
        (column.integer, column.real) = (false, false);
    }
    Ok((columns, rows))
}

fn add_cell(column: &mut Column, cell: &XlsxCell) {
    let shown = cell.value.strip_prefix('-').unwrap_or(&cell.value);
    // 0600001 のように見せている番号は、数値にするとゼロが消える
    let padded = shown.len() > 1 && shown.starts_with('0') && shown.as_bytes()[1].is_ascii_digit();
    match cell.cell_type.as_str() {
        "number" | "integer" => match cell.raw.parse::<f64>() {
            Ok(n) if padded || n.abs() >= 1e15 => column.text = true,
            Ok(n) if n.fract() == 0.0 => column.integer = true,
            _ => column.real = true,
        },
        "boolean" => column.boolean = true,
        _ => column.text = true,
    }
}

/// 見出しの決め方は SQL パネルと同じ
fn sheet_columns(sheet: SheetCells) -> Result<(Vec<Column>, usize), String> {
    let SheetCells {
        cells,
        cols,
        frozen_rows,
        ..
    } = sheet;
    if cols == 0 {
        return Err("シートにデータがありません".into());
    }
    let header_row = header_row(&cells, frozen_rows);
    let first_row = header_row.map_or(0, |row| row + 1);
    let mut columns: Vec<Column> = (0..cols).map(|_| Column::default()).collect();
    let mut filled = vec![0; cols];
    let (mut rows, mut last_row) = (0, None);
    for (row, col, cell) in &cells {
        let blank = cell.value.is_empty() || matches!(cell.cell_type.as_str(), "empty" | "error");
        if Some(*row) == header_row {
            if !cell.value.trim().is_empty() {
                columns[*col].name = cell.value.clone();
            }
        } else if *row >= first_row && !blank {
            if last_row.replace(*row) != Some(*row) {
                rows += 1;
            }
            filled[*col] += 1;
            add_cell(&mut columns[*col], cell);
        }
    }
    let columns = columns
        .into_iter()
        .enumerate()
        // 書式だけが付いた空の列は省く
        .filter(|(i, column)| filled[*i] > 0 || !column.name.is_empty())
        .map(|(i, mut column)| {
            column.empty = filled[i] < rows;
            if column.name.is_empty() {
                column.name = column_letters(i);
            }
            column
        })
        .collect();
    Ok((columns, rows))
}

fn schema_of(
    path: &str,
    delimiter: Option<String>,
    sheet: Option<String>,
    cache: &CsvCache,
) -> Result<Schema, String> {
    let mut schema = Schema::default();
    let table = if let Some(sheet) = sheet {
        let cells = read_sheet_cells(path, &sheet, || true)?;
        sheet_columns(cells.ok_or("シートを読めませんでした")?)
    } else {
        let json = json_table::is_json(path);
        if json {
            let (text, _) = json_table::read(path)?;
            let shape = json_shape(&text, json_table::is_lines(path), &mut schema.notes)?;
            schema.shape = Some(shape);
        }
        match get_or_build_index(cache, path, delimiter) {
            Ok(index) => csv_columns(&index),
            Err(reason) if json => {
                schema.no_table = Some(reason);
                return Ok(schema);
            }
            Err(reason) => Err(reason),
        }
    };
    let (columns, rows) = table?;
    schema.columns = Some(columns);
    schema.rows = rows;
    Ok(schema)
}

/// 開いているファイルの全体から、型とテーブルの定義の材料を作る
#[tauri::command(async)]
pub fn read_schema(
    path: String,
    delimiter: Option<String>,
    sheet: Option<String>,
    cache: tauri::State<'_, CsvCache>,
) -> Result<Schema, String> {
    catch_panic(|| schema_of(&path, delimiter, sheet, &cache))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_commands::build_index_from_content;

    fn shape(text: &str, lines: bool) -> (serde_json::Value, Vec<String>) {
        let mut notes = Vec::new();
        let shape = json_shape(text, lines, &mut notes).unwrap();
        (serde_json::to_value(shape).unwrap(), notes)
    }

    #[test]
    fn number_kind_keeps_codes_as_text() {
        for (text, kind) in [
            ("0", Some(true)),
            ("-12", Some(true)),
            ("1.50", Some(false)),
            ("0.5", Some(false)),
            ("0600001", None),
            ("123456789012345", Some(true)),
            ("1234567890123456", None),
            ("1,234", None),
            ("1e5", None),
            ("+1", None),
            ("1.", None),
            (".5", None),
            ("-", None),
            ("", None),
        ] {
            assert_eq!(number_kind(text), kind, "{text}");
        }
    }

    #[test]
    fn collects_optional_keys_and_nulls_from_all_objects() {
        let (shape, notes) = shape(
            r#"[{"id":1,"a":null,"id":2},{"id":2,"a":"x","tags":[1,"b"],"n":{"k":true}},{"id":3,"a":"","n":{}}]"#,
            false,
        );
        assert!(notes.is_empty());
        let fields = shape["items"]["fields"].as_array().unwrap();
        let optional: Vec<_> = fields
            .iter()
            .map(|f| {
                (
                    f["name"].as_str().unwrap(),
                    f["optional"].as_bool().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            optional,
            [("id", false), ("a", false), ("tags", true), ("n", true)]
        );
        assert_eq!(fields[1]["shape"]["null"], true);
        assert_eq!(fields[1]["shape"]["string"], true);
        assert_eq!(fields[2]["shape"]["items"]["number"], true);
        assert_eq!(fields[3]["shape"]["fields"][0]["optional"], true);
    }

    #[test]
    fn json_lines_skip_broken_lines_completely() {
        let (shape, notes) = shape("{\"a\":1}\n\n{\"b\":1,\n{\"a\":2}", true);
        assert_eq!(shape["fields"].as_array().unwrap().len(), 1);
        assert_eq!(shape["fields"][0]["optional"], false);
        assert!(notes[0].contains("1 行"));
        assert!(json_shape("x", true, &mut Vec::new()).is_err());
        assert!(json_shape("[1", false, &mut Vec::new()).is_err());
    }

    #[test]
    fn many_keys_become_a_map() {
        let object = |from: usize| {
            let keys: Vec<String> = (from..from + 400)
                .map(|i| format!("\"k{i}\":{{\"v\":{i}}}"))
                .collect();
            format!("{{{}}}", keys.join(","))
        };
        let (shape, _) = shape(&format!("[{},{}]", object(0), object(400)), false);
        assert!(shape["items"]["fields"].is_null());
        let value = &shape["items"]["map"]["fields"][0];
        assert_eq!(value["name"], "v");
        assert_eq!(value["optional"], false);
    }

    #[test]
    fn warns_about_integers_javascript_cannot_hold() {
        assert_eq!(shape("[12345678901234567890]", false).1.len(), 1);
        assert_eq!(shape("[9007199254740993]", false).1.len(), 1);
        assert_eq!(shape("[1.5, 9007199254740992]", false).1.len(), 0);
    }

    #[test]
    fn csv_columns_look_at_every_row() {
        let mut text = String::from("id,zip,price,memo,late\n");
        for i in 0..5000 {
            text.push_str(&format!(
                "{i},0600001,{},,1\n",
                if i == 9 { "1.5" } else { "2" }
            ));
        }
        text.push_str("5000,0600001,3,\n5001,1,3,,x\n");
        let index = build_index_from_content("a.csv", text, "UTF-8".into(), b',').unwrap();
        let (columns, rows) = csv_columns(&index).unwrap();
        assert_eq!(rows, 5002);
        let flags: Vec<_> = columns
            .iter()
            .map(|c| (c.integer, c.real, c.text, c.empty))
            .collect();
        assert_eq!(
            flags,
            [
                (true, false, false, false),
                (false, false, true, false),
                (true, true, false, false),
                (false, false, false, true),
                (false, false, true, true),
            ]
        );
    }

    #[test]
    fn sheet_columns_use_the_header_and_skip_unused_columns() {
        let cell = |kind: &str, value: &str, raw: &str| XlsxCell {
            value: value.into(),
            raw: raw.into(),
            cell_type: kind.into(),
            format_code: None,
        };
        let sheet = SheetCells {
            cells: vec![
                (0, 0, cell("string", "番号", "番号")),
                (0, 1, cell("string", "ok", "ok")),
                (1, 0, cell("integer", "0600001", "600001")),
                (1, 1, cell("boolean", "TRUE", "true")),
                (1, 3, cell("number", "1.5", "1.5")),
                (3, 0, cell("integer", "5", "5")),
                (3, 1, cell("error", "#N/A", "#N/A")),
                (3, 3, cell("integer", "2", "2")),
            ],
            rows: 4,
            cols: 4,
            frozen_rows: 0,
            start: (0, 0),
        };
        let (columns, rows) = sheet_columns(sheet).unwrap();
        assert_eq!(rows, 2);
        let names: Vec<_> = columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["番号", "ok", "D"]);
        assert!(columns[0].text && !columns[0].empty);
        assert!(columns[1].boolean && columns[1].empty);
        assert!(columns[2].real && columns[2].integer && !columns[2].text);
    }

    /// 画面側のテストが作った文 (schema.test.tsx が中身を確かめる) を、SQLite で実行する
    #[test]
    fn generated_statements_run_in_sqlite() {
        let sql = include_str!("../../src/__tests__/fixtures/createTable.sql");
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(sql).unwrap();
        let tables: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0))
            .unwrap();
        assert_eq!(tables, 2);
        let zip: String = conn
            .query_row(
                r#"SELECT "郵便 番号" FROM "2024-売上 ""確定""""#,
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(zip, "0600001");
    }
}
