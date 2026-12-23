import { tryParseEntireNumber } from "../../lib/compareCellValues";
import type { SelectedCell } from "../../stores/csvStore";

interface StatsResult {
  count: number;
  sum: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export function computeStats(
  rows: string[][],
  anchor: SelectedCell,
  focus: SelectedCell
): StatsResult {
  const minRow = Math.min(anchor.row, focus.row);
  const maxRow = Math.max(anchor.row, focus.row);
  const minCol = Math.min(anchor.col, focus.col);
  const maxCol = Math.max(anchor.col, focus.col);

  const count = (maxRow - minRow + 1) * (maxCol - minCol + 1);
  // 値を配列に溜めて Math.min(...values) すると、数十万セルの選択で
  // 引数の上限を超えて RangeError になるため 1 パスで集計する
  let n = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let r = minRow; r <= Math.min(maxRow, rows.length - 1); r++) {
    for (let c = minCol; c <= maxCol; c++) {
      const v = rows[r]?.[c];
      if (v === undefined || v === "") continue;
      // 並べ替えと同じ規則で読む。"1,234" は 1234、"2026-12-01" は数値にしない
      const x = tryParseEntireNumber(v);
      if (x === null) continue;
      n++;
      sum += x;
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }

  if (n === 0) {
    return { count, sum: null, avg: null, min: null, max: null };
  }
  return { count, sum, avg: sum / n, min, max };
}

interface StatusBarProps {
  totalRows: number;
  filteredCount: number | null;
  columns: number;
  encoding: string;
  delimiter: string;
  loadedRows: number;
  selectedAnchor: SelectedCell | null;
  selectedFocus: SelectedCell | null;
  displayRows: string[][];
}

export function StatusBar({
  totalRows,
  filteredCount,
  columns,
  encoding,
  delimiter,
  loadedRows,
  selectedAnchor,
  selectedFocus,
  displayRows,
}: StatusBarProps) {
  const stats =
    selectedAnchor && selectedFocus
      ? computeStats(displayRows, selectedAnchor, selectedFocus)
      : null;

  const delimLabel = delimiter === "\t" ? "TAB" : delimiter;

  return (
    <div
      className="flex items-center gap-4 px-3 text-xs border-t flex-shrink-0 overflow-x-auto"
      style={{
        height: "1.75rem",
        borderColor: "var(--border-color)",
        color: "var(--text-secondary)",
        backgroundColor: "var(--tabbar-bg)",
        whiteSpace: "nowrap",
      }}
    >
      <span>
        {filteredCount !== null
          ? `${filteredCount.toLocaleString()} / ${totalRows.toLocaleString()} 行`
          : `${totalRows.toLocaleString()} 行`}
      </span>
      <span>{columns} 列</span>
      <span>{encoding}</span>
      <span>区切り: {delimLabel}</span>
      {loadedRows < totalRows && filteredCount === null && (
        <span style={{ color: "#fbbf24" }}>
          ({loadedRows.toLocaleString()} 行読み込み済み)
        </span>
      )}
      {stats && (
        <>
          <span style={{ borderLeft: "1px solid var(--border-color)", paddingLeft: "1rem" }}>
            選択: {stats.count.toLocaleString()} セル
          </span>
          {stats.sum !== null && (
            <>
              <span>合計: {stats.sum.toLocaleString()}</span>
              <span>
                平均:{" "}
                {stats.avg?.toLocaleString(undefined, {
                  maximumFractionDigits: 4,
                })}
              </span>
              <span>最小: {stats.min?.toLocaleString()}</span>
              <span>最大: {stats.max?.toLocaleString()}</span>
            </>
          )}
        </>
      )}
    </div>
  );
}
