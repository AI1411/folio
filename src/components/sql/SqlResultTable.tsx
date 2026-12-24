import { useCallback, useMemo, useState } from "react";
import { VirtualTable } from "../csv/VirtualTable";
import { useRowCopyMenu } from "../csv/useRowCopyMenu";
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

/** 問い合わせの結果。見出しのクリックで、表示している行の中だけを並べ替える */
export function SqlResultTable({ result }: { result: SqlResult }) {
  const [sort, setSort] = useState<SqlSort | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  const [selection, setSelection] = useState<{ anchor: SelectedCell; focus: SelectedCell } | null>(null);

  const rows = useMemo(() => {
    if (!sort) return result.rows;
    const { columnIndex: i, direction } = sort;
    return [...result.rows].sort((a, b) => compareForSort(a[i] ?? "", b[i] ?? "", direction));
  }, [result.rows, sort]);
  const displayRows = useMemo(() => rows.map((r) => r.map((cell) => cell ?? "NULL")), [rows]);

  const handleSort = (columnIndex: number) => {
    setSelection(null);
    if (sort?.columnIndex !== columnIndex) setSort({ columnIndex, direction: "asc" });
    else setSort(sort.direction === "asc" ? { columnIndex, direction: "desc" } : null);
  };

  const getCellStyle = useCallback(
    (row: number, col: number) => (rows[row]?.[col] === null ? NULL_STYLE : NO_STYLE),
    [rows]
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
        "result"
      ),
  });

  return (
    <>
      <VirtualTable
        headers={result.columns}
        rows={displayRows}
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
    </>
  );
}
