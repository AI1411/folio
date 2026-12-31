import { useCallback, useEffect, useMemo, useState } from "react";
import { VirtualTable } from "../csv/VirtualTable";
import { useRowCopyMenu } from "../csv/useRowCopyMenu";
import { rangeOf, type CellRange } from "../../lib/cellPassage";
import { compareForSort } from "../../lib/compareCellValues";
import { csvCopyTable } from "../../lib/rowFormats";
import type { SelectedCell } from "../../stores/csvStore";
import type { SqlResult } from "../../types";

interface SqlSort {
  columnIndex: number;
  direction: "asc" | "desc";
}

const NULL_STYLE: React.CSSProperties = { color: "var(--text-secondary)", fontStyle: "italic", opacity: 0.7 };
const NO_STYLE: React.CSSProperties = {};

/** 行の並べ替えと列幅を、呼び出し元で決めるとき */
interface ControlledView {
  sort: SqlSort | null;
  onSort: (columnIndex: number) => void;
  columnWidths: Record<number, number>;
  onColumnWidths: React.Dispatch<React.SetStateAction<Record<number, number>>>;
}

/**
 * 問い合わせの結果。見出しのクリックで、表示している行の中だけを並べ替える。
 * view を渡すと、並べ替えは呼び出し元に任せて、渡された順に出す
 */
export function SqlResultTable({ result, name = "result", rowNumbers, onRowDoubleClick, view, styleOf, onSelectionChange }: {
  result: SqlResult;
  /** INSERT 文としてコピーするときの表の名前 */
  name?: string;
  /** result.rows の各行の、元のファイルでの行番号 */
  rowNumbers?: number[];
  /** 並べ替える前の、result.rows での番号を渡す */
  onRowDoubleClick?: (row: number) => void;
  view?: ControlledView;
  /** セルの色など。row は並べ替える前の、result.rows での番号 */
  styleOf?: (row: number, col: number) => React.CSSProperties;
  /** 選んだ範囲が変わるたびに呼ぶ。何度描画しても同じ関数を渡す */
  onSelectionChange?: (selection: CellRange | null) => void;
}) {
  const [ownSort, setSort] = useState<SqlSort | null>(null);
  const [ownWidths, setOwnWidths] = useState<Record<number, number>>({});
  const columnWidths = view?.columnWidths ?? ownWidths;
  const setColumnWidths = view?.onColumnWidths ?? setOwnWidths;
  const sort = view ? view.sort : ownSort;
  const [selection, setSelection] = useState<{ anchor: SelectedCell; focus: SelectedCell } | null>(null);

  useEffect(() => {
    onSelectionChange?.(selection && rangeOf(selection.anchor, selection.focus));
  }, [selection, onSelectionChange]);

  /** 表示している順に並べた、result.rows での番号 */
  const order = useMemo(() => {
    const indexes = result.rows.map((_, i) => i);
    if (!ownSort) return indexes;
    const { columnIndex: c, direction } = ownSort;
    return indexes.sort((a, b) => compareForSort(result.rows[a][c] ?? "", result.rows[b][c] ?? "", direction));
  }, [result.rows, ownSort]);
  const rows = useMemo(() => order.map((i) => result.rows[i]), [order, result.rows]);
  const shownNumbers = useMemo(() => rowNumbers && order.map((i) => rowNumbers[i]), [order, rowNumbers]);

  const handleDoubleClick = (e: React.MouseEvent) => {
    const row = (e.target as Element).closest<HTMLElement>("[data-row-index]")?.dataset.rowIndex;
    if (row !== undefined) onRowDoubleClick?.(order[Number(row)]);
  };
  const displayRows = useMemo(() => rows.map((r) => r.map((cell) => cell ?? "NULL")), [rows]);

  const handleSort = (columnIndex: number) => {
    setSelection(null);
    if (view) view.onSort(columnIndex);
    else if (sort?.columnIndex !== columnIndex) setSort({ columnIndex, direction: "asc" });
    else setSort(sort.direction === "asc" ? { columnIndex, direction: "desc" } : null);
  };

  const getCellStyle = useCallback(
    (row: number, col: number) => {
      if (rows[row]?.[col] === null) return NULL_STYLE;
      return styleOf?.(order[row], col) ?? NO_STYLE;
    },
    [rows, order, styleOf]
  );

  const { onRowContextMenu, rowCopyMenu } = useRowCopyMenu({
    columnCount: result.columns.length,
    selectedAnchor: selection?.anchor ?? null,
    selectedFocus: selection?.focus ?? null,
    onSelect: (anchor, focus) => setSelection({ anchor, focus }),
    loadTable: (first, last) =>
      csvCopyTable(
        result.columns,
        rows.slice(first, last + 1).map((r) => r.map((cell) => cell ?? "")),
        name
      ),
    valueAt: (row, col) => rows[row]?.[col],
  });

  return (
    <div className="flex-1 min-h-0 flex flex-col" onDoubleClick={onRowDoubleClick && handleDoubleClick}>
      <VirtualTable
        headers={result.columns}
        rows={displayRows}
        rowNumbers={shownNumbers}
        totalRows={displayRows.length}
        columnWidths={columnWidths}
        sort={sort}
        pinnedCount={0}
        selectedAnchor={selection?.anchor ?? null}
        selectedFocus={selection?.focus ?? null}
        onSort={handleSort}
        onColumnResize={(i, width) => setColumnWidths((w) => ({ ...w, [i]: width }))}
        onCellClick={(row, col, shift) =>
          setSelection((prev) => ({
            anchor: shift && prev ? prev.anchor : { row, col },
            focus: { row, col },
          }))
        }
        onSelect={(anchor, focus) => setSelection({ anchor, focus })}
        loadRows={(first, last) => rows.slice(first, last + 1).map((r) => r.map((cell) => cell ?? ""))}
        getCellStyle={getCellStyle}
        onRowContextMenu={onRowContextMenu}
      />
      {rowCopyMenu}
    </div>
  );
}
