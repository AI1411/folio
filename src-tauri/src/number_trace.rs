//! 報告書に書かれた数字が、表のどの集計から出たものかを逆に探す。
//!
//! 合計と件数を、絞り込みなし・条件 1 つ・条件 2 つの全通りで計算し、書かれた桁に
//! 丸めて一致するものを候補にする。偶然の一致が混じるので、選んだ数字の前後の文に
//! 出てくる言葉 (「11月」「東京」など) と合うものほど上に並べる。

use icu_normalizer::ComposingNormalizerBorrowed;
use std::collections::HashMap;

/// 条件に使う列の、値の種類の上限
const MAX_LABELS: usize = 5_000;
/// 数値の列を条件に使うときの、値の種類の上限 (年、評価、等級など)
const MAX_NUMBER_LABELS: usize = 60;
/// 条件 2 つの組み合わせで調べる、行数の合計の上限
const MAX_PAIR_ROWS: usize = 300_000_000;
const MAX_PAIR_GROUPS: usize = 4_000_000;
/// ランダムに一致しただけのものを含めて、並べ替えの対象にする数
const MAX_KEPT: usize = 20_000;

// ─── 書かれた数字 ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unit {
    Money,
    Count,
}

/// 書かれた数字と、その最後の桁が表す大きさ
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub value: f64,
    pub step: f64,
    pub unit: Option<Unit>,
}

/// 全角と半角、大文字と小文字を揃える。PDF から取り出した文字には、「月」や「大」が
/// 見た目の同じ部首の文字 (U+2F49 など) になっているものがあり、それも元の漢字に直る
pub fn fold(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfkc()
        .normalize(text)
        .chars()
        .map(|c| match c {
            '\n' | '\t' | '\r' => ' ',
            '−' | '–' => '-',
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .collect()
}

const JP_SCALES: [(char, f64); 4] = [('千', 1e3), ('万', 1e4), ('億', 1e8), ('兆', 1e12)];

fn is_number_char(c: char) -> bool {
    c.is_ascii_digit() || c == '.' || c == ','
}

/// "1,284 万円" "1億2,345万" "3.4M" "▲500" などを読む
pub fn parse_target(text: &str) -> Result<Target, String> {
    const NOT_FOUND: &str = "数字を選んでください";
    let folded = fold(text);
    let s: Vec<char> = folded.trim().chars().collect();
    let start = s.iter().position(char::is_ascii_digit).ok_or(NOT_FOUND)?;
    let before: String = s[..start].iter().filter(|c| !c.is_whitespace()).collect();
    let mut i = start;
    let mut value = 0.0;
    let mut step;
    let mut last_digits;
    let mut scaled = false;
    loop {
        let from = i;
        while i < s.len() && is_number_char(s[i]) {
            i += 1;
        }
        // 文の区切りの "," や "." は数字に含めない
        while !s[i - 1].is_ascii_digit() {
            i -= 1;
        }
        let digits: String = s[from..i].iter().filter(|c| **c != ',').collect();
        let number: f64 = digits.parse().map_err(|_| NOT_FOUND)?;
        let decimals = digits.split('.').nth(1).map_or(0, str::len) as i32;
        let mut scale = 1.0;
        let mut j = i;
        while j < s.len() && s[j] == ' ' {
            j += 1;
        }
        // 百万、千万、十億のように重なる単位もある
        let scale_from = j;
        while j < s.len() {
            let found = JP_SCALES
                .iter()
                .find(|(c, _)| *c == s[j])
                .map(|x| x.1)
                .or(match s[j] {
                    '百' if j + 1 < s.len() && s[j + 1] == '万' => Some(100.0),
                    '十' if j + 1 < s.len() && s[j + 1] == '億' => Some(10.0),
                    _ => None,
                });
            let Some(found) = found else { break };
            scale *= found;
            j += 1;
        }
        if j > scale_from {
            i = j;
            scaled = true;
        }
        value += number * scale;
        step = scale * 10f64.powi(-decimals);
        last_digits = digits;
        // "1億2,345万" の続き
        if j > scale_from && i < s.len() && s[i].is_ascii_digit() {
            continue;
        }
        break;
    }
    let rest: String = s[i..].iter().collect();
    let rest = rest.trim_start();
    if rest.chars().any(|c| c.is_ascii_digit()) {
        return Err("数字を 1 つだけ選んでください".to_string());
    }
    if rest.starts_with('%') || rest.starts_with("パーセント") || rest.starts_with('割') {
        return Err("割合の逆引きには、まだ対応していません".to_string());
    }
    let word: String = rest.chars().take_while(char::is_ascii_alphabetic).collect();
    if !scaled {
        let scale = match word.as_str() {
            "k" | "thousand" => 1e3,
            "m" | "mn" | "million" => 1e6,
            "b" | "bn" | "billion" => 1e9,
            _ => 1.0,
        };
        value *= scale;
        step *= scale;
    }
    if value == 0.0 {
        return Err("0 は手がかりが少ないため、逆引きできません".to_string());
    }
    // 「約 13,000」は、末尾の 0 の桁で丸めたとみなす
    let approx = ["約", "およそ", "ほぼ", "about ", "around ", "nearly "]
        .iter()
        .any(|w| fold(text).contains(w));
    if approx && !last_digits.contains('.') {
        let zeros = last_digits.len() - last_digits.trim_end_matches('0').len();
        step *= 10f64.powi(zeros as i32);
    }
    if before.ends_with(['-', '▲', '△', '(']) || before.ends_with("-¥") || before.ends_with("-$")
    {
        value = -value;
    }
    let money = before.ends_with(['¥', '$', '€', '£'])
        || rest.starts_with(['円', 'ド'])
        || rest.starts_with("ユーロ")
        || ["yen", "usd", "jpy", "dollars", "eur"].contains(&word.as_str());
    let count = [
        "件", "人", "名", "個", "社", "回", "行", "本", "台", "店", "点", "枚", "冊",
    ]
    .iter()
    .any(|u| rest.starts_with(u))
        || ["rows", "records", "people", "orders", "items"].contains(&word.as_str());
    Ok(Target {
        value,
        step,
        unit: if money {
            Some(Unit::Money)
        } else if count {
            Some(Unit::Count)
        } else {
            None
        },
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Rounding {
    Exact,
    Nearest,
    Down,
    Up,
}

/// value を target の桁に丸めると一致するか
pub fn matches(target: &Target, value: f64) -> Option<Rounding> {
    // 足し算の誤差の分だけ、境目を緩める
    let slack = value.abs() * 1e-10 + 1e-9 * target.step;
    let diff = value.abs() - target.value.abs();
    if value * target.value <= 0.0 || diff.abs() >= target.step - slack {
        return None;
    }
    Some(if diff.abs() <= slack {
        Rounding::Exact
    } else if diff.abs() <= target.step / 2.0 + slack {
        Rounding::Nearest
    } else if diff > 0.0 {
        Rounding::Down
    } else {
        Rounding::Up
    })
}

// ─── 前後の文 ─────────────────────────────────────────────────────────────────

pub struct Context {
    text: String,
    words: Vec<String>,
}

const MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

impl Context {
    /// before と after は、選んだ数字の前後の文 (数字そのものは含めない)
    pub fn new(before: &str, after: &str) -> Self {
        let text = format!("{} \u{1} {}", fold(before), fold(after));
        let words = words(&text);
        Self { text, words }
    }

    /// 言葉が文に出てくるか。英数字は、別の語の一部なら数えない
    fn contains(&self, term: &str) -> bool {
        let term = fold(term.trim());
        if term.is_empty() {
            return false;
        }
        let edge = |c: Option<char>, t: Option<char>| {
            let (Some(c), Some(t)) = (c, t) else {
                return true;
            };
            !(t.is_ascii_digit() && c.is_ascii_digit()
                || t.is_ascii_alphabetic() && c.is_ascii_alphanumeric()
                || t.is_ascii_digit() && c.is_ascii_alphabetic())
        };
        // 1 文字だけの漢字やかなは、別の語の一部であることが多い
        if term.chars().count() == 1 && !term.is_ascii() {
            return false;
        }
        self.text.match_indices(&term).any(|(at, _)| {
            edge(self.text[..at].chars().next_back(), term.chars().next())
                && edge(
                    self.text[at + term.len()..].chars().next(),
                    term.chars().next_back(),
                )
        })
    }

    fn has_month(&self, month: u32) -> bool {
        self.contains(&format!("{month}月"))
            || self.words.iter().any(|w| {
                let name = MONTHS[month as usize - 1];
                w == name || (w.len() == 3 && name.starts_with(w.as_str()) && w != "may")
            })
    }

    /// 列や表の名前が、文に部分的にでも出てくるか (「売上金額」と「売上は」など)
    fn suggests(&self, name: &str) -> bool {
        if self.contains(name) {
            return true;
        }
        words(&fold(name)).iter().any(|w| {
            if w.is_ascii() {
                w.len() >= 3 && self.words.iter().any(|t| stem(t) == stem(w))
            } else {
                let chars: Vec<char> = w.chars().collect();
                chars.windows(2).any(|pair| {
                    !pair.iter().any(|c| is_hiragana(*c))
                        && self.text.contains(&pair.iter().collect::<String>())
                })
            }
        })
    }
}

fn is_hiragana(c: char) -> bool {
    ('ぁ'..='ん').contains(&c)
}

fn stem(word: &str) -> &str {
    word.strip_suffix('s').unwrap_or(word)
}

/// 英数字の並びと、それ以外の文字の並びに分ける
fn words(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut kind = 0;
    for c in text.chars() {
        let k = if c.is_ascii_alphanumeric() {
            1
        } else if c.is_alphanumeric() || c == 'ー' {
            2
        } else {
            0
        };
        if k != 0 && k == kind {
            if let Some(last) = out.last_mut() {
                last.push(c);
            }
        } else if k != 0 {
            out.push(c.to_string());
        }
        kind = k;
    }
    out
}

// ─── 表 ───────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Null,
    Number(f64),
    Text(String),
}

pub struct Column {
    pub name: String,
    pub cells: Vec<Cell>,
}

pub struct Table {
    pub name: String,
    pub rows: usize,
    pub columns: Vec<Column>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Test {
    Text(String),
    Number(f64),
    /// 日付の列の、先頭の一致 ("2026-11-" など)
    Prefix(String),
}

struct Label {
    test: Test,
    mentioned: bool,
}

struct Dim {
    column: usize,
    labels: Vec<Label>,
    /// 行ごとの labels の番号。u32::MAX は空
    codes: Vec<u32>,
    mentions: usize,
}

const NONE: u32 = u32::MAX;

/// "2026-11-03" "2026/1/5 10:00" を、年までと月までの先頭部分にする
fn date_prefixes(text: &str) -> Option<(&str, &str, u32)> {
    let sep = text
        .as_bytes()
        .get(4)
        .filter(|b| matches!(b, b'-' | b'/'))?;
    if !text.as_bytes()[..4].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let len = text[5..].find(*sep as char)?;
    let month: u32 = text[5..5 + len].parse().ok()?;
    let day = text.as_bytes().get(6 + len)?;
    ((1..=12).contains(&month) && day.is_ascii_digit())
        .then(|| (&text[..5], &text[..6 + len], month))
}

fn build_dims(table: &Table, context: &Context) -> Vec<Dim> {
    let mut dims = Vec::new();
    for (column, col) in table.columns.iter().enumerate() {
        let texts = col
            .cells
            .iter()
            .filter(|c| matches!(c, Cell::Text(_)))
            .count();
        let is_text = texts > 0;
        let is_date = is_text
            && col.cells.iter().all(|c| match c {
                Cell::Text(t) => date_prefixes(t).is_some(),
                Cell::Null => true,
                Cell::Number(_) => false,
            });
        let max = if is_text {
            MAX_LABELS
        } else {
            MAX_NUMBER_LABELS
        };
        dims.extend(build_dim(
            col,
            column,
            max,
            |cell| match cell {
                Cell::Null => None,
                Cell::Text(t) => Some(Test::Text(t.clone())),
                Cell::Number(n) => (n.fract() == 0.0).then_some(Test::Number(*n)),
            },
            |test| match test {
                Test::Text(t) if is_date => {
                    let day = t.split([' ', 'T']).next().unwrap_or(t);
                    context.contains(day) || mentions_day(context, day)
                }
                Test::Text(t) => context.contains(t),
                // 1 桁の数は、文のほかの数字と区別できないので手がかりにしない
                Test::Number(n) => n.abs() >= 10.0 && context.contains(&n.to_string()),
                Test::Prefix(_) => false,
            },
        ));
        if is_date {
            for monthly in [false, true] {
                dims.extend(build_dim(
                    col,
                    column,
                    MAX_LABELS,
                    |cell| match cell {
                        Cell::Text(t) => date_prefixes(t).map(|(year, month, _)| {
                            Test::Prefix(if monthly { month } else { year }.to_string())
                        }),
                        _ => None,
                    },
                    |test| match test {
                        Test::Prefix(p) if monthly => date_prefixes(&format!("{p}1"))
                            .is_some_and(|(_, _, month)| context.has_month(month)),
                        Test::Prefix(p) => context.contains(&p[..4]),
                        _ => false,
                    },
                ));
            }
        }
    }
    dims
}

fn mentions_day(context: &Context, day: &str) -> bool {
    let mut parts = day.split(['-', '/']).skip(1).map(str::parse::<u32>);
    match (parts.next(), parts.next()) {
        (Some(Ok(month)), Some(Ok(day))) => {
            context.contains(&format!("{month}月{day}日"))
                || context.contains(&format!("{month}/{day}"))
        }
        _ => false,
    }
}

fn build_dim(
    col: &Column,
    column: usize,
    max: usize,
    test_of: impl Fn(&Cell) -> Option<Test>,
    mentioned: impl Fn(&Test) -> bool,
) -> Option<Dim> {
    #[derive(Hash, PartialEq, Eq)]
    enum Key {
        Text(String),
        Number(u64),
    }
    let mut seen: HashMap<Key, u32> = HashMap::new();
    let mut labels = Vec::new();
    let mut codes = Vec::with_capacity(col.cells.len());
    for cell in &col.cells {
        let Some(test) = test_of(cell) else {
            if matches!(cell, Cell::Number(_)) {
                // 小数の列は、条件には使わない
                return None;
            }
            codes.push(NONE);
            continue;
        };
        let key = match &test {
            Test::Text(t) | Test::Prefix(t) => Key::Text(t.clone()),
            Test::Number(n) => Key::Number(n.to_bits()),
        };
        let code = *seen.entry(key).or_insert_with(|| {
            labels.push(test);
            labels.len() as u32 - 1
        });
        if labels.len() > max {
            return None;
        }
        codes.push(code);
    }
    if labels.is_empty() || (labels.len() == 1 && !codes.contains(&NONE)) {
        return None;
    }
    let labels: Vec<Label> = labels
        .into_iter()
        .map(|test| Label {
            mentioned: mentioned(&test),
            test,
        })
        .collect();
    let mentions = labels.iter().filter(|l| l.mentioned).count();
    Some(Dim {
        column,
        labels,
        codes,
        mentions,
    })
}

struct Measure {
    column: usize,
    values: Vec<f64>,
    cost: f64,
}

fn build_measures(table: &Table, context: &Context) -> Vec<Measure> {
    let mut out: Vec<Measure> = table
        .columns
        .iter()
        .enumerate()
        .filter_map(|(column, col)| {
            let numbers = col
                .cells
                .iter()
                .filter(|c| matches!(c, Cell::Number(_)))
                .count();
            let texts = col.cells.iter().any(|c| matches!(c, Cell::Text(_)));
            if numbers == 0 || texts {
                return None;
            }
            let values = col
                .cells
                .iter()
                .map(|c| {
                    if let Cell::Number(n) = c {
                        *n
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            Some(Measure {
                column,
                values,
                cost: if is_code_name(&col.name) { 4.0 } else { 0.0 },
            })
        })
        .collect();
    let named: Vec<bool> = out
        .iter()
        .map(|m| context.suggests(&table.columns[m.column].name))
        .collect();
    let any = named.iter().any(|n| *n);
    let ln = (out.len() as f64 + 1.0).ln();
    for (m, named) in out.iter_mut().zip(named) {
        m.cost += match (named, any) {
            (true, _) => 0.0,
            // 文に別の列の名前があるなら、この列ではなさそう
            (false, true) => ln + 2.0,
            (false, false) => ln,
        };
    }
    out
}

/// 足しても意味のない番号や年の列
fn is_code_name(name: &str) -> bool {
    let name = fold(name);
    ["番号", "コード", "郵便", "電話", "年", "月", "日"]
        .iter()
        .any(|w| name.ends_with(w))
        || words(&name).iter().any(|w| {
            [
                "id", "no", "code", "year", "month", "day", "zip", "index", "rownames",
            ]
            .contains(&w.as_str())
        })
        || name.ends_with("_id")
        || name.is_empty()
}

// ─── 候補 ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Condition {
    pub column: usize,
    pub test: Test,
    /// 前後の文に出てくる
    pub mentioned: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    /// None なら件数、Some なら合計する列
    pub sum: Option<usize>,
    pub conditions: Vec<Condition>,
    pub value: f64,
    pub rows: usize,
    pub rounding: Rounding,
    /// 小さいほど確からしい
    pub cost: f64,
    /// 同じ行を集めた候補を見分けるための印
    pub row_set: u64,
}

struct Groups {
    rows: Vec<u32>,
    sets: Vec<u64>,
    /// 列ごとの合計。値が 1 つも無いグループは NaN
    sums: Vec<Vec<f64>>,
}

fn row_mark(row: usize) -> u64 {
    // splitmix64
    let mut z = (row as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn aggregate(
    rows: usize,
    n: usize,
    measures: &[Measure],
    code: impl Fn(usize) -> Option<usize>,
) -> Groups {
    let codes: Vec<u32> = (0..rows)
        .map(|r| code(r).map_or(NONE, |c| c as u32))
        .collect();
    let mut g = Groups {
        rows: vec![0; n],
        sets: vec![0; n],
        sums: Vec::new(),
    };
    for (r, c) in codes.iter().enumerate() {
        if *c != NONE {
            g.rows[*c as usize] += 1;
            g.sets[*c as usize] = g.sets[*c as usize].wrapping_add(row_mark(r));
        }
    }
    for m in measures {
        let mut sums = vec![f64::NAN; n];
        for (c, v) in codes.iter().zip(&m.values) {
            if *c != NONE && !v.is_nan() {
                let s = &mut sums[*c as usize];
                *s = if s.is_nan() { *v } else { *s + v };
            }
        }
        g.sums.push(sums);
    }
    g
}

/// 表から候補を探す。keep_going が false を返したら None
pub fn trace(
    table: &Table,
    target: &Target,
    context: &Context,
    keep_going: impl Fn() -> bool,
) -> Option<Vec<Candidate>> {
    let dims = build_dims(table, context);
    let measures = build_measures(table, context);
    let mentioned_dims = {
        let mut columns: Vec<usize> = dims
            .iter()
            .filter(|d| d.mentions > 0)
            .map(|d| d.column)
            .collect();
        columns.dedup();
        columns.len()
    };
    let table_cost = if context.suggests(&table.name) {
        0.0
    } else {
        0.5
    };
    let dim_ln = (dims.len() as f64).max(1.0).ln();
    let mut out: Vec<Candidate> = Vec::new();

    let mut collect = |used: &[&Dim], groups: &Groups, label: &dyn Fn(usize, usize) -> usize| {
        for g in 0..groups.rows.len() {
            if groups.rows[g] == 0 {
                continue;
            }
            let count = (
                groups.rows[g] as f64,
                None,
                match target.unit {
                    Some(Unit::Count) => 0.0,
                    Some(Unit::Money) => 6.0,
                    None => (measures.len() as f64 + 1.0).ln(),
                },
            );
            let sums = measures.iter().zip(&groups.sums).map(|(m, s)| {
                let unit = if target.unit == Some(Unit::Count) {
                    1.0
                } else {
                    0.0
                };
                (s[g], Some(m.column), m.cost + unit)
            });
            for (value, sum, measure_cost) in std::iter::once(count).chain(sums) {
                let Some(rounding) = matches(target, value) else {
                    continue;
                };
                let mut cost = table_cost
                    + measure_cost
                    + match rounding {
                        Rounding::Exact | Rounding::Nearest => 0.0,
                        Rounding::Down => 1.5,
                        Rounding::Up => 3.0,
                    };
                let mut explained = 0;
                let conditions: Vec<Condition> = used
                    .iter()
                    .enumerate()
                    .map(|(i, dim)| {
                        let l = &dim.labels[label(g, i)];
                        if l.mentioned {
                            explained += 1;
                            cost += 0.3 + (dim.mentions as f64).ln();
                        } else {
                            cost += 1.0 + dim_ln + (dim.labels.len() as f64).ln();
                        }
                        Condition {
                            column: dim.column,
                            test: l.test.clone(),
                            mentioned: l.mentioned,
                        }
                    })
                    .collect();
                // 文に出てくる条件を使っていないなら、その分だけ疑わしい
                cost += 1.5 * mentioned_dims.saturating_sub(explained) as f64;
                out.push(Candidate {
                    sum,
                    conditions,
                    value,
                    rows: groups.rows[g] as usize,
                    rounding,
                    cost,
                    row_set: groups.sets[g],
                });
            }
        }
        if out.len() > MAX_KEPT {
            out.sort_by(|a, b| a.cost.total_cmp(&b.cost));
            out.truncate(MAX_KEPT / 2);
        }
    };

    collect(
        &[],
        &aggregate(table.rows, 1, &measures, |_| Some(0)),
        &|_, _| 0,
    );
    for dim in &dims {
        if !keep_going() {
            return None;
        }
        let groups = aggregate(table.rows, dim.labels.len(), &measures, |r| {
            (dim.codes[r] != NONE).then_some(dim.codes[r] as usize)
        });
        collect(&[dim], &groups, &|g, _| g);
    }

    let mut pairs: Vec<(&Dim, &Dim)> = Vec::new();
    for (i, a) in dims.iter().enumerate() {
        for b in &dims[i + 1..] {
            let size = a.labels.len() * b.labels.len();
            // 同じ列どうし (年と月など) は、条件 1 つで表せる
            if a.column != b.column && size <= MAX_PAIR_GROUPS {
                pairs.push((a, b));
            }
        }
    }
    // 手がかりのある組から調べ、上限に達したら残りは諦める
    pairs.sort_by_key(|(a, b)| {
        (
            std::cmp::Reverse(usize::from(a.mentions > 0) + usize::from(b.mentions > 0)),
            a.labels.len() * b.labels.len(),
        )
    });
    let mut budget = MAX_PAIR_ROWS / (measures.len() + 2);
    for (a, b) in pairs {
        if !keep_going() {
            return None;
        }
        let Some(rest) = budget.checked_sub(table.rows) else {
            break;
        };
        budget = rest;
        let width = b.labels.len();
        let groups = aggregate(table.rows, a.labels.len() * width, &measures, |r| {
            (a.codes[r] != NONE && b.codes[r] != NONE)
                .then(|| a.codes[r] as usize * width + b.codes[r] as usize)
        });
        collect(&[a, b], &groups, &|g, i| {
            if i == 0 {
                g / width
            } else {
                g % width
            }
        });
    }

    out.sort_by(|a, b| a.cost.total_cmp(&b.cost));
    // 同じ行を別の条件で選んだだけの候補は、最も確からしい 1 つにまとめる
    let mut seen = std::collections::HashSet::new();
    out.retain(|c| seen.insert((c.sum, c.row_set)));
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(text: &str) -> (f64, f64) {
        let t = parse_target(text).unwrap();
        (t.value, t.step)
    }

    #[test]
    fn reads_numbers_as_written_in_reports() {
        assert_eq!(target("1,284 万円"), (12_840_000.0, 10_000.0));
        assert_eq!(target("1億2,345万円"), (123_450_000.0, 10_000.0));
        assert_eq!(target("３．４億円"), (340_000_000.0, 10_000_000.0));
        assert_eq!(target("5百万円"), (5_000_000.0, 1_000_000.0));
        assert_eq!(target("$3.4M"), (3_400_000.0, 100_000.0));
        assert_eq!(target("▲500"), (-500.0, 1.0));
        assert_eq!(target("約 13,000 人"), (13_000.0, 1_000.0));
        assert_eq!(target("売上 1,284."), (1284.0, 1.0));
        assert_eq!(parse_target("¥500").unwrap().unit, Some(Unit::Money));
        assert_eq!(parse_target("500件").unwrap().unit, Some(Unit::Count));
    }

    #[test]
    fn refuses_what_it_cannot_trace() {
        for text in ["", "合計", "12.3%", "3割", "0 件", "100 と 200"] {
            assert!(parse_target(text).is_err(), "{text}");
        }
    }

    #[test]
    fn matches_only_within_the_written_precision() {
        let t = parse_target("1,284万").unwrap();
        assert_eq!(matches(&t, 12_840_000.0), Some(Rounding::Exact));
        assert_eq!(matches(&t, 12_843_100.0), Some(Rounding::Nearest));
        assert_eq!(matches(&t, 12_848_000.0), Some(Rounding::Down));
        assert_eq!(matches(&t, 12_832_000.0), Some(Rounding::Up));
        assert_eq!(matches(&t, 12_850_000.0), None);
        assert_eq!(matches(&t, -12_840_000.0), None);
        // 0.1 を足し続けた誤差があっても、一致とみなす
        let sum: f64 = (0..30).map(|_| 0.1).sum();
        assert_eq!(
            matches(&parse_target("3").unwrap(), sum),
            Some(Rounding::Exact)
        );
    }

    #[test]
    fn words_match_only_as_whole_words() {
        let context = Context::new("2026年11月、Southeast 地区の東京都は", "");
        assert!(context.contains("東京"));
        assert!(context.contains("southeast"));
        assert!(!context.contains("south"));
        assert!(!context.contains("202"));
        assert!(context.has_month(11));
        assert!(!context.has_month(1));
        // PDF から取り出した、部首の文字の「月」と「大」
        let radicals = Context::new("11\u{2F49}の\u{2F24}阪は", "");
        assert!(radicals.has_month(11) && radicals.contains("大阪"));
        assert!(Context::new("in Nov the", "").has_month(11));
    }
}
