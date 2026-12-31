import { useCsvStore, type SelectedCell } from "../stores/csvStore";
import type { Tab } from "../stores/tabStore";
import { useXlsxStore } from "../stores/xlsxStore";
import { columnLetter } from "./columnLetter";
import type { Passage } from "./passage";
import type { Redactor } from "./redact";
import { findHeaderRow } from "./rowFormats";
import { xlsxHeaders, xlsxView } from "./xlsxView";

/** 広い範囲を選んだときに、控える行と列の上限 */
export const MAX_CELL_ROWS = 20;
export const MAX_CELL_COLS = 50;
/** 行を探し直すために控える列の上限 */
const MAX_ANCHOR_COLS = 200;

/** 表のコメントの場所。行番号は、左端に出ているもの (1 始まり)。CSV では見出しを数えない */
export interface CellsPlace {
  kind: "cells";
  /** Excel のシート。CSV と TSV では null */
  sheet: string | null;
  /** 選んだ行。多ければ先頭の MAX_CELL_ROWS 行だけ */
  rows: number[];
  totalRows: number;
  /** 選んだ列の位置 (0 始まり) と名前。多ければ先頭の MAX_CELL_COLS 列だけ */
  cols: number[];
  columns: string[];
  totalCols: number;
  /** 行のすべての列を選んだ */
  whole: boolean;
  /** rows と cols の順に並べた値 */
  values: string[][];
  /** Excel で、表の左上がシートの何行目の何列目か (0 始まり) */
  start: [row: number, col: number];
}

/** 行を探し直すために控えておくもの (src-tauri/src/locate_commands.rs の RowAnchor)。行の位置は 0 始まり */
export interface RowAnchor {
  sheet: string | null;
  cols: number[];
  names: string[];
  /** cols のうち、コメントを付けた列が何番目か */
  marked: number[];
  rows: [row: number, cells: string[]][];
}

export interface CellRange {
  first: number;
  last: number;
  left: number;
  right: number;
}

export function rangeOf(anchor: SelectedCell, focus: SelectedCell | null): CellRange {
  const to = focus ?? anchor;
  return {
    first: Math.min(anchor.row, to.row),
    last: Math.max(anchor.row, to.row),
    left: Math.min(anchor.col, to.col),
    right: Math.max(anchor.col, to.col),
  };
}

/** CsvViewer で見せている表 */
export const isCsvTab = ({ format }: Pick<Tab, "format">) => format === "csv" || format === "tsv";

export interface ShownTable {
  /** Excel のシートか、SQLite の表 */
  sheet: string | null;
  names: string[];
  rowAt: (index: number) => string[] | undefined;
  rowNumberAt: (index: number) => number;
  selection: CellRange | null;
  /** 画面に出している行の数 */
  rowCount: number;
  start: [row: number, col: number];
}

/** 表のタブが今出している行と列。表でないか、まだ読み込んでいなければ null */
export function shownTable(tab: Pick<Tab, "id" | "format">): ShownTable | null {
  if (isCsvTab(tab)) {
    const state = useCsvStore.getState().tabs[tab.id];
    if (!state?.data) return null;
    const { sortedRows, filteredRows, data } = state;
    const rows = sortedRows ?? filteredRows ?? data.rows;
    const source = sortedRows ? state.sortedSourceRows : filteredRows ? state.filteredSourceRows : null;
    return {
      sheet: null,
      names: data.headers,
      rowAt: (i) => rows[i],
      rowNumberAt: (i) => (source?.[i] ?? i) + 1,
      selection: state.selectedAnchor && rangeOf(state.selectedAnchor, state.selectedFocus),
      rowCount: sortedRows || filteredRows ? rows.length : data.meta.total_rows,
      start: [0, 0],
    };
  }
  if (tab.format === "xlsx") {
    const state = useXlsxStore.getState().tabs[tab.id];
    const sheet = state?.sheetData;
    if (!sheet) return null;
    const { rows, rowNumbers } = xlsxView(sheet, state.filters, state.sort);
    const header = findHeaderRow(sheet.rows, sheet.freeze_pane.rows);
    return {
      sheet: sheet.name,
      names: xlsxHeaders(sheet).map((letter, c) => (header && sheet.rows[header - 1][c]?.value.trim()) || letter),
      rowAt: (i) => rows[i]?.map((cell) => cell.value),
      rowNumberAt: (i) => rowNumbers[i],
      selection: state.selectedAnchor && rangeOf(state.selectedAnchor, state.selectedFocus),
      rowCount: rows.length,
      start: sheet.start ?? [0, 0],
    };
  }
  if (tab.format === "sqlite") return shownSqlite.get(tab.id) ?? null;
  return null;
}

/** SQLite の表は画面の部品が行を持っているので、出している間だけここに置いてもらう */
const shownSqlite = new Map<string, ShownTable>();

/** 戻り値を呼ぶと取り下げる */
export function showSqliteTable(tabId: string, table: ShownTable): () => void {
  shownSqlite.set(tabId, table);
  return () => {
    if (shownSqlite.get(tabId) === table) shownSqlite.delete(tabId);
  };
}

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ");

/** 引用として見せる文 */
export function cellsQuote({ columns, values, totalRows, totalCols }: CellsPlace): string {
  if (values.length === 1 && columns.length === 1) return `${columns[0]}: ${values[0][0]}`;
  const more = totalCols > columns.length ? ` | …（全 ${totalCols} 列）` : "";
  const line = (cells: string[]) => cells.map(oneLine).join(" | ") + more;
  const rows = [columns, ...values].map(line);
  if (totalRows > values.length) rows.push(`…（全 ${totalRows.toLocaleString()} 行）`);
  return rows.join("\n");
}

/** 選んだセルか、range のセル。何も選んでいないか、まだ読み込んでいない行なら null */
export function pickCells(tab: Pick<Tab, "id" | "format" | "filePath">, range?: CellRange, maxRows = MAX_CELL_ROWS): Passage | null {
  const table = shownTable(tab);
  const chosen = range ?? table?.selection;
  if (!table || !chosen) return null;
  const last = Math.min(chosen.last, table.rowCount - 1);
  const width = table.names.length;
  const span = (from: number, to: number, max: number) =>
    Array.from({ length: Math.min(to - from + 1, max) }, (_, i) => from + i);
  const wanted = span(chosen.first, last, maxRows);
  const missing = wanted.findIndex((i) => table.rowAt(i) === undefined);
  // まだ読み込んでいない行の手前までにする。全体の行数は totalRows で分かる
  const shown = missing < 0 ? wanted : wanted.slice(0, missing);
  const rows = shown.map((i) => table.rowAt(i)!);
  if (rows.length === 0 || width === 0) return null;
  const cols = span(chosen.left, Math.min(chosen.right, width - 1), MAX_CELL_COLS);
  const rowNumbers = shown.map(table.rowNumberAt);
  const cellsAt = (wanted: number[]) => rows.map((row) => wanted.map((c) => row[c] ?? ""));
  const totalCols = Math.min(chosen.right, width - 1) - chosen.left + 1;
  const place: CellsPlace = {
    kind: "cells",
    sheet: table.sheet,
    rows: rowNumbers,
    totalRows: last - chosen.first + 1,
    cols,
    columns: cols.map((c) => table.names[c]?.trim() || columnLetter(c)),
    totalCols,
    whole: totalCols === width,
    values: cellsAt(cols),
    start: table.start,
  };
  const kept = [...new Set([...cols, ...span(0, width - 1, MAX_ANCHOR_COLS)])].sort((a, b) => a - b);
  const anchor: RowAnchor = {
    sheet: table.sheet,
    cols: kept,
    names: kept.map((c) => table.names[c] ?? ""),
    marked: cols.map((c) => kept.indexOf(c)),
    rows: cellsAt(kept).map((cells, i) => [rowNumbers[i] - 1, cells]),
  };
  return { filePath: tab.filePath, place, quote: cellsQuote(place), source: null, anchor: JSON.stringify(anchor) };
}

/** 秘密を伏せた引用。password のような名前の列は、値をすべて伏せる */
export function redactCells(place: CellsPlace, redactor: Redactor): string {
  const rows = place.values.map((row) => row.map((text) => ({ text, value: { kind: "string", text } as const })));
  const { rows: hidden } = redactor.table({ name: "", columns: place.columns, rows, headerRow: null });
  return cellsQuote({ ...place, values: hidden.map((row) => row.map((cell) => cell.text)) });
}

const isRun = (rows: number[]) => rows.every((n, i) => i === 0 || n === rows[i - 1] + 1);

/** [3, 4, 5] は「3-5」、[3, 8] は「3, 8」 */
export function rowList(rows: number[], separator = "-"): string {
  if (rows.length === 1) return `${rows[0]}`;
  if (isRun(rows)) return `${rows[0]}${separator}${rows[rows.length - 1]}`;
  return rows.length > 5 ? `${rows.slice(0, 5).join(", ")} …` : rows.join(", ");
}

/** Excel での番地 (C5:D6)。行が続いていなければ null */
export function cellAddress({ rows, cols, start, totalRows, totalCols }: CellsPlace): string | null {
  if (!isRun(rows) || totalRows > rows.length || totalCols > cols.length) return null;
  const at = (row: number, col: number) => `${columnLetter(col + start[1])}${row + start[0]}`;
  const from = at(rows[0], cols[0]);
  const to = at(rows[rows.length - 1], cols[cols.length - 1]);
  return from === to ? from : `${from}:${to}`;
}

/** 「3 行目の「金額」」。actual なら、Excel のシートでの本当の行番号にする */
export function cellsLabel(place: CellsPlace, actual = false): string {
  const { rows, totalRows, columns, totalCols, whole, start } = place;
  const shown = actual ? rows.map((n) => n + start[0]) : rows;
  const all = totalRows > rows.length ? `など ${totalRows.toLocaleString()} 行` : "";
  const names = totalCols > 3 ? `「${columns[0]}」など ${totalCols} 列` : columns.map((c) => `「${c}」`).join("");
  return `${rowList(shown, "〜")} 行目${all}${whole ? "" : `の${names}`}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isList = <T>(v: unknown, is: (item: unknown) => item is T): v is T[] => Array.isArray(v) && v.length > 0 && v.every(is);
const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isText = (v: unknown): v is string => typeof v === "string";
const isTexts = (v: unknown): v is string[] => isList(v, isText);

/** 保存しておいた場所を検査する。不正なら null */
export function parseCellsPlace(v: Record<string, unknown>): CellsPlace | null {
  const { sheet, rows, totalRows, cols, columns, totalCols, whole, values, start } = v;
  if (!isList(rows, isIndex) || !isList(cols, isIndex) || !isTexts(columns) || !isList(values, isTexts)) return null;
  if (!isIndex(totalRows) || !isIndex(totalCols) || !isList(start, isIndex) || start.length !== 2) return null;
  if (columns.length !== cols.length || values.length !== rows.length) return null;
  if (values.some((row) => row.length !== cols.length)) return null;
  return {
    kind: "cells", sheet: isText(sheet) ? sheet : null, rows, totalRows, cols, columns, totalCols,
    whole: whole === true, values, start: [start[0], start[1]],
  };
}

export function parseRowAnchor(raw: string): RowAnchor | null {
  try {
    const v: unknown = JSON.parse(raw);
    return isObject(v) && Array.isArray(v.rows) && Array.isArray(v.cols) ? (v as unknown as RowAnchor) : null;
  } catch {
    return null;
  }
}
