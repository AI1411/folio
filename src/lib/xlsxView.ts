import type { ChartTable } from "./chart";
import type { FilterCondition, XlsxCell, XlsxSheetData } from "../types";
import { columnLetter } from "./columnLetter";
import { compareForSort } from "./compareCellValues";
import { findHeaderRow } from "./rowFormats";

function sortKey(cell: XlsxCell | undefined): string {
  if (!cell) return "";
  return cell.cell_type === "number" || cell.cell_type === "integer" ? cell.raw : cell.value;
}

function matchesFilter(value: string, cond: FilterCondition): boolean {
  switch (cond.filter_type) {
    case "exact": return value === cond.value;
    case "not_equal": return value !== cond.value;
    case "empty": return value.trim() === "";
    case "not_empty": return value.trim() !== "";
    case "contains": return value.includes(cond.value);
    case "starts_with": return value.startsWith(cond.value);
    case "regex": try { return new RegExp(cond.value).test(value); } catch { return false; }
    case "gt": return parseFloat(value) > parseFloat(cond.value);
    case "lt": return parseFloat(value) < parseFloat(cond.value);
    case "gte": return parseFloat(value) >= parseFloat(cond.value);
    case "lte": return parseFloat(value) <= parseFloat(cond.value);
    case "eq_num": return Math.abs(parseFloat(value) - parseFloat(cond.value)) < Number.EPSILON;
    default: return false;
  }
}

/** 表示する列の見出し (A、B、C…) */
export function xlsxHeaders(sheet: XlsxSheetData | null | undefined): string[] {
  return Array.from({ length: sheet?.loaded_cols ?? sheet?.total_cols ?? 0 }, (_, i) => columnLetter(i));
}

/** 見出しの行に書かれた列の名前。無い列は A、B、C… */
export function xlsxColumnNames(sheet: XlsxSheetData): string[] {
  const header = findHeaderRow(sheet.rows, sheet.freeze_pane.rows);
  return xlsxHeaders(sheet).map((letter, c) => (header && sheet.rows[header - 1][c]?.value.trim()) || letter);
}

export interface XlsxView {
  /** 固定行より下の、画面に出す順の行 */
  rows: XlsxCell[][];
  /** 各行の、左端に出す行番号 (1 始まり) */
  rowNumbers: number[];
}

/** 固定行より下の行を絞り込み・並べ替えし、各行の元の行番号も一緒に運ぶ */
export function xlsxView(
  sheet: XlsxSheetData | null | undefined,
  filters: FilterCondition[],
  sort: { columnIndex: number; direction: "asc" | "desc" | null } | null | undefined
): XlsxView {
  if (!sheet) return { rows: [], rowNumbers: [] };
  const headers = xlsxHeaders(sheet);
  const frozen = sheet.freeze_pane.rows;
  let rows = sheet.rows.slice(frozen).map((cells, i) => ({ cells, rowNumber: frozen + i + 1 }));
  if (filters.length > 0) {
    rows = rows.filter(({ cells }) =>
      filters.every((cond) => {
        const col = headers.indexOf(cond.column);
        return col !== -1 && matchesFilter(cells[col]?.value ?? "", cond);
      })
    );
  }
  if (sort) {
    const order = sort.direction === "asc" ? "asc" : "desc";
    const col = sort.columnIndex;
    rows.sort((a, b) => compareForSort(sortKey(a.cells[col]), sortKey(b.cells[col]), order));
  }
  return { rows: rows.map((r) => r.cells), rowNumbers: rows.map((r) => r.rowNumber) };
}

/** 画面に出している順の行を、グラフにする表に直す。見出しの行は除く */
export function xlsxChartTable(sheet: XlsxSheetData, view: XlsxView): ChartTable {
  const header = findHeaderRow(sheet.rows, sheet.freeze_pane.rows);
  const rows = view.rows.filter((_, i) => view.rowNumbers[i] !== header);
  return {
    columns: xlsxColumnNames(sheet),
    rows: rows.map((cells) => cells.map((cell) => cell.value)),
    // "1.2万" のような書式でも、元の値で描く
    numberAt: (row, col) => {
      const cell = rows[row][col];
      if (cell?.cell_type !== "number" && cell?.cell_type !== "integer") return null;
      const n = Number(cell.raw);
      return Number.isFinite(n) ? n : null;
    },
  };
}
