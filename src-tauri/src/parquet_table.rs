//! Parquet を CSV に直して、表として扱う。
//!
//! JSON の表 (json_table.rs) と同じく、表示、並べ替え、絞り込み、検索、SQL は CSV の処理を使う。
//! 文字にすると分からなくなる列の型は、CsvIndex の declared に入れて SQL に渡す。

use arrow_array::cast::AsArray;
use arrow_array::types::*;
use arrow_array::{Array, ArrayRef, RecordBatch};
use arrow_schema::{DataType, Field, TimeUnit};
use parquet::arrow::arrow_reader::{ArrowReaderOptions, ParquetRecordBatchReaderBuilder};
use parquet::basic::{LogicalType, Type as PhysicalType};
use parquet::errors::ParquetError;
use parquet::file::metadata::ParquetMetaData;
use serde::Serialize;
use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::fs::File;
use std::path::Path;

use crate::csv_commands::Declared;
use crate::utils::{assert_regular_file, catch_panic, require_extension};

pub(crate) const PARQUET_EXTENSIONS: &[&str] = &["parquet"];
pub(crate) const PARQUET_MAGIC: &[u8] = b"PAR1";
/// 末尾の情報 (フッター) まで暗号化されたファイルの先頭
pub(crate) const ENCRYPTED_MAGIC: &[u8] = b"PARE";

/// SQLite の列の上限と同じ
const MAX_COLUMNS: usize = 2_000;
const MAX_CELLS: usize = 50_000_000;
/// 文字に直した後の大きさ。Parquet は圧縮が効くので、ファイルの大きさでは決められない
const MAX_TEXT: usize = 1024 * 1024 * 1024;
/// これより深い構造体は広げず、JSON の形で 1 つのセルに入れる
const MAX_DEPTH: usize = 8;
const BATCH_ROWS: usize = 4096;

pub(crate) fn is_parquet(path: &str) -> bool {
    require_extension(Path::new(path), PARQUET_EXTENSIONS).is_ok()
}

pub(crate) struct ParquetTable {
    pub csv: String,
    pub declared: Vec<Option<Declared>>,
}

type Reader = ParquetRecordBatchReaderBuilder<File>;

fn open(path: &str) -> Result<Reader, String> {
    require_extension(Path::new(path), PARQUET_EXTENSIONS)?;
    let size = assert_regular_file(Path::new(path))?;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut head = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(&mut file, 4), &mut head)
        .map_err(|e| e.to_string())?;
    if head == ENCRYPTED_MAGIC {
        return Err("暗号化された Parquet は開けません".into());
    }
    if head != PARQUET_MAGIC || size < 12 {
        return Err("Parquet のファイルではないか、壊れています".into());
    }
    // pandas などが書き込む元の型は使わず、Parquet の型だけで決める。書き出した道具で見え方が変わらない
    let options = ArrowReaderOptions::new().with_skip_arrow_metadata(true);
    Reader::try_new_with_options(file, options).map_err(explain)
}

fn explain(e: ParquetError) -> String {
    let text = e.to_string();
    if text.contains("BROTLI") || text.contains("LZO") || text.contains("isabled feature") {
        return format!(
            "この圧縮方式には対応していません。Snappy、Gzip、Zstandard、LZ4 を開けます ({text})"
        );
    }
    match e {
        ParquetError::NYI(_) => format!("対応していない形式の Parquet です ({text})"),
        _ => format!("Parquet を読めません。壊れているか、対応していない形式です ({text})"),
    }
}

// ─── 列 ───────────────────────────────────────────────────────────────────────

/// 表に出す 1 列。構造体は `user.name` のような列に広げる
struct Leaf {
    name: String,
    /// 最上位から順の、列の番号
    path: Vec<usize>,
    data_type: DataType,
}

fn add_leaves(field: &Field, prefix: &str, path: Vec<usize>, leaves: &mut Vec<Leaf>) {
    let name = format!("{prefix}{}", field.name());
    match field.data_type() {
        DataType::Struct(children) if !children.is_empty() && path.len() < MAX_DEPTH => {
            for (i, child) in children.iter().enumerate() {
                let path = path.iter().copied().chain([i]).collect();
                add_leaves(child, &format!("{name}."), path, leaves);
            }
        }
        data_type => leaves.push(Leaf {
            name,
            path,
            data_type: data_type.clone(),
        }),
    }
}

fn leaves_of(reader: &Reader) -> Vec<Leaf> {
    let mut leaves = Vec::new();
    for (i, field) in reader.schema().fields().iter().enumerate() {
        add_leaves(field, "", vec![i], &mut leaves);
    }
    leaves
}

fn declared(data_type: &DataType) -> Option<Declared> {
    match data_type {
        DataType::Boolean => Some(Declared::Boolean),
        DataType::Float16 | DataType::Float32 | DataType::Float64 => Some(Declared::Real),
        // 64 ビットの符号なし整数と小数点の決まった数は、SQLite で桁が落ちることがある。
        // 落ちる値があれば列ごと文字にする、CSV と同じ決め方に任せる
        DataType::UInt64 | DataType::Decimal128(..) | DataType::Decimal256(..) => None,
        t if t.is_integer() => Some(Declared::Integer),
        _ => Some(Declared::Text),
    }
}

// ─── 値を文字にする ───────────────────────────────────────────────────────────

fn write_float(out: &mut String, n: f64, shortest: String) {
    if n != 0.0 && n.is_finite() && !(1e-6..1e21).contains(&n.abs()) {
        let _ = write!(out, "{n:e}");
    } else {
        out.push_str(&shortest);
    }
}

fn write_time(out: &mut String, nanos: i64) {
    let seconds = nanos.div_euclid(1_000_000_000);
    let (h, m, s) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    let _ = write!(out, "{h:02}:{m:02}:{s:02}");
    write_fraction(out, nanos.rem_euclid(1_000_000_000) as u32);
}

/// 0 でなければ、ミリ、マイクロ、ナノ秒のうち書ける最も短い桁で書く
fn write_fraction(out: &mut String, nanos: u32) {
    let _ = match nanos {
        0 => Ok(()),
        n if n % 1_000_000 == 0 => write!(out, ".{:03}", n / 1_000_000),
        n if n % 1_000 == 0 => write!(out, ".{:06}", n / 1_000),
        n => write!(out, ".{n:09}"),
    };
}

/// 単位ごとの 1 秒あたりの数
fn per_second(unit: &TimeUnit) -> i64 {
    match unit {
        TimeUnit::Second => 1,
        TimeUnit::Millisecond => 1_000,
        TimeUnit::Microsecond => 1_000_000,
        TimeUnit::Nanosecond => 1_000_000_000,
    }
}

fn write_timestamp(out: &mut String, value: i64, unit: &TimeUnit, utc: bool) {
    let scale = per_second(unit);
    let nanos = value.rem_euclid(scale) * (1_000_000_000 / scale);
    match chrono::DateTime::from_timestamp(value.div_euclid(scale), nanos as u32) {
        Some(time) => {
            let _ = write!(out, "{}", time.format("%Y-%m-%d %H:%M:%S"));
            write_fraction(out, nanos as u32);
            // 時差の決まっている時刻は、UTC であることを示す
            if utc {
                out.push('Z');
            }
        }
        None => {
            let _ = write!(out, "{value}");
        }
    }
}

fn write_date(out: &mut String, days: i64) {
    match chrono::DateTime::from_timestamp(days.saturating_mul(86_400), 0) {
        Some(time) => {
            let _ = write!(out, "{}", time.format("%Y-%m-%d"));
        }
        None => {
            let _ = write!(out, "{days}");
        }
    }
}

/// 文字として読めるものは文字に、それ以外は 16 進にする
fn write_bytes(out: &mut String, bytes: &[u8]) {
    match std::str::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => out.push_str(text),
        _ => {
            out.push_str("0x");
            for b in bytes {
                let _ = write!(out, "{b:02x}");
            }
        }
    }
}

fn is_json_number(data_type: &DataType) -> bool {
    data_type.is_numeric() || matches!(data_type, DataType::Boolean)
}

/// 配列や構造体の中の値を JSON で書く
fn write_json(out: &mut String, array: &dyn Array, row: usize) {
    let quote = |out: &mut String, text: &str| {
        out.push_str(&serde_json::to_string(text).unwrap_or_default());
    };
    if array.is_null(row) {
        return out.push_str("null");
    }
    let list = |out: &mut String, items: &ArrayRef| {
        out.push('[');
        for i in 0..items.len() {
            if i > 0 {
                out.push(',');
            }
            write_json(out, items, i);
        }
        out.push(']');
    };
    match array.data_type() {
        DataType::List(_) => list(out, &array.as_list::<i32>().value(row)),
        DataType::LargeList(_) => list(out, &array.as_list::<i64>().value(row)),
        DataType::FixedSizeList(..) => list(out, &array.as_fixed_size_list().value(row)),
        DataType::Struct(fields) => {
            let array = array.as_struct();
            out.push('{');
            for (i, field) in fields.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                quote(out, field.name());
                out.push(':');
                write_json(out, array.column(i), row);
            }
            out.push('}');
        }
        DataType::Map(..) => {
            let entries = array.as_map().value(row);
            out.push('{');
            for i in 0..entries.len() {
                if i > 0 {
                    out.push(',');
                }
                let mut key = String::new();
                write_value(&mut key, entries.column(0), i);
                quote(out, &key);
                out.push(':');
                write_json(out, entries.column(1), i);
            }
            out.push('}');
        }
        data_type => {
            let mut text = String::new();
            write_value(&mut text, array, row);
            // JSON に NaN と無限大は無い
            if is_json_number(data_type) && !matches!(text.as_str(), "NaN" | "inf" | "-inf") {
                out.push_str(&text);
            } else {
                quote(out, &text);
            }
        }
    }
}

/// 値を、丸めずに文字にする。値が無ければ何も書かない
fn write_value(out: &mut String, array: &dyn Array, row: usize) {
    if array.is_null(row) {
        return;
    }
    macro_rules! int {
        ($t:ty) => {{
            let _ = write!(out, "{}", array.as_primitive::<$t>().value(row));
        }};
    }
    macro_rules! at {
        ($t:ty) => {
            array.as_primitive::<$t>().value(row) as i64
        };
    }
    match array.data_type() {
        DataType::Null => {}
        DataType::Boolean => {
            let _ = write!(out, "{}", array.as_boolean().value(row));
        }
        DataType::Int8 => int!(Int8Type),
        DataType::Int16 => int!(Int16Type),
        DataType::Int32 => int!(Int32Type),
        DataType::Int64 => int!(Int64Type),
        DataType::UInt8 => int!(UInt8Type),
        DataType::UInt16 => int!(UInt16Type),
        DataType::UInt32 => int!(UInt32Type),
        DataType::UInt64 => int!(UInt64Type),
        DataType::Float16 => {
            let n = array.as_primitive::<Float16Type>().value(row);
            write_float(out, n.to_f64(), n.to_string());
        }
        DataType::Float32 => {
            let n = array.as_primitive::<Float32Type>().value(row);
            // f64 に広げると 0.1 が 0.10000000149011612 になるので、f32 のまま書く
            if n != 0.0 && n.is_finite() && !(1e-6..1e21).contains(&n.abs()) {
                let _ = write!(out, "{n:e}");
            } else {
                let _ = write!(out, "{n}");
            }
        }
        DataType::Float64 => {
            let n = array.as_primitive::<Float64Type>().value(row);
            write_float(out, n, n.to_string());
        }
        DataType::Decimal32(..) => {
            out.push_str(&array.as_primitive::<Decimal32Type>().value_as_string(row));
        }
        DataType::Decimal64(..) => {
            out.push_str(&array.as_primitive::<Decimal64Type>().value_as_string(row));
        }
        DataType::Decimal128(..) => {
            out.push_str(&array.as_primitive::<Decimal128Type>().value_as_string(row));
        }
        DataType::Decimal256(..) => {
            out.push_str(&array.as_primitive::<Decimal256Type>().value_as_string(row));
        }
        DataType::Date32 => write_date(out, at!(Date32Type)),
        DataType::Date64 => write_date(out, at!(Date64Type).div_euclid(86_400_000)),
        DataType::Time32(TimeUnit::Second) => {
            write_time(out, at!(Time32SecondType) * 1_000_000_000)
        }
        DataType::Time32(_) => write_time(out, at!(Time32MillisecondType) * 1_000_000),
        DataType::Time64(TimeUnit::Microsecond) => {
            write_time(out, at!(Time64MicrosecondType) * 1_000);
        }
        DataType::Time64(_) => write_time(out, at!(Time64NanosecondType)),
        DataType::Timestamp(unit, zone) => {
            let value = match unit {
                TimeUnit::Second => at!(TimestampSecondType),
                TimeUnit::Millisecond => at!(TimestampMillisecondType),
                TimeUnit::Microsecond => at!(TimestampMicrosecondType),
                TimeUnit::Nanosecond => at!(TimestampNanosecondType),
            };
            write_timestamp(out, value, unit, zone.is_some());
        }
        DataType::Utf8 => out.push_str(array.as_string::<i32>().value(row)),
        DataType::LargeUtf8 => out.push_str(array.as_string::<i64>().value(row)),
        DataType::Binary => write_bytes(out, array.as_binary::<i32>().value(row)),
        DataType::LargeBinary => write_bytes(out, array.as_binary::<i64>().value(row)),
        DataType::FixedSizeBinary(_) => {
            // UUID やハッシュなので、偶然文字として読めても 16 進にする
            for b in array.as_fixed_size_binary().value(row) {
                let _ = write!(out, "{b:02x}");
            }
        }
        DataType::List(_)
        | DataType::LargeList(_)
        | DataType::FixedSizeList(..)
        | DataType::Struct(_)
        | DataType::Map(..) => write_json(out, array, row),
        other => {
            let _ = write!(out, "({other} には対応していません)");
        }
    }
}

// ─── CSV に直す ───────────────────────────────────────────────────────────────

/// 行ごとに、親の構造体が無い場合も調べて書く
fn write_leaf(out: &mut String, batch: &RecordBatch, path: &[usize], row: usize) {
    let mut array: &ArrayRef = batch.column(path[0]);
    for &i in &path[1..] {
        if array.is_null(row) {
            return;
        }
        array = array.as_struct().column(i);
    }
    write_value(out, array, row);
}

fn to_csv(path: &str) -> Result<ParquetTable, String> {
    let reader = open(path)?;
    let leaves = leaves_of(&reader);
    let rows = usize::try_from(reader.metadata().file_metadata().num_rows()).unwrap_or(0);
    if leaves.is_empty() {
        return Err("列がありません".into());
    }
    if leaves.len() > MAX_COLUMNS {
        return Err(format!(
            "列が {} 個あります。開けるのは 2,000 列までです",
            leaves.len()
        ));
    }
    if rows.saturating_mul(leaves.len()) > MAX_CELLS {
        return Err(format!(
            "{rows} 行 × {} 列あります。開けるのは、行と列を掛けて 5,000 万までです",
            leaves.len()
        ));
    }
    let mut writer = csv::Writer::from_writer(Vec::new());
    let failed = |e: csv::Error| e.to_string();
    writer
        .write_record(leaves.iter().map(|l| l.name.as_str()))
        .map_err(failed)?;
    let mut written = 0;
    let mut cell = String::new();
    let batches = reader
        .with_batch_size(BATCH_ROWS)
        .build()
        .map_err(explain)?;
    for batch in batches {
        let batch = batch.map_err(|e| explain(ParquetError::ArrowError(e.to_string())))?;
        for row in 0..batch.num_rows() {
            for leaf in &leaves {
                cell.clear();
                write_leaf(&mut cell, &batch, &leaf.path, row);
                written += cell.len() + 1;
                writer.write_field(&cell).map_err(failed)?;
            }
            writer.write_record(None::<&[u8]>).map_err(failed)?;
        }
        if written > MAX_TEXT {
            return Err("文字に直すと 1 GB を超えるため、開けません".into());
        }
    }
    let bytes = writer.into_inner().map_err(|e| e.to_string())?;
    Ok(ParquetTable {
        csv: String::from_utf8(bytes).map_err(|e| e.to_string())?,
        declared: leaves.iter().map(|l| declared(&l.data_type)).collect(),
    })
}

pub(crate) fn read_table(path: &str) -> Result<ParquetTable, String> {
    // 壊れたファイルで、読み込みの処理が落ちることがある
    catch_panic(|| to_csv(path))
}

// ─── ファイルの情報 ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ParquetColumn {
    /// 構造体と配列の中は `a.list.element` のようにつなぐ
    name: String,
    #[serde(rename = "type")]
    kind: String,
    nullable: bool,
    compression: String,
    compressed: i64,
    uncompressed: i64,
}

#[derive(Debug, Serialize)]
pub struct ParquetInfo {
    rows: i64,
    row_groups: usize,
    created_by: Option<String>,
    columns: Vec<ParquetColumn>,
}

fn type_label(physical: PhysicalType, logical: Option<&LogicalType>, converted: &str) -> String {
    let physical = physical.to_string();
    let unit = |unit: &parquet::basic::TimeUnit| match unit {
        parquet::basic::TimeUnit::MILLIS => "ミリ秒",
        parquet::basic::TimeUnit::MICROS => "マイクロ秒",
        parquet::basic::TimeUnit::NANOS => "ナノ秒",
    };
    match logical {
        Some(LogicalType::Decimal(d)) => {
            format!("DECIMAL({}, {}) / {physical}", d.precision, d.scale)
        }
        Some(LogicalType::Timestamp(t)) => format!(
            "TIMESTAMP（{}、{}） / {physical}",
            unit(&t.unit),
            if t.is_adjusted_to_u_t_c {
                "UTC"
            } else {
                "時差なし"
            }
        ),
        Some(LogicalType::Time(t)) => format!("TIME（{}） / {physical}", unit(&t.unit)),
        Some(LogicalType::Integer(i)) => format!(
            "{}INT{} / {physical}",
            if i.is_signed { "" } else { "U" },
            i.bit_width
        ),
        Some(LogicalType::String) => "STRING".into(),
        Some(LogicalType::Date) => "DATE".into(),
        Some(LogicalType::Uuid) => "UUID".into(),
        Some(LogicalType::Enum) => "ENUM".into(),
        Some(LogicalType::Json) => "JSON".into(),
        _ if converted != "NONE" => format!("{converted} / {physical}"),
        _ => physical,
    }
}

fn info_of(meta: &ParquetMetaData) -> ParquetInfo {
    let schema = meta.file_metadata().schema_descr();
    let columns = schema
        .columns()
        .iter()
        .enumerate()
        .map(|(i, column)| {
            let chunks = || meta.row_groups().iter().map(move |group| group.column(i));
            let codecs: BTreeSet<String> = chunks()
                .map(|c| c.compression().to_string())
                // ZSTD(ZstdLevel(1)) のような、書いた側の設定は省く
                .map(|c| c.split('(').next().unwrap_or_default().to_string())
                .collect();
            ParquetColumn {
                name: column.path().string(),
                kind: type_label(
                    column.physical_type(),
                    column.logical_type_ref(),
                    &column.converted_type().to_string(),
                ),
                nullable: column.max_def_level() > 0,
                compression: codecs.into_iter().collect::<Vec<_>>().join("、"),
                compressed: chunks().map(|c| c.compressed_size()).sum(),
                uncompressed: chunks().map(|c| c.uncompressed_size()).sum(),
            }
        })
        .collect();
    ParquetInfo {
        rows: meta.file_metadata().num_rows(),
        row_groups: meta.num_row_groups(),
        created_by: meta.file_metadata().created_by().map(str::to_string),
        columns,
    }
}

/// 列の型や圧縮方式。中身は読まないので、表にできない大きさでも調べられる
#[tauri::command(async)]
pub fn parquet_info(path: String) -> Result<ParquetInfo, String> {
    catch_panic(|| Ok(info_of(open(&path)?.metadata())))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::csv_commands::{build_csv_index, read_rows_from_index};
    use arrow_array::builder::*;
    use arrow_array::*;
    use parquet::arrow::ArrowWriter;
    use parquet::basic::{Compression, GzipLevel, ZstdLevel};
    use parquet::file::properties::WriterProperties;
    use std::sync::Arc;

    pub(crate) struct Temp(std::path::PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    impl Temp {
        fn new(name: &str) -> Self {
            Self(std::env::temp_dir().join(format!("folio_{}_{name}.parquet", std::process::id())))
        }
        pub(crate) fn path(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
        pub(crate) fn write(
            name: &str,
            columns: Vec<(&str, ArrayRef)>,
            compression: Compression,
        ) -> Self {
            let temp = Self::new(name);
            let batch = RecordBatch::try_from_iter_with_nullable(
                columns.into_iter().map(|(name, array)| (name, array, true)),
            )
            .unwrap();
            let props = WriterProperties::builder()
                .set_compression(compression)
                .build();
            let file = File::create(&temp.0).unwrap();
            let mut writer = ArrowWriter::try_new(file, batch.schema(), Some(props)).unwrap();
            writer.write(&batch).unwrap();
            writer.close().unwrap();
            temp
        }
    }

    fn rows(temp: &Temp) -> (Vec<String>, Vec<Vec<String>>) {
        let index = build_csv_index(&temp.path(), None).unwrap();
        let rows = read_rows_from_index(&index, 0, 100).unwrap();
        (index.headers, rows)
    }

    #[test]
    fn values_are_written_without_rounding() {
        let temp = Temp::write(
            "exact",
            vec![
                (
                    "big",
                    Arc::new(Int64Array::from(vec![9_007_199_254_740_993, i64::MIN])),
                ),
                ("ubig", Arc::new(UInt64Array::from(vec![u64::MAX, 1]))),
                ("f64", Arc::new(Float64Array::from(vec![0.1 + 0.2, 1e300]))),
                ("f32", Arc::new(Float32Array::from(vec![0.1, f32::NAN]))),
                (
                    "decimal",
                    Arc::new(
                        Decimal128Array::from(vec![123_456_789_012_345_678_901_234_567_890, -5])
                            .with_precision_and_scale(38, 2)
                            .unwrap(),
                    ),
                ),
                ("date", Arc::new(Date32Array::from(vec![20_760, -1]))),
                (
                    "local",
                    Arc::new(TimestampNanosecondArray::from(vec![
                        1_793_698_205_123_456_789,
                        -1,
                    ])),
                ),
                (
                    "utc",
                    Arc::new(
                        TimestampMillisecondArray::from(vec![1_793_698_205_000, 1_793_698_205_120])
                            .with_timezone("Asia/Tokyo"),
                    ),
                ),
                (
                    "time",
                    Arc::new(Time64MicrosecondArray::from(vec![34_205_000_001, 0])),
                ),
                ("ok", Arc::new(BooleanArray::from(vec![Some(true), None]))),
                (
                    "text",
                    Arc::new(StringArray::from(vec!["a,\"b\"\n改行", ""])),
                ),
                (
                    "bytes",
                    Arc::new(BinaryArray::from(vec![&b"\xff\x00"[..], b"abc"])),
                ),
            ],
            Compression::SNAPPY,
        );
        let (_, rows) = rows(&temp);
        assert_eq!(
            rows[0],
            [
                "9007199254740993",
                "18446744073709551615",
                "0.30000000000000004",
                "0.1",
                "1234567890123456789012345678.90",
                "2026-11-03",
                "2026-11-03 09:30:05.123456789",
                "2026-11-03 09:30:05Z",
                "09:30:05.000001",
                "true",
                "a,\"b\"\n改行",
                "0xff00",
            ]
        );
        assert_eq!(
            rows[1],
            [
                "-9223372036854775808",
                "1",
                "1e300",
                "NaN",
                "-0.05",
                "1969-12-31",
                "1969-12-31 23:59:59.999999999",
                "2026-11-03 09:30:05.120Z",
                "00:00:00",
                "",
                "",
                "abc",
            ]
        );
    }

    #[test]
    fn structs_become_columns_and_lists_become_json() {
        let mut tags = ListBuilder::new(StringBuilder::new());
        tags.append_value([Some("a\"b"), None]);
        tags.append_null();
        let mut scores = MapBuilder::new(None, StringBuilder::new(), Int64Builder::new());
        scores.keys().append_value("数学");
        scores.values().append_value(90);
        scores.append(true).unwrap();
        scores.append(true).unwrap();
        let name: ArrayRef = Arc::new(StringArray::from(vec!["石井", "隠れた値"]));
        let user = StructArray::try_new(
            vec![Field::new("name", DataType::Utf8, true)].into(),
            vec![name],
            Some(vec![true, false].into()),
        )
        .unwrap();
        let temp = Temp::write(
            "nested",
            vec![
                ("user", Arc::new(user)),
                ("tags", Arc::new(tags.finish())),
                ("scores", Arc::new(scores.finish())),
            ],
            Compression::ZSTD(ZstdLevel::default()),
        );
        let (headers, rows) = rows(&temp);
        assert_eq!(headers, ["user.name", "tags", "scores"]);
        assert_eq!(rows[0], ["石井", "[\"a\\\"b\",null]", "{\"数学\":90}"]);
        // 構造体が無い行では、中に残っている値を出さない
        assert_eq!(rows[1], ["", "", "{}"]);
    }

    #[test]
    fn common_compressions_open_and_the_info_names_them() {
        for (name, compression, label) in [
            ("snappy", Compression::SNAPPY, "SNAPPY"),
            ("gzip", Compression::GZIP(GzipLevel::default()), "GZIP"),
            ("zstd", Compression::ZSTD(ZstdLevel::default()), "ZSTD"),
            ("lz4", Compression::LZ4_RAW, "LZ4_RAW"),
            ("none", Compression::UNCOMPRESSED, "UNCOMPRESSED"),
        ] {
            // 1 列だけで値が無い行も、行として残る
            let values: ArrayRef = Arc::new(Int32Array::from(vec![Some(1), None, Some(3)]));
            let temp = Temp::write(name, vec![("n", values)], compression);
            assert_eq!(rows(&temp).1, [["1"], [""], ["3"]], "{name}");
            let info = parquet_info(temp.path()).unwrap();
            assert_eq!((info.rows, info.row_groups), (3, 1));
            assert_eq!(info.columns[0].compression, label);
            assert_eq!(info.columns[0].kind, "INT32");
            assert!(info.columns[0].nullable);
        }
    }

    #[test]
    fn unreadable_files_say_why() {
        let temp = Temp::new("broken");
        let error = |bytes: &[u8]| {
            std::fs::write(&temp.0, bytes).unwrap();
            read_table(&temp.path()).err().unwrap()
        };
        assert!(error(b"PAREaaaaaaaaaaaaPARE").contains("暗号化"));
        assert!(error(b"id,name\n1,a\n").contains("Parquet のファイルではない"));
        assert!(error(b"PAR1aaaaaaaaaaaaPAR1").contains("壊れているか"));
        assert!(error(b"").contains("壊れています"));
    }

    #[test]
    fn too_many_cells_are_refused_before_reading() {
        let nulls: ArrayRef = Arc::new(Int32Array::from(vec![None::<i32>; 30_000]));
        let columns: Vec<_> = (0..1_700).map(|i| format!("c{i}")).collect();
        let columns = columns
            .iter()
            .map(|c| (c.as_str(), nulls.clone()))
            .collect();
        let temp = Temp::write("large", columns, Compression::SNAPPY);
        let error = read_table(&temp.path()).err().unwrap();
        assert!(error.contains("30000 行 × 1700 列"), "{error}");
        assert_eq!(parquet_info(temp.path()).unwrap().columns.len(), 1_700);
    }
}
