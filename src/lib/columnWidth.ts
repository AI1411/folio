import { tryParseEntireNumber } from "./compareCellValues";

/** 列幅を決めるために見る行の数。先頭だけで十分に傾向がつかめる */
const SAMPLE_ROWS = 100;
/** これより列が多い表では、全列を測ると時間がかかるので既定の幅のままにする */
const MAX_COLUMNS = 1_000;
const MIN_WIDTH = 56;
/** 開いたときの幅の上限。長い文章の列が画面を占めないようにする */
const MAX_INITIAL_WIDTH = 320;
const MAX_FIT_WIDTH = 1_200;
/** 左右の余白と罫線 */
const CELL_PADDING = 18;
/** 見出しに並ぶ、並べ替えと絞り込みの印 */
const HEADER_ICONS = 36;

/** 表の文字 (10.5px) で描いたときの、おおよその幅。切れないよう少し広めに見積もる */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text.slice(0, 200)) {
    if (ch > "\u2e7f") width += 10.8;
    else if (/[MWmw%@—…]/.test(ch)) width += 9.6;
    else if (/[A-Z0-9_#&¥$+=<>~]/.test(ch)) width += 7.2;
    else if (/[ilI.,:;'|!()[\] ]/.test(ch)) width += 3.8;
    else width += 6.2;
  }
  return width;
}

function widthOf(header: string, rows: string[][], col: number, max: number): number {
  let width = textWidth(header) + HEADER_ICONS;
  for (const row of rows) {
    const text = row[col];
    if (text) width = Math.max(width, textWidth(text));
  }
  return Math.round(Math.min(Math.max(width + CELL_PADDING, MIN_WIDTH), max));
}

/** 1 列を、渡した行がすべて収まる幅にする */
export function fitColumnWidth(header: string, rows: string[][], col: number): number {
  return widthOf(header, rows, col, MAX_FIT_WIDTH);
}

export interface ColumnLayout {
  /** 列ごとの最初の幅。空なら既定の幅を使う */
  widths: number[];
  /** 数値の列。桁を比べやすいよう右に寄せる */
  numeric: boolean[];
}

function isNumericColumn(rows: string[][], col: number): boolean {
  let filled = 0;
  let numbers = 0;
  for (const row of rows) {
    const text = row[col];
    if (!text) continue;
    filled++;
    // 先頭にゼロが付くものは、郵便番号や注文番号のような文字として扱う
    if (!/^0\d/.test(text) && tryParseEntireNumber(text) !== null) numbers++;
  }
  return numbers > 0 && numbers >= filled * 0.8;
}

/** 表を開いたときの列幅と、右に寄せる列を、先頭の行から決める */
export function initialColumnLayout(headers: string[], rows: string[][]): ColumnLayout {
  if (headers.length > MAX_COLUMNS) return { widths: [], numeric: [] };
  const sample = rows.slice(0, SAMPLE_ROWS);
  return {
    widths: headers.map((h, c) => widthOf(h, sample, c, MAX_INITIAL_WIDTH)),
    numeric: headers.map((_, c) => isNumericColumn(sample, c)),
  };
}
