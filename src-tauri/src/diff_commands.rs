//! 2 つのファイルや、Git の前回のコミットとの違いを求める。

use imara_diff::{Algorithm, Diff, InternedInput};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::csv_commands::{
    build_index_from_content, parse_delimiter, read_rows_from_index, CSV_EXTENSIONS,
};
use crate::markdown_commands::MARKDOWN_EXTENSIONS;
use crate::text_commands::TEXT_EXTENSIONS;
use crate::utils::{assert_regular_file, catch_panic, decode_file, require_extension};

const MAX_TEXT_BYTES: u64 = 5 * 1024 * 1024;
const MAX_TABLE_BYTES: u64 = 100 * 1024 * 1024;
/// 画面に渡す、変わった行の上限
const MAX_TABLE_ROWS: usize = 5_000;
/// 列名からは ID と分からない列で行を対応させるのに必要な、両方にある値の割合
const MIN_KEY_OVERLAP: f64 = 0.5;

/// 比べる相手 (変わる前)
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiffBase {
    /// Git の前回のコミット
    Commit,
    File {
        path: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiffResult {
    Text { base: String, lines: Vec<DiffLine> },
    Table { base: String, table: TableDiff },
}

/// 左右に並べて見せる 1 行。行番号は 1 始まりで、片方にしか無い行では反対側が None
#[derive(Debug, Serialize, PartialEq)]
pub struct DiffLine {
    pub left: Option<usize>,
    pub right: Option<usize>,
    /// 変わる前の文字。変わっていない行では省く
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    pub after: Option<String>,
    pub same: bool,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Same,
    Added,
    Removed,
    Changed,
}

#[derive(Debug, Serialize)]
pub struct TableDiff {
    pub columns: Vec<DiffColumn>,
    /// 行の対応に使える、両方にある列
    pub key_choices: Vec<String>,
    /// 行の対応に使った列。None なら、行の並びで対応させた
    pub key: Option<String>,
    /// 同じ値の行があって、上から順に対応させた
    pub key_repeats: bool,
    pub added: usize,
    pub removed: usize,
    pub changed: usize,
    pub same: usize,
    /// 変わった行だけ。多すぎるときは先頭だけが入る
    pub rows: Vec<DiffRow>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct DiffColumn {
    pub name: String,
    pub change: ChangeKind,
}

#[derive(Debug, Serialize)]
pub struct DiffRow {
    pub change: ChangeKind,
    /// ファイルの何行目のデータか (1 始まり)。消えた行では、変わる前のファイルでの番号
    pub number: usize,
    pub cells: Vec<DiffCell>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct DiffCell {
    pub value: String,
    /// 変わったセルにだけ入る、変わる前の値
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
}

/// before と after の対応。どちらかにしか無いものは反対側が None
type Pairs = Vec<(Option<usize>, Option<usize>)>;

/// 同じ並びを対応させる。変わった範囲の中は、上から順に組にする
fn align<T: std::hash::Hash + Eq + Copy + Default>(before: &[T], after: &[T]) -> Pairs {
    let mut input = InternedInput::default();
    input.update_before(before.iter().copied());
    input.update_after(after.iter().copied());
    let mut diff = Diff::compute(Algorithm::Myers, &input);
    diff.postprocess_no_heuristic(&input);
    let mut pairs = Vec::with_capacity(before.len().max(after.len()));
    let (mut left, mut right) = (0, 0);
    for hunk in diff.hunks() {
        while left < hunk.before.start as usize {
            pairs.push((Some(left), Some(right)));
            left += 1;
            right += 1;
        }
        let (left_end, right_end) = (hunk.before.end as usize, hunk.after.end as usize);
        while left < left_end || right < right_end {
            let l = (left < left_end).then_some(left);
            let r = (right < right_end).then_some(right);
            left += usize::from(l.is_some());
            right += usize::from(r.is_some());
            pairs.push((l, r));
        }
    }
    while left < before.len() {
        pairs.push((Some(left), Some(right)));
        left += 1;
        right += 1;
    }
    pairs
}

/// 改行の種類だけの違いは、違いとみなさない
fn lines_of(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    // 最後の改行の後ろは、行として数えない
    if lines.last() == Some(&"") {
        lines.pop();
    }
    lines
}

fn diff_lines(before: &str, after: &str) -> Vec<DiffLine> {
    let (before, after) = (lines_of(before), lines_of(after));
    align(&before, &after)
        .into_iter()
        .map(|(l, r)| {
            let old = l.map(|i| before[i]);
            let new = r.map(|i| after[i]);
            let same = old == new;
            DiffLine {
                left: l.map(|i| i + 1),
                right: r.map(|i| i + 1),
                before: old.filter(|_| !same).map(str::to_string),
                after: new.map(str::to_string),
                same,
            }
        })
        .collect()
}

struct Table {
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
}

impl Table {
    fn parse(text: String, delimiter: Option<String>) -> Result<Self, String> {
        let delimiter = parse_delimiter(delimiter, &text);
        let index = build_index_from_content("", text, String::new(), delimiter)?;
        Ok(Self {
            rows: read_rows_from_index(&index, 0, index.row_count())?,
            headers: index.headers,
        })
    }
}

/// 両方の表の列を、名前で対応させる。同じ名前の列は左から順に組にする
fn align_columns(before: &[String], after: &[String]) -> Pairs {
    fn numbered(headers: &[String]) -> Vec<(&str, usize)> {
        let mut seen: HashMap<&str, usize> = HashMap::new();
        headers
            .iter()
            .map(|name| {
                let count = seen.entry(name).or_default();
                *count += 1;
                (name.as_str(), *count)
            })
            .collect()
    }
    let (before, after) = (numbered(before), numbered(after));
    let left_of: HashMap<_, _> = before.iter().enumerate().map(|(i, k)| (k, i)).collect();
    let matched: Vec<Option<usize>> = after.iter().map(|k| left_of.get(k).copied()).collect();
    merge_removed(before.len(), &matched)
}

/// after の並びに、対応の無い before を、元の並びで直前にあったものの後ろへ差し込む
fn merge_removed(before_len: usize, matched: &[Option<usize>]) -> Pairs {
    let mut right_of = vec![None; before_len];
    for (r, l) in matched.iter().enumerate() {
        if let Some(l) = l {
            right_of[*l] = Some(r);
        }
    }
    // 0 番目は先頭に、i + 1 番目は after の i の後ろに差し込むもの
    let mut inserted: Vec<Vec<usize>> = vec![Vec::new(); matched.len() + 1];
    let mut slot = 0;
    for (l, r) in right_of.iter().enumerate() {
        match r {
            Some(r) => slot = r + 1,
            None => inserted[slot].push(l),
        }
    }
    let removed = |ls: &[usize]| ls.iter().map(|l| (Some(*l), None)).collect::<Pairs>();
    let mut pairs = removed(&inserted[0]);
    for (r, l) in matched.iter().enumerate() {
        pairs.push((*l, Some(r)));
        pairs.extend(removed(&inserted[r + 1]));
    }
    pairs
}

/// 名前から、行を見分ける列らしいか
fn looks_like_key(name: &str) -> bool {
    let name = name.trim();
    let lower = name.to_lowercase();
    ["id", "uuid", "key", "code", "no", "no."].contains(&lower.as_str())
        || ["_id", "-id", " id", "_no", "_code", "コード", "番号"]
            .iter()
            .any(|end| lower.ends_with(end))
        || name.ends_with("Id")
        || name.ends_with("ID")
}

/// 行を見分けられる列を選ぶ。値が空でなく、どちらの表でも重ならない列に限る
fn choose_key(before: &Table, after: &Table, columns: &Pairs) -> Option<(usize, usize)> {
    fn unique(table: &Table, column: usize) -> Option<HashSet<&str>> {
        let mut seen = HashSet::with_capacity(table.rows.len());
        for row in &table.rows {
            let value = row[column].as_str();
            if value.trim().is_empty() || !seen.insert(value) {
                return None;
            }
        }
        Some(seen)
    }
    let mut best: Option<((bool, f64), (usize, usize))> = None;
    for pair in columns {
        let (Some(l), Some(r)) = *pair else { continue };
        let (Some(old), Some(new)) = (unique(before, l), unique(after, r)) else {
            continue;
        };
        let smaller = old.len().min(new.len()).max(1);
        let overlap = old.intersection(&new).count() as f64 / smaller as f64;
        let named = looks_like_key(&after.headers[r]);
        if !named && overlap < MIN_KEY_OVERLAP {
            continue;
        }
        if best.is_none_or(|(score, _)| (named, overlap) > score) {
            best = Some(((named, overlap), (l, r)));
        }
    }
    best.map(|(_, pair)| pair)
}

/// key の値が同じ行を対応させる。同じ値が続くときは上から順に組にする
fn align_rows_by_key(before: &Table, after: &Table, (l, r): (usize, usize)) -> (Pairs, bool) {
    let mut repeats = false;
    let mut waiting: HashMap<&str, std::collections::VecDeque<usize>> = HashMap::new();
    for (i, row) in before.rows.iter().enumerate() {
        let rows = waiting.entry(&row[l]).or_default();
        repeats |= !rows.is_empty();
        rows.push_back(i);
    }
    let mut seen = HashSet::new();
    let matched: Vec<Option<usize>> = after
        .rows
        .iter()
        .map(|row| {
            repeats |= !seen.insert(row[r].as_str());
            waiting.get_mut(row[r].as_str())?.pop_front()
        })
        .collect();
    (merge_removed(before.rows.len(), &matched), repeats)
}

/// key は行の対応に使う列の名前。None なら自動で選び、空文字なら行の並びで対応させる
fn diff_tables(before: &Table, after: &Table, key: Option<&str>) -> Result<TableDiff, String> {
    let columns = align_columns(&before.headers, &after.headers);
    let common: Vec<(usize, usize)> = columns.iter().filter_map(|&(l, r)| l.zip(r)).collect();
    let key = match key {
        None => choose_key(before, after, &columns),
        Some("") => None,
        Some(name) => Some(
            common
                .iter()
                .copied()
                .find(|&(_, r)| after.headers[r] == name)
                .ok_or_else(|| format!("両方の表に「{name}」の列がありません"))?,
        ),
    };
    let (pairs, key_repeats) = match key {
        Some(key) => align_rows_by_key(before, after, key),
        None => {
            // 増えた列や消えた列があっても、残りの列が同じ行は対応させる
            let pick = |rows: &[Vec<String>], of: fn(&(usize, usize)) -> usize| {
                rows.iter()
                    .map(|row| common.iter().map(|c| row[of(c)].clone()).collect())
                    .collect::<Vec<Vec<String>>>()
            };
            let (old, new) = (pick(&before.rows, |c| c.0), pick(&after.rows, |c| c.1));
            let old: Vec<&[String]> = old.iter().map(Vec::as_slice).collect();
            let new: Vec<&[String]> = new.iter().map(Vec::as_slice).collect();
            (align(&old, &new), false)
        }
    };

    let mut diff = TableDiff {
        columns: columns
            .iter()
            .map(|&(l, r)| DiffColumn {
                name: r
                    .map(|r| &after.headers[r])
                    .or(l.map(|l| &before.headers[l]))
                    .cloned()
                    .unwrap_or_default(),
                change: change_of(l, r),
            })
            .collect(),
        key_choices: common
            .iter()
            .map(|&(_, r)| after.headers[r].clone())
            .collect(),
        key: key.map(|(_, r)| after.headers[r].clone()),
        key_repeats,
        added: 0,
        removed: 0,
        changed: 0,
        same: 0,
        rows: Vec::new(),
    };
    for (l, r) in pairs {
        let old = l.map(|l| &before.rows[l]);
        let new = r.map(|r| &after.rows[r]);
        let change = match (old, new) {
            (Some(old), Some(new)) if common.iter().all(|&(l, r)| old[l] == new[r]) => {
                ChangeKind::Same
            }
            _ => match change_of(l, r) {
                ChangeKind::Same => ChangeKind::Changed,
                change => change,
            },
        };
        match change {
            ChangeKind::Same => diff.same += 1,
            ChangeKind::Added => diff.added += 1,
            ChangeKind::Removed => diff.removed += 1,
            ChangeKind::Changed => diff.changed += 1,
        }
        if change == ChangeKind::Same || diff.rows.len() >= MAX_TABLE_ROWS {
            continue;
        }
        let cells = columns
            .iter()
            .map(|&(cl, cr)| {
                let old = old.zip(cl).map(|(row, c)| &row[c]);
                let new = new.zip(cr).map(|(row, c)| &row[c]);
                DiffCell {
                    value: new.or(old).cloned().unwrap_or_default(),
                    before: old
                        .filter(|old| new.is_some_and(|new| new != *old))
                        .cloned(),
                }
            })
            .collect();
        diff.rows.push(DiffRow {
            change,
            number: r.or(l).unwrap_or_default() + 1,
            cells,
        });
    }
    Ok(diff)
}

fn change_of(left: Option<usize>, right: Option<usize>) -> ChangeKind {
    match (left, right) {
        (None, _) => ChangeKind::Added,
        (_, None) => ChangeKind::Removed,
        _ => ChangeKind::Same,
    }
}

/// dir で動かす git。リポジトリに書き込まず、利用者の環境変数で別のリポジトリを見ないようにする
pub(crate) fn git_command(dir: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null());
    command
}

/// path のあるフォルダで git を実行する
fn git(path: &Path, args: &[&OsStr]) -> Result<Vec<u8>, String> {
    let dir = path
        .parent()
        .ok_or("ファイルのあるフォルダが分かりません")?;
    run_git_command(git_command(dir).args(args))
}

pub(crate) fn run_git_command(command: &mut Command) -> Result<Vec<u8>, String> {
    let output = command
        .output()
        .map_err(|e| format!("git を実行できません: {e}"))?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let message = String::from_utf8_lossy(&output.stderr);
    let has = |text: &str| message.contains(text);
    Err(if has("not a git repository") {
        "Git で管理しているフォルダの中にありません".to_string()
    } else if has("does not exist in") || has("but not in") {
        "このファイルは、まだコミットされていません".to_string()
    } else if has("invalid object name 'HEAD'") || has("Needed a single revision") {
        "このリポジトリには、まだコミットがありません".to_string()
    } else {
        let first = message.lines().next().unwrap_or("原因が分かりません");
        format!("git のエラー: {first}")
    })
}

/// 前回のコミットでの内容と、そのコミットの短い名前
fn committed(path: &Path) -> Result<(Vec<u8>, String), String> {
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let mut object = std::ffi::OsString::from("HEAD:./");
    object.push(path.file_name().unwrap_or_default());
    // リポジトリの設定で決められたフィルターなどのコマンドを実行しない読み方にする
    let args = ["rev-parse", "--short", "--verify", "HEAD"].map(OsStr::new);
    let commit = git(&path, &args)?;
    let content = git(
        &path,
        &[OsStr::new("cat-file"), OsStr::new("blob"), &object],
    )?;
    reject_lfs(&content)?;
    Ok((content, String::from_utf8_lossy(&commit).trim().to_string()))
}

pub(crate) fn reject_lfs(content: &[u8]) -> Result<(), String> {
    if content.starts_with(b"version https://git-lfs.github.com/spec/") {
        return Err("Git LFS で管理しているファイルは比べられません".to_string());
    }
    Ok(())
}

fn has_extension(path: &str, allowed: &[&str]) -> bool {
    require_extension(Path::new(path), allowed).is_ok()
}

/// 表として比べられるファイルか
pub(crate) fn is_table_path(path: &str) -> bool {
    has_extension(path, CSV_EXTENSIONS)
}

pub(crate) fn size_limit(by_table: bool) -> u64 {
    if by_table {
        MAX_TABLE_BYTES
    } else {
        MAX_TEXT_BYTES
    }
}

/// 通常のファイルの中身。上限を超えるものは、読まずに断る
pub(crate) fn read_within(file: &Path, limit: u64) -> Result<Vec<u8>, String> {
    if assert_regular_file(file)? > limit {
        return Err(too_large(limit));
    }
    fs::read(file).map_err(|e| e.to_string())
}

fn too_large(limit: u64) -> String {
    let mb = limit / 1024 / 1024;
    format!("大きすぎるため比べられません (最大 {mb} MB)")
}

/// 比べる片方。path は、表の区切り文字を決めるのに使う
pub(crate) struct Side<'a> {
    pub text: String,
    pub path: &'a str,
}

/// 表として比べるときの、区切り文字と行の対応に使う列
#[derive(Default)]
pub(crate) struct TableOptions {
    pub delimiter: Option<String>,
    pub key: Option<String>,
}

/// table が None なら、文字として比べる
pub(crate) fn compare(
    base: String,
    before: Side,
    after: Side,
    table: Option<TableOptions>,
) -> Result<DiffResult, String> {
    let Some(TableOptions { delimiter, key }) = table else {
        return Ok(DiffResult::Text {
            base,
            lines: diff_lines(&before.text, &after.text),
        });
    };
    // .tsv は、設定にかかわらずタブ区切りとして読む
    let parse = |side: Side| {
        let delimiter = if has_extension(side.path, &["tsv"]) {
            Some("\t".to_string())
        } else {
            delimiter.clone()
        };
        Table::parse(side.text, delimiter)
    };
    let table = diff_tables(&parse(before)?, &parse(after)?, key.as_deref())?;
    Ok(DiffResult::Table { base, table })
}

pub(crate) fn decode(raw: &[u8], limit: u64) -> Result<String, String> {
    if raw.len() as u64 > limit {
        return Err(too_large(limit));
    }
    if raw.contains(&0) && !raw.starts_with(b"\xff\xfe") && !raw.starts_with(b"\xfe\xff") {
        return Err("バイナリファイルのため比べられません".to_string());
    }
    Ok(decode_file(raw).0)
}

/// path のファイルを base と比べる。CSV どうしなら表として比べ、as_text ならどれも文字として比べる
#[tauri::command(async)]
pub fn diff_file(
    path: String,
    base: DiffBase,
    delimiter: Option<String>,
    key: Option<String>,
    as_text: bool,
) -> Result<DiffResult, String> {
    catch_panic(move || {
        let base_path = match &base {
            DiffBase::Commit => &path,
            DiffBase::File { path } => path,
        };
        let is_table = [&path, base_path].iter().all(|p| is_table_path(p));
        let readable = |p: &str| {
            [CSV_EXTENSIONS, MARKDOWN_EXTENSIONS, TEXT_EXTENSIONS]
                .iter()
                .any(|allowed| has_extension(p, allowed))
        };
        if !readable(&path) || !readable(base_path) {
            return Err("比べられるのは、CSV、TSV、Markdown、テキストだけです".to_string());
        }
        let by_table = is_table && !as_text;
        let limit = size_limit(by_table);
        let read = |p: &str| decode(&read_within(Path::new(p), limit)?, limit);
        let after = read(&path)?;
        let (before, name) = match &base {
            DiffBase::Commit => {
                let (raw, commit) = committed(Path::new(&path))?;
                (decode(&raw, limit)?, format!("前回のコミット ({commit})"))
            }
            DiffBase::File { path } => {
                let name = Path::new(path).file_name().unwrap_or_default();
                (read(path)?, name.to_string_lossy().into_owned())
            }
        };
        compare(
            name,
            Side {
                text: before,
                path: base_path,
            },
            Side {
                text: after,
                path: &path,
            },
            by_table.then_some(TableOptions { delimiter, key }),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn table(text: &str) -> Table {
        Table::parse(text.to_string(), None).unwrap()
    }

    fn summary(diff: &TableDiff) -> Vec<(ChangeKind, usize, Vec<String>)> {
        diff.rows
            .iter()
            .map(|row| {
                let cells = row.cells.iter().map(|c| match &c.before {
                    Some(before) => format!("{before}>{}", c.value),
                    None => c.value.clone(),
                });
                (row.change, row.number, cells.collect())
            })
            .collect()
    }

    fn cells(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn lines_are_paired_and_ignore_line_endings() {
        let lines = diff_lines("a\r\nb\r\nc\r\nd\r\n", "a\nB\nc\nd\nnew");
        let row = |left, right, before: Option<&str>, after: Option<&str>| DiffLine {
            left,
            right,
            before: before.map(str::to_string),
            after: after.map(str::to_string),
            same: left.is_some() && right.is_some() && before.is_none(),
        };
        assert_eq!(
            lines,
            [
                row(Some(1), Some(1), None, Some("a")),
                row(Some(2), Some(2), Some("b"), Some("B")),
                row(Some(3), Some(3), None, Some("c")),
                row(Some(4), Some(4), None, Some("d")),
                row(None, Some(5), None, Some("new")),
            ]
        );
        assert!(diff_lines("", "").is_empty());
        let removed = diff_lines("a\nb\n", "b\n");
        assert_eq!(removed[0], row(Some(1), None, Some("a"), None));
    }

    #[test]
    fn rows_match_by_key_even_when_reordered() {
        let before = table("name,id,price\napple,1,100\npear,2,200\nplum,3,300\n");
        let after = table("id,name,price\n3,plum,300\n1,apple,120\n4,fig,400\n");
        let diff = diff_tables(&before, &after, None).unwrap();
        assert_eq!(diff.key.as_deref(), Some("id"));
        assert_eq!(
            (diff.same, diff.changed, diff.added, diff.removed),
            (1, 1, 1, 1)
        );
        assert_eq!(
            summary(&diff),
            [
                (ChangeKind::Changed, 2, cells(&["1", "apple", "100>120"])),
                (ChangeKind::Removed, 2, cells(&["2", "pear", "200"])),
                (ChangeKind::Added, 3, cells(&["4", "fig", "400"])),
            ]
        );
    }

    #[test]
    fn columns_can_be_added_and_removed() {
        let before = table("id,old,x\n1,a,5\n2,b,6\n");
        let after = table("id,x,new\n1,5,p\n2,7,q\n");
        let diff = diff_tables(&before, &after, None).unwrap();
        let columns: Vec<_> = diff
            .columns
            .iter()
            .map(|c| (c.name.as_str(), c.change))
            .collect();
        assert_eq!(
            columns,
            [
                ("id", ChangeKind::Same),
                ("old", ChangeKind::Removed),
                ("x", ChangeKind::Same),
                ("new", ChangeKind::Added)
            ]
        );
        // 列が増えただけの行は、変わった行に数えない
        assert_eq!(
            summary(&diff),
            [(ChangeKind::Changed, 2, cells(&["2", "b", "6>7", "q"]))]
        );
    }

    #[test]
    fn falls_back_to_row_order_and_accepts_a_chosen_key() {
        // 値の重ならない列はあるが、ID らしくなく、値も入れ替わっている
        let before = table("city,amount\nTokyo,1\nTokyo,2\nOsaka,3\n");
        let after = table("city,amount\nTokyo,1\nTokyo,5\nKobe,9\nOsaka,8\n");
        let diff = diff_tables(&before, &after, None).unwrap();
        assert_eq!(diff.key, None);
        assert_eq!((diff.same, diff.changed, diff.added), (1, 2, 1));
        // 重なる値の列を選んでも、上から順に対応させる
        let diff = diff_tables(&before, &after, Some("city")).unwrap();
        assert!(diff.key_repeats);
        assert_eq!(
            summary(&diff),
            [
                (ChangeKind::Changed, 2, cells(&["Tokyo", "2>5"])),
                (ChangeKind::Added, 3, cells(&["Kobe", "9"])),
                (ChangeKind::Changed, 4, cells(&["Osaka", "3>8"])),
            ]
        );
        assert!(diff_tables(&before, &after, Some("none")).is_err());
        // 列名が ID らしい列を、ほかの重ならない列より優先する
        let before = table("名前,社員番号\na,1\nb,2\n");
        let diff = diff_tables(&before, &before, None).unwrap();
        assert_eq!(diff.key.as_deref(), Some("社員番号"));
    }

    fn repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("folio_diff_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        let status = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(identity)
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }

    #[test]
    fn compares_with_the_last_commit() {
        let dir = repo("git");
        let file = dir.join("a [1] 日本.csv");
        let path = file.to_string_lossy().into_owned();
        let diff = |as_text| diff_file(path.clone(), DiffBase::Commit, None, None, as_text);
        fs::write(&file, "id,x\n1,a\n").unwrap();
        run_git(&dir, &["init", "-q"]);
        assert!(diff(false)
            .unwrap_err()
            .contains("まだコミットがありません"));
        run_git(&dir, &["commit", "-q", "--allow-empty", "-m", "first"]);
        assert!(diff(false)
            .unwrap_err()
            .contains("まだコミットされていません"));
        run_git(&dir, &["add", "."]);
        run_git(&dir, &["commit", "-q", "-m", "add"]);
        fs::write(&file, "id,x\n1,b\n").unwrap();
        let DiffResult::Table { base, table } = diff(false).unwrap() else {
            panic!("not a table");
        };
        assert!(base.starts_with("前回のコミット ("));
        assert_eq!(table.changed, 1);
        let DiffResult::Text { lines, .. } = diff(true).unwrap() else {
            panic!("not text");
        };
        assert_eq!(lines[1].before.as_deref(), Some("1,a"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn compares_two_files_and_explains_failures() {
        let dir = repo("files");
        let write = |name: &str, content: &[u8]| {
            let path = dir.join(name);
            fs::write(&path, content).unwrap();
            path.to_string_lossy().into_owned()
        };
        let a = write("a.csv", b"id,x\n1,a\n");
        let b = write("b.tsv", b"id\tx\n1\tb\n");
        let c = write("c.txt", b"id,x\n");
        let bad = write("d.log", b"a\0b");
        let pdf = write("e.pdf", b"%PDF");
        let with = |path: &str, base: &str| {
            diff_file(
                path.into(),
                DiffBase::File { path: base.into() },
                None,
                None,
                false,
            )
        };
        assert!(matches!(
            with(&b, &a).unwrap(),
            DiffResult::Table { base, table } if base == "a.csv" && table.changed == 1
        ));
        assert!(matches!(with(&c, &a).unwrap(), DiffResult::Text { .. }));
        assert!(with(&c, &bad).unwrap_err().contains("バイナリ"));
        assert!(with(&c, &pdf).unwrap_err().contains("だけです"));
        fs::remove_dir_all(dir).unwrap();
    }
}
