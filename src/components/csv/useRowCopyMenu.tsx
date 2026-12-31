import { useCallback, useState } from "react";
import type React from "react";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";
import type { SelectedCell } from "../../stores/csvStore";
import { showError, showInfo } from "../../stores/toastStore";
import { valueItems } from "../../lib/valueItems";
import { copyRedacted } from "../../lib/copyRedacted";
import { rangeOf, type CellRange } from "../../lib/cellPassage";
import { copyText } from "../../lib/clipboard";
import { formatRows, ROW_FORMATS } from "../../lib/rowFormats";
import type { CopyTable, RowFormat } from "../../lib/rowFormats";

interface RowCopyMenuOptions {
  columnCount: number;
  selectedAnchor: SelectedCell | null;
  selectedFocus: SelectedCell | null;
  onSelect: (anchor: SelectedCell, focus: SelectedCell) => void;
  /** first 行目から last 行目まで (表示順、0 始まり、両端を含む) をコピー用の表にする */
  loadTable: (first: number, last: number) => CopyTable | Promise<CopyTable>;
  /** 右クリックしたセルの値。まだ読み込んでいなければ undefined */
  valueAt: (row: number, col: number) => string | null | undefined;
  /** 表全体から、型とテーブルの定義を作る。問い合わせの結果のように、元のファイルが無ければ省く */
  onSchema?: () => void;
  /** セルにコメントを書き始める。付けられない表では省く */
  commentOn?: (range: CellRange) => void;
  /** 右クリックしたセルで絞り込む項目。まだ読み込んでいない行では空にする */
  filterItems?: (row: number, col: number) => ContextMenuItem[];
}

/** 行を右クリックしたときに、選択中の行を別の形式でコピーするメニューを出す */
export function useRowCopyMenu({
  columnCount,
  selectedAnchor,
  selectedFocus,
  onSelect,
  loadTable,
  valueAt,
  onSchema,
  commentOn,
  filterItems,
}: RowCopyMenuOptions) {
  const [menu, setMenu] = useState<{ x: number; y: number; first: number; last: number; cells: CellRange | null; filters: ContextMenuItem[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const onRowContextMenu = (row: number, e: React.MouseEvent, col?: number) => {
    let first = row;
    let last = row;
    if (selectedAnchor) {
      const focus = selectedFocus ?? selectedAnchor;
      const top = Math.min(selectedAnchor.row, focus.row);
      const bottom = Math.max(selectedAnchor.row, focus.row);
      if (row >= top && row <= bottom) {
        first = top;
        last = bottom;
      }
    }
    // コメントは、選んでいる範囲の中を押したらその範囲に、外ならそのセルに付ける
    let cells: CellRange | null = col === undefined ? null : { first: row, last: row, left: col, right: col };
    if (cells && selectedAnchor) {
      const chosen = rangeOf(selectedAnchor, selectedFocus);
      const inside = row >= chosen.first && row <= chosen.last && col! >= chosen.left && col! <= chosen.right;
      if (inside && chosen.right - chosen.left + 1 < columnCount) cells = chosen;
    }
    // コピーするのは行全体なので、選択の表示も行全体に広げる
    onSelect({ row: first, col: 0 }, { row: last, col: columnCount - 1 });
    const filters = col === undefined ? [] : [...valueItems(valueAt(row, col) ?? ""), ...(filterItems?.(row, col) ?? [])];
    setMenu({ x: e.clientX, y: e.clientY, first, last, cells, filters });
  };

  const copy = async (first: number, last: number, format: RowFormat, label: string) => {
    try {
      const table = await loadTable(first, last);
      await copyText(formatRows(table, format));
      const header = table.headerRow === null ? "" : `（列名は ${table.headerRow} 行目）`;
      showInfo(`${table.rows.length.toLocaleString()} 行を ${label}でコピーしました${header}`);
    } catch (err) {
      showError(`行のコピーに失敗しました: ${String(err)}`);
    }
  };

  const commentItems = (first: number, last: number, cells: CellRange | null): ContextMenuItem[] => {
    const count = cells ? (cells.last - cells.first + 1) * (cells.right - cells.left + 1) : 0;
    const rows = { first, last, left: 0, right: columnCount - 1 };
    return [
      ...(cells ? [{ label: count === 1 ? "このセルにコメントを付ける" : `選んだ ${count.toLocaleString()} セルにコメントを付ける`, onClick: () => commentOn?.(cells) }] : []),
      { label: `${(last - first + 1).toLocaleString()} 行にコメントを付ける`, onClick: () => commentOn?.(rows) },
      { separator: true, label: "", onClick: () => {} },
    ];
  };

  const rowCopyMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={[
        ...(commentOn ? commentItems(menu.first, menu.last, menu.cells) : []),
        ...menu.filters,
        ...(menu.filters.length > 0 ? [{ separator: true, label: "", onClick: () => {} }] : []),
        ...ROW_FORMATS.map(({ id, label }) => ({
          label: `${(menu.last - menu.first + 1).toLocaleString()} 行を ${label}でコピー`,
          onClick: () => void copy(menu.first, menu.last, id, label),
        })),
        {
          label: `${(menu.last - menu.first + 1).toLocaleString()} 行を伏せて Markdown の表でコピー`,
          onClick: () =>
            void copyRedacted(async (r) => formatRows(r.table(await loadTable(menu.first, menu.last)), "markdown")),
        },
        ...(onSchema
          ? [
              { separator: true, label: "", onClick: () => {} },
              { label: "表全体から型と CREATE TABLE を作る…", onClick: onSchema },
            ]
          : []),
      ]}
      onClose={closeMenu}
    />
  );

  return { onRowContextMenu, rowCopyMenu };
}
