import { tryParseEntireNumber } from "./compareCellValues";

export type ChartKind = "line" | "bar";

/** グラフの元になる表。null と空の文字は、値が無いものとして扱う */
export interface ChartTable {
  columns: string[];
  rows: (string | null)[][];
  /** 書式の付いた文字から数値を読めないとき (Excel) に、元の数値を返す */
  numberAt?: (row: number, col: number) => number | null;
}

export interface ChartSettings {
  kind: ChartKind;
  /** 横軸の列。null なら行の順 */
  x: number | null;
  /** 縦軸の列。選んだ順。by があれば先頭だけを使う */
  ys: number[];
  /** この列の値ごとに、線や棒を分ける。分けないなら null */
  by: number | null;
}

/** 色を見分けられる数まで */
export const MAX_SERIES = 8;
/** 列の型は、先頭のこの行数だけで決める */
const SAMPLE_ROWS = 1000;

const isBlank = (value: string | null | undefined) => value === null || value === undefined || value.trim() === "";
/** 0600001 のような番号は、数値として描かない */
const isCode = (value: string) => /^[-+]?0\d/.test(value.trim());

function numberOf(table: ChartTable, row: number, col: number): number | null {
  const text = table.rows[row][col];
  if (isBlank(text)) return null;
  return table.numberAt?.(row, col) ?? tryParseEntireNumber(text!);
}

const DATE = /^(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2})日?)?月?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** "2026-11-03"、"2026/11/3"、"2026-11"、"2026年11月3日"、時刻付きを読む。書かれた数字のまま比べ、時差は見ない */
export function parseDate(text: string): number | null {
  const m = DATE.exec(text.trim());
  if (!m) return null;
  const [y, month, day, h, min, s] = m.slice(1).map((part) => (part === undefined ? undefined : Number(part)));
  const time = Date.UTC(y!, month! - 1, day ?? 1, h ?? 0, min ?? 0, s ?? 0);
  // 13 月や 2 月 30 日を、次の月に繰り越さない
  const back = new Date(time);
  return back.getUTCMonth() === month! - 1 && back.getUTCDate() === (day ?? 1) ? time : null;
}

type ColumnKind = "number" | "date" | "text" | "empty";

/** グラフの軸に使うための、列の型。数値の列に混ざった文字は 20 件に 1 件まで見逃す */
export function columnKinds(table: ChartTable): ColumnKind[] {
  const sample = Math.min(table.rows.length, SAMPLE_ROWS);
  return table.columns.map((_, col) => {
    let filled = 0, numbers = 0, dates = 0;
    for (let row = 0; row < sample; row++) {
      const text = table.rows[row][col];
      if (isBlank(text)) continue;
      filled++;
      if (isCode(text!)) return "text";
      if (numberOf(table, row, col) !== null) numbers++;
      else if (parseDate(text!) !== null) dates++;
    }
    if (filled === 0) return "empty";
    if (dates === filled) return "date";
    return numbers > 0 && (filled - numbers) * 20 <= filled ? "number" : "text";
  });
}

const PERIOD = /^(年|月|日|週|時|年度|年月|日付|曜日|year|month|week|day|hour|date)$/i;
const ID = /(^|[_\s-])(id|no|code)\.?$|(番号|コード|ID)$/i;

/** 列の型と名前から、はじめに見せる軸を選ぶ */
export function suggestChart(table: ChartTable): ChartSettings {
  const kinds = columnKinds(table);
  const all = table.columns.map((_, i) => i);
  const numbers = all.filter((i) => kinds[i] === "number");
  const x =
    all.find((i) => kinds[i] === "date") ??
    (numbers.length > 1 ? numbers.find((i) => PERIOD.test(table.columns[i].trim())) : undefined) ??
    all.find((i) => kinds[i] === "text") ??
    (numbers.length > 1 ? numbers[0] : null);
  const rest = numbers.filter((i) => i !== x);
  const y = rest.find((i) => !ID.test(table.columns[i].trim())) ?? rest[0];
  return {
    kind: naturalKind(x === null ? undefined : kinds[x]), x, ys: y === undefined ? [] : [y],
    by: x === null || y === undefined ? null : suggestGroup(table, kinds, x),
  };
}

/** 横軸の値が繰り返すとき (月と店ごとの売上など) に、線を分ければ重ならなくなる列 */
function suggestGroup(table: ChartTable, kinds: ColumnKind[], x: number): number | null {
  const rows = table.rows.slice(0, SAMPLE_ROWS);
  const kindsOf = (...cols: number[]) => new Set(rows.map((cells) => JSON.stringify(cols.map((c) => cells[c])))).size;
  if (kindsOf(x) === rows.length) return null;
  const found = kinds.findIndex((kind, i) =>
    i !== x && kind === "text" && kindsOf(i) <= MAX_SERIES && kindsOf(x, i) === rows.length);
  return found === -1 ? null : found;
}

/** 横軸が続いた量なら折れ線、区分なら棒 */
export const naturalKind = (x: ColumnKind | undefined): ChartKind => (x === "text" || x === "empty" ? "bar" : "line");

export interface ChartSeries {
  name: string;
  /** 値が無ければ null */
  values: (number | null)[];
  /** 表に書かれているままの値 */
  texts: string[];
}

export interface Chart {
  kind: ChartKind;
  /** at は横の位置に使う値。text なら左からの順番 */
  xKind: "number" | "date" | "text";
  points: { at: number; label: string }[];
  series: ChartSeries[];
  /** 同じ横軸の値が、2 行以上ある。線を分けているときは、同じ線の中に 2 行以上ある */
  repeated: boolean;
  /** 分けた線が多すぎて、描かなかった数 */
  hiddenSeries: number;
  /** 縦軸の値が無い数と、数値でない数 */
  blank: number;
  odd: number;
  /** 横軸の値が無いか読めないため、描けない行の数 */
  dropped: number;
}

export function buildChart(table: ChartTable, { kind, x, ys, by }: ChartSettings): Chart {
  const xColumn = x === null ? "number" : columnKinds(table)[x];
  // 棒は、1 行を 1 か所に並べる
  const xKind = kind === "line" && (xColumn === "number" || xColumn === "date") ? xColumn : "text";
  let points = table.rows.map((cells, row) => {
    const label = x === null ? String(row + 1) : (cells[x] ?? "").trim();
    const at = xKind === "text" ? row : x === null ? row + 1 : xKind === "date" ? parseDate(label) : numberOf(table, row, x);
    return { row, label, at };
  });
  const before = points.length;
  points = points.filter((p) => p.at !== null);
  if (xKind !== "text") points.sort((a, b) => a.at! - b.at!);
  let blank = 0, odd = 0;
  const nameOf = (col: number) => table.columns[col].trim() || `${col + 1} 列目`;
  if (by !== null && ys.length > 0) {
    const y = ys[0];
    const names = [...new Set(points.map(({ row }) => (table.rows[row][by] ?? "").trim()))];
    const series: ChartSeries[] = names.slice(0, MAX_SERIES).map((name) => ({ name: name || "（空）", values: [], texts: [] }));
    const places = new Map<string | number, number>();
    const merged: Chart["points"] = [];
    let repeated = false;
    for (const { row, label, at } of points) {
      const s = names.indexOf((table.rows[row][by] ?? "").trim());
      if (s >= MAX_SERIES) continue;
      const key = xKind === "text" ? label : at!;
      let i = places.get(key);
      if (i === undefined) {
        places.set(key, (i = merged.length));
        merged.push({ at: xKind === "text" ? i : at!, label });
        for (const one of series) {
          one.values.push(null);
          one.texts.push("");
        }
      }
      if (series[s].texts[i] !== "") {
        repeated = true;
        continue;
      }
      series[s].values[i] = numberOf(table, row, y);
      series[s].texts[i] = table.rows[row][y] ?? "";
    }
    for (const { values, texts } of series) {
      values.forEach((n, i) => {
        if (n !== null) return;
        if (isBlank(texts[i])) blank++;
        else odd++;
      });
    }
    return {
      kind, xKind, series, points: merged, repeated, blank, odd,
      hiddenSeries: names.length - series.length, dropped: before - points.length,
    };
  }
  const series = ys.map((col) => {
    const values = points.map(({ row }) => {
      const n = numberOf(table, row, col);
      if (n === null) {
        if (isBlank(table.rows[row][col])) blank++;
        else odd++;
      }
      return n;
    });
    return { name: nameOf(col), values, texts: points.map(({ row }) => table.rows[row][col] ?? "") };
  });
  return {
    kind, xKind, series, blank, odd, hiddenSeries: 0,
    points: points.map(({ at, label }) => ({ at: at!, label })),
    repeated: new Set(points.map((p) => p.label)).size < points.length,
    dropped: before - points.length,
  };
}

/** 1、2、5 の刻みで、min と max を含む目盛り */
export function niceTicks(min: number, max: number, most: number): number[] {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    return niceTicks(min - pad, max + pad, most);
  }
  const rough = (max - min) / Math.max(most, 1);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((s) => s >= rough * 0.999) ?? 10 * power;
  const first = Math.floor(min / step + 1e-9);
  const last = Math.ceil(max / step - 1e-9);
  // 0.1 + 0.2 のような端数を出さない
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toFixed(Math.min(digits, 100))));
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const TIME_STEPS = [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 60, 120, 240, 600, 1200];

/** 範囲の中にある、切りのよい日時 */
export function dateTicks(min: number, max: number, most: number): { at: number; label: string }[] {
  const iso = (t: number) => new Date(t).toISOString();
  const step = TIME_STEPS.find((s) => (max - min) / s <= most);
  if (step !== undefined) {
    const ticks = [];
    for (let at = Math.ceil(min / step) * step; at <= max; at += step) {
      ticks.push({ at, label: step >= DAY ? iso(at).slice(0, 10) : iso(at).slice(5, 16).replace("T", " ") });
    }
    return ticks;
  }
  const monthOf = (t: number) => new Date(t).getUTCFullYear() * 12 + new Date(t).getUTCMonth();
  const span = monthOf(max) - monthOf(min);
  const months = MONTH_STEPS.find((s) => span / s <= most) ?? Math.ceil(span / most / 1200) * 1200;
  const ticks = [];
  for (let m = Math.ceil(monthOf(min) / months) * months; m <= monthOf(max); m += months) {
    const at = Date.UTC(Math.floor(m / 12), m % 12);
    if (at >= min && at <= max) ticks.push({ at, label: iso(at).slice(0, months >= 12 ? 4 : 7) });
  }
  return ticks;
}
