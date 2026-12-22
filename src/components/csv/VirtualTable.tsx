import React, { useRef, useCallback, useEffect, useMemo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { SortState, SelectedCell } from "../../stores/csvStore";
import type { FilterCondition, ScrollPosition } from "../../types";

export const ROW_HEIGHT = 28;
const ROW_NUM_WIDTH = 52;
const DEFAULT_COL_WIDTH = 120;
const MIN_COL_WIDTH = 40;

interface VirtualTableProps {
  headers: string[];
  rows: string[][];
  /** 各行に表示する行番号 (並べ替え・絞り込み後も元の行番号を出す)。省略時は表示順 */
  rowNumbers?: number[];
  totalRows: number;
  columnWidths: Record<number, number>;
  sort: SortState | null;
  pinnedCount: number;
  selectedAnchor: SelectedCell | null;
  selectedFocus: SelectedCell | null;
  onSort: (colIndex: number) => void;
  onColumnResize: (colIndex: number, width: number) => void;
  onCellClick: (row: number, col: number, shift: boolean) => void;
  /** 行 (行番号の欄を含む) の右クリック */
  onRowContextMenu?: (row: number, e: React.MouseEvent) => void;
  onPinToggle?: (colIndex: number) => void;
  onScrollEnd?: () => void;
  filters?: FilterCondition[];
  onFilterClick?: (colIndex: number, anchorRect: DOMRect) => void;
  frozenRows?: string[][];
  frozenRowCount?: number;
  getCellStyle?: (rowIdx: number, colIdx: number) => React.CSSProperties;
  /** 指定した行 (と列) が見える位置へ動かす関数を受け取る */
  scrollToRowRef?: React.MutableRefObject<((index: number, col?: number) => void) | null>;
  /** 最初に表示するスクロール位置。再読み込みで表を作り直したときに、前の位置から表示し直す */
  initialScroll?: ScrollPosition | null;
  /** 表が画面から外れるときに、最後のスクロール位置を渡す */
  onScrollKeep?: (position: ScrollPosition) => void;
}

function isCellSelected(
  row: number,
  col: number,
  anchor: SelectedCell | null,
  focus: SelectedCell | null
): boolean {
  if (!anchor) return false;
  const f = focus ?? anchor;
  const minRow = Math.min(anchor.row, f.row);
  const maxRow = Math.max(anchor.row, f.row);
  const minCol = Math.min(anchor.col, f.col);
  const maxCol = Math.max(anchor.col, f.col);
  return row >= minRow && row <= maxRow && col >= minCol && col <= maxCol;
}

export function VirtualTable({
  headers,
  rows,
  rowNumbers,
  totalRows,
  columnWidths,
  sort,
  pinnedCount,
  selectedAnchor,
  selectedFocus,
  onSort,
  onColumnResize,
  onCellClick,
  onRowContextMenu,
  onPinToggle,
  onScrollEnd,
  filters,
  onFilterClick,
  frozenRows,
  frozenRowCount,
  getCellStyle,
  scrollToRowRef,
  initialScroll,
  onScrollKeep,
}: VirtualTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef<{
    colIndex: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  // 右クリック (Control を押しながらのクリックを含む) に続けて click も届く環境がある。
  // それで選択が変わらないよう、次にボタンを押すまでの click は無視する
  const contextMenuOpenedRef = useRef(false);

  // Prefer totalRows so the scrollbar reflects the full indexed file;
  // unloaded rows render blank until onScrollEnd appends via seek-based chunks.
  const virtualCount = Math.max(rows.length, totalRows);

  // TanStack Virtual returns non-memoizable functions; React Compiler skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library -- known TanStack Virtual limitation
  const rowVirtualizer = useVirtualizer({
    count: virtualCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    // マウントした時点でこの位置までスクロールし、その位置の行から描画する
    initialOffset: initialScroll?.top ?? 0,
  });

  // 可視末尾が未ロードなら索引付きチャンク読み込みを要求
  useEffect(() => {
    const el = parentRef.current;
    if (!el || !onScrollEnd) return;
    const handler = () => {
      const items = rowVirtualizer.getVirtualItems();
      const last = items[items.length - 1];
      if (!last) return;
      if (last.index >= rows.length - 5 && rows.length < totalRows) {
        onScrollEnd();
      }
    };
    el.addEventListener("scroll", handler, { passive: true });
    // Also kick when virtual window moves via scrollToIndex
    handler();
    return () => el.removeEventListener("scroll", handler);
  }, [rows.length, totalRows, onScrollEnd, rowVirtualizer]);

  // 後始末が走る時点では要素が文書から外れていて位置を読めないので、スクロールのたびに控えておく
  useEffect(() => {
    const el = parentRef.current;
    if (!el || !onScrollKeep) return;
    let position: ScrollPosition = { top: el.scrollTop, left: el.scrollLeft };
    const remember = () => {
      position = { top: el.scrollTop, left: el.scrollLeft };
    };
    el.addEventListener("scroll", remember, { passive: true });
    return () => {
      el.removeEventListener("scroll", remember);
      onScrollKeep(position);
    };
  }, [onScrollKeep]);

  const getColWidth = useCallback(
    (i: number) => columnWidths[i] ?? DEFAULT_COL_WIDTH,
    [columnWidths]
  );

  // colOffsets[i] = 列 i の左端 (行番号列を除く)。ピン留め列の位置を O(1) で求める
  const colOffsets = useMemo(() => {
    const offsets = new Array<number>(headers.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < headers.length; i++) offsets[i + 1] = offsets[i] + getColWidth(i);
    return offsets;
  }, [headers.length, getColWidth]);

  // 列も仮想化する。数千〜数万列の CSV / XLSX で全セルの div を作ると描画が固まるため
  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: headers.length,
    getScrollElement: () => parentRef.current,
    estimateSize: getColWidth,
    overscan: 3,
    initialOffset: initialScroll?.left ?? 0,
  });
  useEffect(() => {
    colVirtualizer.measure();
  }, [colVirtualizer, columnWidths]);

  const pinned = Math.min(pinnedCount, headers.length);
  useEffect(() => {
    if (!scrollToRowRef) return;
    scrollToRowRef.current = (index, col) => {
      rowVirtualizer.scrollToIndex(index, { align: "center" });
      // ピン留め列は常に見えている
      if (col !== undefined && col >= pinned) colVirtualizer.scrollToIndex(col, { align: "center" });
    };
  }, [rowVirtualizer, colVirtualizer, pinned, scrollToRowRef]);

  const visibleCols = colVirtualizer
    .getVirtualItems()
    .map((c) => c.index)
    .filter((i) => i >= pinned);
  // ピン留め列の直後から最初の表示列までを埋める幅
  const leadingSpacer = visibleCols.length > 0 ? colOffsets[visibleCols[0]] - colOffsets[pinned] : 0;

  /** ピン留め列 + 余白 + 表示範囲の列だけを描画する */
  const renderColumns = (renderCell: (colIdx: number) => React.ReactNode) => [
    ...Array.from({ length: pinned }, (_, i) => renderCell(i)),
    leadingSpacer > 0 ? <div key="spacer" style={{ width: leadingSpacer, flexShrink: 0 }} /> : null,
    ...visibleCols.map(renderCell),
  ];

  // 列リサイズ開始
  const startResize = useCallback(
    (e: React.MouseEvent, colIndex: number) => {
      e.preventDefault();
      e.stopPropagation();
      resizingRef.current = {
        colIndex,
        startX: e.clientX,
        startWidth: getColWidth(colIndex),
      };

      const onMove = (ev: MouseEvent) => {
        if (!resizingRef.current) return;
        const { colIndex: ci, startX, startWidth } = resizingRef.current;
        const newWidth = Math.max(MIN_COL_WIDTH, startWidth + ev.clientX - startX);
        onColumnResize(ci, newWidth);
      };
      const onUp = () => {
        resizingRef.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [getColWidth, onColumnResize]
  );

  const totalColWidth = ROW_NUM_WIDTH + colOffsets[headers.length];

  const pinnedLeftOf = (i: number) => ROW_NUM_WIDTH + colOffsets[i];

  const sortIcon = (i: number) => {
    if (!sort || sort.columnIndex !== i) return " ↕";
    return sort.direction === "asc" ? " ↑" : " ↓";
  };

  return (
    <div
      ref={parentRef}
      className="overflow-auto flex-1 relative select-none"
      style={{ backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}
    >
      {/* Sticky header */}
      <div
        className="sticky top-0 z-10 flex border-b"
        style={{
          minWidth: totalColWidth,
          backgroundColor: "var(--tabbar-bg)",
          borderColor: "var(--border-color)",
          height: ROW_HEIGHT,
        }}
      >
        {/* Row number header */}
        <div
          className="flex-shrink-0 flex items-center justify-center text-xs font-medium"
          style={{
            width: ROW_NUM_WIDTH,
            borderRight: "1px solid var(--border-color)",
            color: "var(--text-secondary)",
          }}
        >
          #
        </div>

        {/* Column headers */}
        {renderColumns((i) => {
          const header = headers[i];
          const isPinned = i < pinnedCount;
          const hasFilter = filters?.some((f) => f.column_index === i) ?? false;
          return (
            <div
              key={i}
              className="relative flex items-center overflow-hidden"
              style={{
                width: getColWidth(i),
                flexShrink: 0,
                borderRight: "1px solid var(--border-color)",
                ...(isPinned
                  ? {
                      position: "sticky",
                      left: pinnedLeftOf(i),
                      backgroundColor: "var(--tabbar-bg)",
                      zIndex: 20,
                    }
                  : {}),
              }}
            >
              <button
                className="flex-1 text-left px-2 text-xs font-medium truncate"
                style={{ color: "var(--text-primary)", height: ROW_HEIGHT }}
                onClick={() => onSort(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onPinToggle?.(i);
                }}
                title={`クリック: ソート | 右クリック: ピン留め切り替え`}
              >
                {isPinned && <span className="mr-1 text-blue-400">📌</span>}
                {header}
                <span style={{ color: "var(--text-secondary)" }}>
                  {sortIcon(i)}
                </span>
              </button>
              {/* Filter button */}
              {onFilterClick && (
                <button
                  className="flex-shrink-0 flex items-center justify-center text-xs"
                  style={{
                    width: 18,
                    height: ROW_HEIGHT,
                    color: hasFilter ? "var(--accent)" : "var(--text-secondary)",
                    opacity: hasFilter ? 1 : 0.4,
                    transition: "opacity 0.1s",
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFilterClick(i, e.currentTarget.getBoundingClientRect());
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLElement).style.opacity = "1";
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLElement).style.opacity = hasFilter ? "1" : "0.4";
                  }}
                  title="フィルタ"
                >
                  ▽
                </button>
              )}
              {/* Resize handle */}
              <div
                className="absolute right-0 top-0 w-1 h-full cursor-col-resize"
                style={{ opacity: 0.4 }}
                onMouseDown={(e) => startResize(e, i)}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLElement).style.opacity = "1";
                  (e.currentTarget as HTMLElement).style.backgroundColor =
                    "var(--accent)";
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLElement).style.opacity = "0.4";
                  (e.currentTarget as HTMLElement).style.backgroundColor = "";
                }}
              />
            </div>
          );
        })}
      </div>

      {/* フリーズ行（sticky） */}
      {frozenRows?.map((frozenRow, frozenIdx) => (
        <div
          key={`frozen-${frozenIdx}`}
          className="flex sticky z-[5]"
          style={{
            top: ROW_HEIGHT * (frozenIdx + 1),
            height: ROW_HEIGHT,
            minWidth: totalColWidth,
            borderBottom: "1px solid var(--border-color)",
            backgroundColor: "var(--tabbar-bg)",
          }}
        >
          <div
            className="flex-shrink-0 flex items-center justify-center text-xs"
            style={{
              width: ROW_NUM_WIDTH,
              borderRight: "1px solid var(--border-color)",
              color: "var(--text-secondary)",
            }}
          >
            {frozenIdx + 1}
          </div>
          {renderColumns((colIdx) => (
            <div
              key={colIdx}
              className="flex items-center px-2 text-xs overflow-hidden"
              style={{
                width: getColWidth(colIdx),
                flexShrink: 0,
                borderRight: "1px solid var(--border-color)",
                ...(colIdx < pinnedCount
                  ? { position: "sticky", left: pinnedLeftOf(colIdx), backgroundColor: "var(--tabbar-bg)", zIndex: 6 }
                  : {}),
              }}
            >
              <span className="truncate">{frozenRow[colIdx] ?? ""}</span>
            </div>
          ))}
        </div>
      ))}

      {/* Virtual rows */}
      <div
        style={{
          height: rowVirtualizer.getTotalSize(),
          minWidth: totalColWidth,
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index];
          return (
            <div
              key={virtualRow.key}
              className="flex absolute top-0 left-0 w-full"
              style={{
                height: ROW_HEIGHT,
                transform: `translateY(${virtualRow.start}px)`,
                borderBottom: "1px solid var(--border-color)",
              }}
              onMouseDown={() => {
                contextMenuOpenedRef.current = false;
              }}
              onContextMenu={
                onRowContextMenu &&
                ((e) => {
                  e.preventDefault();
                  contextMenuOpenedRef.current = true;
                  onRowContextMenu(virtualRow.index, e);
                })
              }
            >
              {/* Row number */}
              <div
                className="flex-shrink-0 flex items-center justify-center text-xs"
                style={{
                  width: ROW_NUM_WIDTH,
                  borderRight: "1px solid var(--border-color)",
                  color: "var(--text-secondary)",
                  backgroundColor: "var(--tabbar-bg)",
                }}
              >
                {rowNumbers?.[virtualRow.index] ?? virtualRow.index + 1 + (frozenRowCount ?? 0)}
              </div>

              {/* Cells */}
              {renderColumns((colIdx) => {
                const selected = isCellSelected(
                  virtualRow.index,
                  colIdx,
                  selectedAnchor,
                  selectedFocus
                );
                const isPinned = colIdx < pinnedCount;
                return (
                  <div
                    key={colIdx}
                    className="flex items-center px-2 text-xs overflow-hidden cursor-pointer"
                    style={{
                      width: getColWidth(colIdx),
                      flexShrink: 0,
                      borderRight: "1px solid var(--border-color)",
                      ...(isPinned
                        ? {
                            position: "sticky",
                            left: pinnedLeftOf(colIdx),
                            backgroundColor: selected
                              ? "rgba(59,130,246,0.25)"
                              : "var(--viewer-bg)",
                            zIndex: 5,
                          }
                        : {
                            backgroundColor: selected
                              ? "rgba(59,130,246,0.25)"
                              : undefined,
                          }),
                    }}
                    onClick={(e) => {
                      if (contextMenuOpenedRef.current) return;
                      onCellClick(virtualRow.index, colIdx, e.shiftKey);
                    }}
                    title={row?.[colIdx] ?? ""}
                  >
                    <span
                      className="truncate"
                      style={getCellStyle?.(virtualRow.index, colIdx)}
                    >
                      {row?.[colIdx] ?? ""}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
