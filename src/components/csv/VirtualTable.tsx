import React, { useRef, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { SortState, SelectedCell } from "../../stores/csvStore";
import type { FilterCondition, ScrollPosition } from "../../types";
import type { MarkKind } from "../../lib/readMarks";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";
import { toTsv } from "../../lib/cellCopy";
import { copyText } from "../../lib/clipboard";
import { fitColumnWidth, initialColumnLayout } from "../../lib/columnWidth";
import { hasCommandKey } from "../../lib/keyboard";
import { useZoomScale } from "../../stores/settingsStore";
import { showError, showInfo } from "../../stores/toastStore";

/** 拡大していないときの行の高さ */
export const ROW_HEIGHT = 28;
export const rowHeightAt = (scale: number) => Math.round(ROW_HEIGHT * scale);
const BASE_ROW_NUM_WIDTH = 52;
const DEFAULT_COL_WIDTH = 120;
const MIN_COL_WIDTH = 40;

interface VirtualTableProps {
  headers: string[];
  rows: string[][];
  /** 各行に表示する行番号 (並べ替え・絞り込み後も元の行番号を出す)。省略時は表示順 */
  rowNumbers?: number[];
  totalRows: number;
  /** 利用者が変えた列幅 (拡大していないときの px)。無い列は中身から決める */
  columnWidths: Record<number, number>;
  /** 列名が同じでも別の表になったとき (シートの切り替え) に変える。列幅を決め直す */
  layoutKey?: string;
  sort: SortState | null;
  pinnedCount: number;
  selectedAnchor: SelectedCell | null;
  selectedFocus: SelectedCell | null;
  onSort: (colIndex: number) => void;
  onColumnResize: (colIndex: number, width: number) => void;
  onCellClick: (row: number, col: number, shift: boolean) => void;
  /** 行 (行番号の欄を含む) の右クリック。col は、セルの上で押したときの列 */
  onRowContextMenu?: (row: number, e: React.MouseEvent, col?: number) => void;
  /** キーボードでの選択 */
  onSelect?: (anchor: SelectedCell, focus: SelectedCell) => void;
  /** コピーする行を返す (表示順、両端を含む)。省略時は rows から取る */
  loadRows?: (first: number, last: number) => string[][] | Promise<string[][]>;
  /** 左から count 列を固定する。省略すると、固定の項目を出さない */
  onPin?: (count: number) => void;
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
  /** スクロールが止まったときと、表が画面から外れるときに、スクロール位置を渡す */
  onScrollKeep?: (position: ScrollPosition) => void;
  /** コメントを付けたセルか。rowNumber は、左端に出す行番号 */
  isCommented?: (rowNumber: number, col: number) => boolean;
  /** 前回読んだ後の変化の印。index は表示順の行 */
  unreadOfRow?: (index: number) => MarkKind | null;
  /** 見出しの行の印 */
  headerUnread?: MarkKind | null;
  /** 固定行の印 */
  unreadOfFrozen?: (index: number) => MarkKind | null;
  /** 全体が画面に出ている行の範囲 (終わりは含まない) を返す関数を受け取る */
  visibleRowsRef?: React.MutableRefObject<(() => [number, number]) | null>;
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
  layoutKey,
  sort,
  pinnedCount,
  selectedAnchor,
  selectedFocus,
  onSort,
  onColumnResize,
  onCellClick,
  onRowContextMenu,
  onSelect,
  loadRows,
  onPin,
  onScrollEnd,
  filters,
  onFilterClick,
  frozenRows,
  frozenRowCount,
  getCellStyle,
  scrollToRowRef,
  initialScroll,
  onScrollKeep,
  isCommented,
  unreadOfRow,
  headerUnread,
  unreadOfFrozen,
  visibleRowsRef,
}: VirtualTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const scale = useZoomScale();
  const rowHeight = rowHeightAt(scale);
  const rowNumWidth = Math.round(BASE_ROW_NUM_WIDTH * scale);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number; col: number; anchor: DOMRect } | null>(null);

  // 続きの行の読み込みや並べ替えで幅が変わらないよう、表が替わったときだけ決め直す
  const computeLayout = () => ({
    headers,
    layoutKey,
    ...initialColumnLayout(headers, frozenRows ? [...frozenRows, ...rows.slice(0, 100)] : rows),
  });
  const [layout, setLayout] = useState(computeLayout);
  if (layout.headers !== headers || layout.layoutKey !== layoutKey) setLayout(computeLayout());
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
    estimateSize: () => rowHeight,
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remember = () => {
      position = { top: el.scrollTop, left: el.scrollLeft };
      // 次回の起動で同じ位置から開けるよう、動きが止まったところでも渡す
      clearTimeout(timer);
      timer = setTimeout(() => onScrollKeep(position), 300);
    };
    el.addEventListener("scroll", remember, { passive: true });
    return () => {
      el.removeEventListener("scroll", remember);
      clearTimeout(timer);
      onScrollKeep(position);
    };
  }, [onScrollKeep]);

  const getColWidth = useCallback(
    (i: number) => Math.round((columnWidths[i] ?? layout.widths[i] ?? DEFAULT_COL_WIDTH) * scale),
    [columnWidths, layout.widths, scale]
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
  }, [colVirtualizer, getColWidth]);

  // 拡大・縮小しても、同じ行が一番上に見えるようにする
  const measuredHeightRef = useRef(rowHeight);
  useLayoutEffect(() => {
    const before = measuredHeightRef.current;
    if (before === rowHeight) return;
    measuredHeightRef.current = rowHeight;
    rowVirtualizer.measure();
    const el = parentRef.current;
    if (el) el.scrollTop = (el.scrollTop / before) * rowHeight;
  }, [rowHeight, rowVirtualizer]);

  const pinned = Math.min(pinnedCount, headers.length);
  useEffect(() => {
    if (!scrollToRowRef) return;
    scrollToRowRef.current = (index, col) => {
      rowVirtualizer.scrollToIndex(index, { align: "center" });
      // ピン留め列は常に見えている
      if (col !== undefined && col >= pinned) colVirtualizer.scrollToIndex(col, { align: "center" });
    };
  }, [rowVirtualizer, colVirtualizer, pinned, scrollToRowRef]);

  const fixedHeight = rowHeight * (1 + (frozenRows?.length ?? 0));
  useEffect(() => {
    if (!visibleRowsRef) return;
    visibleRowsRef.current = () => {
      const el = parentRef.current;
      if (!el) return [0, 0];
      const to = Math.floor((el.scrollTop + el.clientHeight - fixedHeight) / rowHeight);
      return [Math.ceil(el.scrollTop / rowHeight), Math.min(to, virtualCount)];
    };
  }, [visibleRowsRef, rowHeight, fixedHeight, virtualCount]);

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
        const newWidth = Math.max(MIN_COL_WIDTH, (startWidth + ev.clientX - startX) / scale);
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
    [getColWidth, onColumnResize, scale]
  );

  const fitColumn = (i: number) =>
    onColumnResize(i, fitColumnWidth(headers[i], frozenRows ? [...frozenRows, ...rows] : rows, i));

  // ── キーボードでの選択とコピー ──
  /** 見出しと固定列に隠れない位置まで、必要な分だけスクロールする */
  const reveal = (row: number, col: number) => {
    const el = parentRef.current;
    if (!el) return;
    const top = row * rowHeight;
    const viewHeight = el.clientHeight - rowHeight * (1 + (frozenRows?.length ?? 0));
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + viewHeight) el.scrollTop = top + rowHeight - viewHeight;
    if (col < pinned) return;
    const left = colOffsets[col] - colOffsets[pinned];
    const viewWidth = el.clientWidth - rowNumWidth - colOffsets[pinned];
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (left + getColWidth(col) > el.scrollLeft + viewWidth) {
      el.scrollLeft = Math.min(left, left + getColWidth(col) - viewWidth);
    }
  };

  const copySelection = async () => {
    if (!selectedAnchor) return;
    const focus = selectedFocus ?? selectedAnchor;
    const [top, bottom] = [Math.min(selectedAnchor.row, focus.row), Math.max(selectedAnchor.row, focus.row)];
    const [left, right] = [Math.min(selectedAnchor.col, focus.col), Math.max(selectedAnchor.col, focus.col)];
    try {
      const source = loadRows ? await loadRows(top, bottom) : rows.slice(top, bottom + 1);
      const cells = source.map((row) =>
        Array.from({ length: right - left + 1 }, (_, i) => row[left + i] ?? "")
      );
      // 1 つのセルは、引用符を付けずにそのままの文字で渡す
      const single = cells.length === 1 && cells[0].length === 1;
      await copyText(single ? cells[0][0] : toTsv(cells));
      if (!single) showInfo(`${cells.length.toLocaleString()} 行 × ${right - left + 1} 列をコピーしました`);
    } catch (err) {
      showError(`コピーに失敗しました: ${String(err)}`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || virtualCount === 0 || headers.length === 0) return;
    const command = hasCommandKey(e);
    const lastRow = virtualCount - 1;
    const lastCol = headers.length - 1;
    if (command && !e.shiftKey && e.key.toLowerCase() === "c" && selectedAnchor) {
      e.preventDefault();
      void copySelection();
      return;
    }
    if (!onSelect) return;
    if (command && !e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onSelect({ row: 0, col: 0 }, { row: lastRow, col: lastCol });
      return;
    }
    if (e.ctrlKey && !command) return;
    const page = Math.max(Math.floor((parentRef.current?.clientHeight ?? 0) / rowHeight) - 2, 1);
    const steps: Record<string, [number, number]> = {
      ArrowDown: [command ? lastRow : 1, 0],
      ArrowUp: [command ? -lastRow : -1, 0],
      ArrowRight: [0, command ? lastCol : 1],
      ArrowLeft: [0, command ? -lastCol : -1],
      PageDown: [page, 0],
      PageUp: [-page, 0],
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    const from = selectedFocus ?? selectedAnchor;
    const to = from
      ? {
          row: Math.min(Math.max(from.row + step[0], 0), lastRow),
          col: Math.min(Math.max(from.col + step[1], 0), lastCol),
        }
      : { row: 0, col: 0 };
    onSelect(e.shiftKey && selectedAnchor ? selectedAnchor : to, to);
    reveal(to.row, to.col);
  };

  const headerMenuItems = (col: number, anchor: DOMRect): ContextMenuItem[] => [
    ...(onPin
      ? [
          { label: "この列まで固定", onClick: () => onPin(col + 1), disabled: pinned === col + 1 },
          { label: "固定を解除", onClick: () => onPin(0), disabled: pinned === 0 },
        ]
      : []),
    { label: "列幅を中身に合わせる", onClick: () => fitColumn(col) },
    ...(onFilterClick ? [{ label: "絞り込み…", onClick: () => onFilterClick(col, anchor) }] : []),
  ];

  const totalColWidth = rowNumWidth + colOffsets[headers.length];

  const pinnedLeftOf = (i: number) => rowNumWidth + colOffsets[i];

  const sortIcon = (i: number) => {
    if (!sort || sort.columnIndex !== i) return " ↕";
    return sort.direction === "asc" ? " ↑" : " ↓";
  };

  return (
    <>
    <div
      ref={parentRef}
      data-place-scroll
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="overflow-auto flex-1 relative select-none outline-none"
      style={{ backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}
    >
      {/* Sticky header */}
      <div
        className="table-row-marks sticky top-0 z-10 flex border-b"
        data-unread={headerUnread ?? undefined}
        style={{
          minWidth: totalColWidth,
          backgroundColor: "var(--tabbar-bg)",
          borderColor: "var(--border-color)",
          height: rowHeight,
        }}
      >
        {/* Row number header */}
        <div
          className="flex-shrink-0 flex items-center justify-center text-xs font-medium"
          style={{
            width: rowNumWidth,
            position: "sticky",
            left: 0,
            zIndex: 20,
            backgroundColor: "var(--tabbar-bg)",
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
              data-trace="cell"
              data-trace-pos={`h:${i}`}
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
                className={`flex-1 px-2 text-xs font-medium truncate ${layout.numeric[i] ? "text-right" : "text-left"}`}
                style={{ color: "var(--text-primary)", height: rowHeight }}
                onClick={() => onSort(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const anchor = e.currentTarget.getBoundingClientRect();
                  setHeaderMenu({ x: e.clientX, y: e.clientY, col: i, anchor });
                }}
                title={`クリック: ソート | 右クリック: 固定や列幅のメニュー\n${header}`}
              >
                {isPinned && <span className="mr-1" style={{ color: "var(--accent)" }}>▏</span>}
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
                    height: rowHeight,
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
                className="absolute right-0 top-0 w-1.5 h-full cursor-col-resize"
                title="ドラッグ: 列幅を変更 | ダブルクリック: 中身に合わせる"
                onDoubleClick={() => fitColumn(i)}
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
          className="table-row-marks flex sticky z-[5]"
          data-unread={unreadOfFrozen?.(frozenIdx) ?? undefined}
          style={{
            top: rowHeight * (frozenIdx + 1),
            height: rowHeight,
            minWidth: totalColWidth,
            borderBottom: "1px solid var(--border-color)",
            backgroundColor: "var(--tabbar-bg)",
          }}
        >
          <div
            className="flex-shrink-0 flex items-center justify-center text-xs"
            style={{
              width: rowNumWidth,
              position: "sticky",
              left: 0,
              zIndex: 6,
              backgroundColor: "var(--tabbar-bg)",
              borderRight: "1px solid var(--border-color)",
              color: "var(--text-secondary)",
            }}
          >
            {frozenIdx + 1}
          </div>
          {renderColumns((colIdx) => (
            <div
              key={colIdx}
              data-trace="cell"
              data-trace-pos={`${frozenIdx}:${colIdx}`}
              className={`flex items-center px-2 text-xs overflow-hidden ${layout.numeric[colIdx] ? "justify-end" : ""}`}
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
          const rowNumber = rowNumbers?.[virtualRow.index] ?? virtualRow.index + 1 + (frozenRowCount ?? 0);
          return (
            <div
              key={virtualRow.key}
              data-row-index={virtualRow.index}
              className="table-row-marks flex absolute top-0 left-0 w-full"
              data-unread={unreadOfRow?.(virtualRow.index) ?? undefined}
              style={{
                height: rowHeight,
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
                  const col = (e.target as Element).closest<HTMLElement>("[data-col]")?.dataset.col;
                  onRowContextMenu(virtualRow.index, e, col === undefined ? undefined : Number(col));
                })
              }
            >
              {/* Row number */}
              <div
                className="flex-shrink-0 flex items-center justify-center text-xs"
                style={{
                  width: rowNumWidth,
                  position: "sticky",
                  left: 0,
                  zIndex: 5,
                  borderRight: "1px solid var(--border-color)",
                  color: "var(--text-secondary)",
                  backgroundColor: "var(--tabbar-bg)",
                }}
              >
                {rowNumber}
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
                    data-trace="cell"
                    data-trace-pos={`${rowNumber - 1}:${colIdx}`}
                    data-col={colIdx}
                    data-commented-cell={isCommented?.(rowNumber, colIdx) ? "" : undefined}
                    className={`flex items-center px-2 text-xs overflow-hidden cursor-default ${layout.numeric[colIdx] ? "justify-end" : ""}`}
                    style={{
                      width: getColWidth(colIdx),
                      flexShrink: 0,
                      borderRight: "1px solid var(--border-color)",
                      ...(isPinned
                        ? {
                            position: "sticky",
                            left: pinnedLeftOf(colIdx),
                            backgroundColor: selected
                              ? "var(--selection)"
                              : "var(--viewer-bg)",
                            zIndex: 5,
                          }
                        : {
                            backgroundColor: selected
                              ? "var(--selection)"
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
    {headerMenu && (
      <ContextMenu
        x={headerMenu.x}
        y={headerMenu.y}
        items={headerMenuItems(headerMenu.col, headerMenu.anchor)}
        onClose={() => setHeaderMenu(null)}
      />
    )}
    </>
  );
}
