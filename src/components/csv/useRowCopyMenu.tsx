import { useCallback, useState } from "react";
import type React from "react";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";
import type { SelectedCell } from "../../stores/csvStore";
import { showError, showInfo } from "../../stores/toastStore";
import { valueItems } from "../../lib/valueItems";
import { copyRedacted } from "../../lib/copyRedacted";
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
  filterItems,
}: RowCopyMenuOptions) {
  const [menu, setMenu] = useState<{ x: number; y: number; first: number; last: number; filters: ContextMenuItem[] } | null>(null);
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
    // コピーするのは行全体なので、選択の表示も行全体に広げる
    onSelect({ row: first, col: 0 }, { row: last, col: columnCount - 1 });
    const filters = col === undefined ? [] : [...valueItems(valueAt(row, col) ?? ""), ...(filterItems?.(row, col) ?? [])];
    setMenu({ x: e.clientX, y: e.clientY, first, last, filters });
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

  const rowCopyMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={[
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
