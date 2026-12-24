//! 前回読んだ後に変わった場所を求める。
//!
//! ファイルを行 (表では 1 行、テキストでは 1 行) ごとのハッシュの並びとして扱い、利用者が
//! 読み終えた版の並びをアプリのデータフォルダに残す。開いたときに今の並びと比べ、違う所を
//! 「まだ読んでいない変化」として返す。残すのはハッシュだけで、ファイルの中身やパスは残さない。

use imara_diff::{Algorithm, Diff, InternedInput};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use crate::csv_commands::{get_or_build_index, CsvCache, CsvIndex};
use crate::utils::{atomic_write, catch_panic};

/// これより行の多いファイルは比べない (1 ファイルの記録が 16 MB を超えるため)
const MAX_UNITS: usize = 2_000_000;
/// 同じ行が続く所の印を、読みやすい位置へ寄せる上限。行が多いと時間がかかる
const MAX_TIDY_UNITS: usize = 100_000;
/// 残す記録の上限。超えたら、長く開いていないファイルの記録から消す
const MAX_RECORDS: usize = 1000;
const MAX_RECORD_BYTES: u64 = 200 * 1024 * 1024;
/// 記録の形式。ハッシュの求め方を変えたら上げる (古い記録は、初めて開いたファイルとして扱う)
const MAGIC: &[u8; 8] = b"folioRM1";

/// `before` (読み終えた版の範囲) が `after` (今の範囲) に変わった
#[derive(Debug, Clone, PartialEq)]
struct Hunk {
    before: Range<usize>,
    after: Range<usize>,
}

fn diff(before: &[u64], after: &[u64]) -> Vec<Hunk> {
    let mut input = InternedInput::default();
    input.update_before(before.iter().copied());
    input.update_after(after.iter().copied());
    // Histogram は、表の 1 列だけが変わったときのように変わらない行が飛び飛びに残ると、
    // 行数の 2 乗の時間がかかる
    let mut diff = Diff::compute(Algorithm::Myers, &input);
    if before.len().max(after.len()) <= MAX_TIDY_UNITS {
        diff.postprocess_no_heuristic(&input);
    }
    let to_usize = |r: Range<u32>| r.start as usize..r.end as usize;
    diff.hunks()
        .map(|h| Hunk {
            before: to_usize(h.before),
            after: to_usize(h.after),
        })
        .collect()
}

struct Entry {
    /// 利用者が読み終えた版
    baseline: Vec<u64>,
    /// 画面に出している版
    current: Vec<u64>,
    /// baseline から current への変化のうち、まだ読んでいないもの
    hunks: Vec<Hunk>,
    version: u64,
}

impl Entry {
    fn new(baseline: Vec<u64>, current: Vec<u64>, version: u64) -> Self {
        let hunks = diff(&baseline, &current);
        Self {
            baseline,
            current,
            hunks,
            version,
        }
    }

    fn marks(&self) -> UnreadMarks {
        let (removed, changed): (Vec<_>, Vec<_>) =
            self.hunks.iter().partition(|h| h.after.is_empty());
        UnreadMarks {
            version: self.version,
            total: self.current.len(),
            changed: changed
                .iter()
                .map(|h| (h.after.start, h.after.end))
                .collect(),
            removed: removed.iter().map(|h| h.after.start).collect(),
        }
    }

    /// `positions` (昇順) を読み終えたものとして、読み終えた版に取り込む。
    /// 行が消えた所は、消えた後に来る行の位置 (末尾なら行数) で表す。
    fn read(&mut self, positions: &[usize]) {
        let mut baseline = Vec::with_capacity(self.current.len());
        let mut hunks = Vec::new();
        let mut done = 0;
        for hunk in &self.hunks {
            let Range { start, end } = hunk.after;
            baseline.extend_from_slice(&self.current[done..start]);
            done = end;
            let mut old = &self.baseline[hunk.before.clone()];
            // 元の行は、まだ読んでいない最初の部分に対応させて残す
            let mut keep = |baseline: &mut Vec<u64>, after: Range<usize>| {
                let from = baseline.len();
                baseline.extend_from_slice(std::mem::take(&mut old));
                hunks.push(Hunk {
                    before: from..baseline.len(),
                    after,
                });
            };
            if start == end {
                if positions.binary_search(&start).is_err() {
                    keep(&mut baseline, start..end);
                }
                continue;
            }
            let from = positions.partition_point(|&p| p < start);
            let to = positions.partition_point(|&p| p < end);
            let mut unread_from = start;
            for &p in &positions[from..to] {
                if unread_from < p {
                    keep(&mut baseline, unread_from..p);
                }
                baseline.push(self.current[p]);
                unread_from = p + 1;
            }
            if unread_from < end {
                keep(&mut baseline, unread_from..end);
            }
        }
        baseline.extend_from_slice(&self.current[done..]);
        self.baseline = baseline;
        self.hunks = hunks;
    }

    /// 利用者がこのアプリで編集して保存した内容に差し替える。自分で書いた所は読み終えている
    fn replace_with_own_edit(&mut self, units: Vec<u64>, version: u64) {
        let mut own: Vec<usize> = Vec::new();
        for hunk in diff(&self.current, &units) {
            if hunk.after.is_empty() {
                own.push(hunk.after.start);
            } else {
                own.extend(hunk.after);
            }
        }
        *self = Entry::new(std::mem::take(&mut self.baseline), units, version);
        self.read(&own);
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct UnreadMarks {
    /// 比べるたびに変わる番号。mark_read に渡すと、画面が古いままの既読を取り違えない
    pub version: u64,
    /// 今の行数
    pub total: usize,
    /// 増えたか書き換わった行の範囲 (終わりは含まない)
    pub changed: Vec<(usize, usize)>,
    /// 行が消えた所。消えた後に来る行の位置で、末尾が消えたときは行数と同じ
    pub removed: Vec<usize>,
}

/// 開いているファイルの状態。鍵はパスと、その中の部分 (Excel のシート名)
#[derive(Default)]
pub struct ReadMarksState(Mutex<Opened>);

#[derive(Default)]
struct Opened {
    entries: HashMap<(String, String), Entry>,
    last_version: u64,
}

fn record_file(dir: &Path, path: &str, part: &str) -> PathBuf {
    let hash = Sha256::digest(format!("{path}\0{part}").as_bytes());
    dir.join(format!("{hash:x}.bin"))
}

/// 壊れていたり形式が古かったりする記録は、無いものとして扱う
fn load_record(file: &Path) -> Option<Vec<u64>> {
    let bytes = fs::read(file).ok()?;
    let body = bytes.strip_prefix(MAGIC)?;
    if body.len() % 8 != 0 {
        return None;
    }
    let units = body.chunks_exact(8);
    Some(
        units
            .map(|c| u64::from_le_bytes(c.try_into().expect("8 バイトずつ区切っている")))
            .collect(),
    )
}

fn save_record(file: &Path, units: &[u64]) -> Result<(), String> {
    let mut bytes = Vec::with_capacity(MAGIC.len() + units.len() * 8);
    bytes.extend_from_slice(MAGIC);
    for unit in units {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    atomic_write(file, &bytes).map_err(|e| e.to_string())
}

/// 上限を超えた分の記録を、最後に開いたのが古いものから消す
fn prune_records(dir: &Path, max_records: usize, max_bytes: u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut records: Vec<(SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|ext| ext == "bin"))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            Some((meta.modified().ok()?, meta.len(), e.path()))
        })
        .collect();
    records.sort_by_key(|(opened, _, _)| std::cmp::Reverse(*opened));
    let mut bytes = 0;
    for (i, (_, size, file)) in records.iter().enumerate() {
        bytes += size;
        // 今開いたばかりの記録は、大きくても残す
        if i > 0 && (i >= max_records || bytes > max_bytes) {
            let _ = fs::remove_file(file);
        }
    }
}

fn records_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("read_marks");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// FNV-1a。記録に残して次回と比べるので、版によって結果が変わりうる標準のハッシュは使わない
fn hash_fields<'a>(fields: impl Iterator<Item = &'a [u8]>) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |byte: u8| hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    for field in fields {
        field.iter().copied().for_each(&mut feed);
        // UTF-8 に現れないバイトで区切り、"ab","c" と "a","bc" を区別する
        feed(0xff);
    }
    hash
}

/// 見出しと各データ行のハッシュ。値だけを比べ、引用符の付け方や行末の空の列の違いは無視する
fn csv_units(index: &CsvIndex) -> Result<Vec<u64>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(index.delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(index.content.as_bytes());
    let mut units = Vec::with_capacity(index.row_count() + 1);
    let mut record = csv::ByteRecord::new();
    while reader
        .read_byte_record(&mut record)
        .map_err(|e| e.to_string())?
    {
        let filled = record
            .iter()
            .rposition(|f| !f.is_empty())
            .map_or(0, |i| i + 1);
        units.push(hash_fields(record.iter().take(filled)));
    }
    Ok(units)
}

/// 前回読んだ版と比べる。初めて開いたファイルは、今の内容を読み終えた版として残す
fn open_units(
    opened: &mut Opened,
    dir: &Path,
    (path, part): (String, String),
    units: Vec<u64>,
    own_edit: bool,
) -> Result<UnreadMarks, String> {
    let file = record_file(dir, &path, &part);
    opened.last_version += 1;
    let version = opened.last_version;
    let key = (path, part);

    if own_edit {
        if let Some(entry) = opened.entries.get_mut(&key) {
            entry.replace_with_own_edit(units, version);
            save_record(&file, &entry.baseline)?;
            return Ok(entry.marks());
        }
    }
    let known = match opened.entries.remove(&key) {
        Some(entry) => Some(entry.baseline),
        None => load_record(&file),
    };
    let entry = match known {
        Some(baseline) => {
            // 開いた日時を残し、よく開くファイルの記録が先に消えないようにする
            if let Ok(f) = fs::File::options().append(true).open(&file) {
                let _ = f.set_modified(SystemTime::now());
            }
            Entry::new(baseline, units, version)
        }
        None => {
            save_record(&file, &units)?;
            prune_records(dir, MAX_RECORDS, MAX_RECORD_BYTES);
            Entry::new(units.clone(), units, version)
        }
    };
    let marks = entry.marks();
    opened.entries.insert(key, entry);
    Ok(marks)
}

/// 前回読んだ後に変わった場所を返す。`units` は画面に出している行のハッシュで、
/// 省略すると CSV として読む (0 番目が見出し、1 番目からがデータ行)。
/// 行が多すぎて比べないファイルでは None を返す。
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn diff_since_read(
    app: tauri::AppHandle,
    path: String,
    part: String,
    units: Option<Vec<u64>>,
    delimiter: Option<String>,
    own_edit: bool,
    csv_cache: tauri::State<'_, CsvCache>,
    state: tauri::State<'_, ReadMarksState>,
) -> Result<Option<UnreadMarks>, String> {
    catch_panic(|| {
        let units = match units {
            Some(units) => units,
            None => {
                let index = get_or_build_index(&csv_cache, &path, delimiter)?;
                if index.row_count() >= MAX_UNITS {
                    return Ok(None);
                }
                csv_units(&index)?
            }
        };
        if units.len() > MAX_UNITS {
            return Ok(None);
        }
        let dir = records_dir(&app)?;
        let mut opened = state.0.lock().map_err(|e| e.to_string())?;
        open_units(&mut opened, &dir, (path, part), units, own_edit).map(Some)
    })
}

/// `ranges` (昇順、終わりは含まない) の行を読み終えたものとして残し、まだ読んでいない場所を返す。
/// `version` より後にファイルが変わっていたら、何もせずに None を返す。
#[tauri::command(async)]
pub fn mark_read(
    app: tauri::AppHandle,
    path: String,
    part: String,
    version: u64,
    ranges: Vec<(usize, usize)>,
    state: tauri::State<'_, ReadMarksState>,
) -> Result<Option<UnreadMarks>, String> {
    let dir = records_dir(&app)?;
    let file = record_file(&dir, &path, &part);
    let mut opened = state.0.lock().map_err(|e| e.to_string())?;
    let Some(entry) = opened.entries.get_mut(&(path, part)) else {
        return Ok(None);
    };
    if entry.version != version {
        return Ok(None);
    }
    let last = entry.current.len();
    let positions: Vec<usize> = ranges
        .into_iter()
        .flat_map(|(from, to)| from..to.min(last + 1))
        .collect();
    entry.read(&positions);
    save_record(&file, &entry.baseline)?;
    Ok(Some(entry.marks()))
}

/// タブを閉じたファイルを、メモリから外す。ディスクの記録は残す
#[tauri::command(async)]
pub fn close_read_marks(
    path: String,
    state: tauri::State<'_, ReadMarksState>,
) -> Result<(), String> {
    let mut opened = state.0.lock().map_err(|e| e.to_string())?;
    opened.entries.retain(|(p, _), _| *p != path);
    Ok(())
}

/// すべてのファイルの記録を消す。設定で機能を切ったときに呼ぶ
#[tauri::command(async)]
pub fn clear_read_marks(
    app: tauri::AppHandle,
    state: tauri::State<'_, ReadMarksState>,
) -> Result<(), String> {
    let mut opened = state.0.lock().map_err(|e| e.to_string())?;
    opened.entries.clear();
    fs::remove_dir_all(records_dir(&app)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_commands::build_index_from_content;

    fn units(text: &str) -> Vec<u64> {
        text.split_whitespace()
            .map(|word| hash_fields(std::iter::once(word.as_bytes())))
            .collect()
    }

    fn entry(before: &str, after: &str) -> Entry {
        Entry::new(units(before), units(after), 1)
    }

    fn shown(entry: &Entry) -> (Vec<(usize, usize)>, Vec<usize>) {
        let marks = entry.marks();
        (marks.changed, marks.removed)
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("folio-read-marks-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn open(opened: &mut Opened, dir: &Path, text: &str, own: bool) -> UnreadMarks {
        let key = ("/a.md".to_string(), String::new());
        open_units(opened, dir, key, units(text), own).unwrap()
    }

    #[test]
    fn finds_added_changed_and_removed_lines() {
        assert_eq!(shown(&entry("a b c", "a b c")), (vec![], vec![]));
        assert_eq!(shown(&entry("a b c", "a x b c")), (vec![(1, 2)], vec![]));
        assert_eq!(shown(&entry("a b c", "a x c")), (vec![(1, 2)], vec![]));
        assert_eq!(shown(&entry("a b c", "a c")), (vec![], vec![1]));
        assert_eq!(shown(&entry("a b c", "a b")), (vec![], vec![2]));
        assert_eq!(shown(&entry("a b", "")), (vec![], vec![0]));
    }

    #[test]
    fn reading_part_of_a_change_keeps_the_rest() {
        let mut e = entry("a b c d", "a x y z c");
        assert_eq!(shown(&e), (vec![(1, 4)], vec![5]));
        e.read(&[2]);
        assert_eq!(shown(&e), (vec![(1, 2), (3, 4)], vec![5]));
        e.read(&[1, 5]);
        assert_eq!(shown(&e), (vec![(3, 4)], vec![]));
        // 残した版と比べ直しても、同じ所が残る
        let reopened = Entry::new(e.baseline.clone(), e.current.clone(), 2);
        assert_eq!(shown(&reopened), (vec![(3, 4)], vec![]));
        e.read(&[3]);
        assert_eq!(shown(&e), (vec![], vec![]));
        assert_eq!(e.baseline, e.current);
    }

    #[test]
    fn reading_everything_at_once_leaves_nothing() {
        let mut e = entry("a b c d e f", "x b y y e");
        let all: Vec<usize> = (0..=e.current.len()).collect();
        e.read(&all);
        assert_eq!(e.baseline, e.current);
        assert!(e.hunks.is_empty());
    }

    #[test]
    fn reverting_an_unread_change_clears_its_mark() {
        let dir = temp_dir("revert");
        let mut opened = Opened::default();
        open(&mut opened, &dir, "a b c", false);
        assert_eq!(
            open(&mut opened, &dir, "a x c", false).changed,
            vec![(1, 2)]
        );
        assert_eq!(open(&mut opened, &dir, "a b c", false).changed, vec![]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unread_changes_survive_a_restart() {
        let dir = temp_dir("restart");
        let first = open(&mut Opened::default(), &dir, "a b c", false);
        assert_eq!((first.changed, first.removed), (vec![], vec![]));
        for _ in 0..2 {
            let marks = open(&mut Opened::default(), &dir, "a b x c", false);
            assert_eq!(marks.changed, vec![(2, 3)]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn own_edits_are_not_marked_but_other_changes_stay() {
        let dir = temp_dir("own");
        let mut opened = Opened::default();
        open(&mut opened, &dir, "a b c d", false);
        // b をほかのアプリが書き換え、その後に自分で d を消して e を足した
        open(&mut opened, &dir, "a x c d", false);
        let marks = open(&mut opened, &dir, "e a x c", true);
        assert_eq!((marks.changed, marks.removed), (vec![(2, 3)], vec![]));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn broken_records_are_treated_as_missing() {
        let dir = temp_dir("broken");
        let file = record_file(&dir, "/a.md", "");
        fs::write(&file, b"garbage").unwrap();
        assert_eq!(load_record(&file), None);
        assert_eq!(
            open(&mut Opened::default(), &dir, "a b", false).changed,
            vec![]
        );
        assert_eq!(load_record(&file), Some(units("a b")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn old_records_are_pruned_first() {
        let dir = temp_dir("prune");
        for (name, age) in [("old", 300), ("mid", 200), ("new", 100)] {
            let file = dir.join(format!("{name}.bin"));
            save_record(&file, &[1, 2]).unwrap();
            let opened_at = SystemTime::now() - std::time::Duration::from_secs(age);
            let f = fs::File::options().append(true).open(&file).unwrap();
            f.set_modified(opened_at).unwrap();
        }
        prune_records(&dir, 2, u64::MAX);
        assert!(!dir.join("old.bin").exists() && dir.join("mid.bin").exists());
        prune_records(&dir, 10, 1);
        assert!(!dir.join("mid.bin").exists() && dir.join("new.bin").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn csv_rows_are_compared_by_value() {
        let rows = |content: &str| {
            let index =
                build_index_from_content("/a.csv", content.into(), "UTF-8".into(), b',').unwrap();
            csv_units(&index).unwrap()
        };
        let base = rows("id,name\n1,a\n2,\"b\nc\"\n");
        assert_eq!(base.len(), 3);
        assert_eq!(base, rows("id,name\n\"1\",a,\n2,\"b\nc\"\n"));
        let changed = rows("id,name\n1,a\n2,b\n3,d\n");
        assert_eq!(shown(&Entry::new(base, changed, 1)), (vec![(2, 4)], vec![]));
        assert_ne!(rows("h\nab,c\n")[1], rows("h\na,bc\n")[1]);
    }

    /// 大きな表の全行や 1 行おきの行が変わっても、画面を待たせずに比べ終える
    #[test]
    fn comparing_a_large_table_stays_fast() {
        let before: Vec<u64> = (0..300_000).collect();
        let started = std::time::Instant::now();
        for step in [1, 2, 7] {
            let after = before
                .iter()
                .map(|&i| i + u64::from(i % step == 0) * 1_000_000);
            let mut e = Entry::new(before.clone(), after.collect(), 1);
            assert!(!e.hunks.is_empty());
            let all: Vec<usize> = (0..=e.current.len()).collect();
            e.read(&all);
            assert!(e.hunks.is_empty());
        }
        let elapsed = started.elapsed();
        assert!(elapsed.as_secs() < 20, "{elapsed:?}");
    }
}
