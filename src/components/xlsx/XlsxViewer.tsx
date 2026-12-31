import React, { useEffect, useMemo, useCallback, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { VirtualTable } from "../csv/VirtualTable";
import { FilterPopover } from "../csv/FilterPopover";
import { ActiveFiltersBar } from "../csv/ActiveFiltersBar";
import { openSchema } from "../../stores/schemaStore";
import { useCellComments } from "../../hooks/useCellComments";
import { commentOnCells } from "../../lib/commentOnCells";
import { useRowCopyMenu } from "../csv/useRowCopyMenu";
import { StatusBar } from "../csv/StatusBar";
import { ChartView } from "../chart/ChartView";
import { toggleChart, useChartStore } from "../../stores/chartStore";
import { fileStem } from "../../lib/fileStem";
import { ColumnSummary } from "../csv/ColumnSummary";
import { toggleSummary, useSummaryStore } from "../../stores/summaryStore";
import { SheetTabs } from "./SheetTabs";
import { getCellStyleByType } from "./CellFormatter";
import { useXlsxStore } from "../../stores/xlsxStore";
import { useReadMarksStore } from "../../stores/readMarksStore";
import { useSearchStore } from "../../stores/searchStore";
import { useTableMarks } from "../../hooks/useTableMarks";
import { hashUnit } from "../../lib/readMarks";
import { showError, showInfo } from "../../stores/toastStore";
import { buildRegex } from "../../lib/searchHighlight";
import { cellFilterItems, putFilter } from "../../lib/cellFilter";
import { xlsxCopyTable } from "../../lib/rowFormats";
import { jumpPlace, notifyJumpMissed } from "../../lib/searchJump";
import { xlsxChartTable, xlsxColumnNames, xlsxHeaders, xlsxView } from "../../lib/xlsxView";
import type { CellMatch } from "../../stores/searchStore";
import { currentPlace, useTraceStore } from "../../stores/traceStore";
import type { XlsxInfo, XlsxSheetData, XlsxCell, FilterCondition, ScrollPosition } from "../../types";

/** 表示する値で比べる。列が増えて行末に空のセルが付いただけの違いは無視する */
function hashRow(cells: XlsxCell[]): number {
  let filled = cells.length;
  while (filled > 0 && cells[filled - 1].value === "") filled--;
  return hashUnit(cells.slice(0, filled).map((c) => c.value).join("\u001f"));
}

interface XlsxViewerProps {
  tabId: string;
  filePath: string;
  isActive?: boolean;
}

export function XlsxViewer({ tabId, filePath, isActive = true }: XlsxViewerProps) {
  const tab = useXlsxStore((s) => s.tabs[tabId]);
  const [filterPopover, setFilterPopover] = useState<{
    column: string;
    columnIndex: number;
    anchorRect: DOMRect;
  } | null>(null);

  useEffect(() => {
    const { initTab, setLoading, setInfo, setSheetData, setError } = useXlsxStore.getState();
    initTab(tabId);
    if (!filePath) return;
    let cancelled = false;
    setLoading(tabId, true);
    invoke<XlsxInfo>("read_xlsx", { path: filePath })
      .then((info) => {
        if (cancelled) return;
        setInfo(tabId, info);
        // 再読み込みでは、表示していたシートがまだあればそれを開き直す
        const keptName = useXlsxStore.getState().tabs[tabId]?.activeSheetName;
        const sheet = info.sheets.find((s) => s.name === keptName) ?? info.sheets[0];
        if (sheet) {
          return invoke<XlsxSheetData>("read_xlsx_sheet", {
            path: filePath,
            sheetName: sheet.name,
          }).then((data) => {
            if (!cancelled) setSheetData(tabId, data, sheet.name);
          });
        }
      })
      .catch((e) => { if (!cancelled) setError(tabId, String(e)); });
    return () => { cancelled = true; };
  }, [tabId, filePath]);

  const keepScroll = useCallback(
    (position: ScrollPosition) => useXlsxStore.getState().keepScroll(tabId, position),
    [tabId]
  );

  const sheetRequestSeqRef = useRef(0);

  const handleSheetSelect = useCallback(
    (sheetName: string) => {
      // 読み込みに失敗した後は、同じシートを選び直して再試行できるようにする
      if (sheetName === tab?.activeSheetName && !tab?.error) return;
      const { setLoading, setSheetData, setError } = useXlsxStore.getState();
      setLoading(tabId, true);
      const seq = ++sheetRequestSeqRef.current;
      invoke<XlsxSheetData>("read_xlsx_sheet", { path: filePath, sheetName })
        .then((data) => {
          if (seq !== sheetRequestSeqRef.current) return;
          setSheetData(tabId, data, sheetName);
        })
        .catch((e) => {
          if (seq !== sheetRequestSeqRef.current) return;
          setError(tabId, String(e));
        });
    },
    [tabId, filePath, tab?.activeSheetName, tab?.error]
  );

  const headers = useMemo(() => xlsxHeaders(tab?.sheetData), [tab?.sheetData]);

  const filters = useMemo(() => tab?.filters ?? [], [tab?.filters]);

  const view = useMemo(
    () => xlsxView(tab?.sheetData, filters, tab?.sort),
    [tab?.sheetData, tab?.sort, filters]
  );
  const { rows: filteredSortedRows, rowNumbers } = view;

  const frozenDisplayRows = useMemo((): string[][] => {
    if (!tab?.sheetData) return [];
    return tab.sheetData.rows
      .slice(0, tab.sheetData.freeze_pane.rows)
      .map((r) => r.map((c) => c.value));
  }, [tab?.sheetData]);

  const displayRows = useMemo((): string[][] => {
    return filteredSortedRows.map((r) => r.map((c) => c.value));
  }, [filteredSortedRows]);

  // 合計は、"1.2万" のような表示ではなく元の値で計算する。日付や真偽値は数えない
  const hasSelection = Boolean(tab?.selectedAnchor);
  const statRows = useMemo(
    () =>
      hasSelection
        ? filteredSortedRows.map((r) =>
            r.map((c) => (c.cell_type === "number" || c.cell_type === "integer" ? c.raw : ""))
          )
        : [],
    [hasSelection, filteredSortedRows]
  );

  const getCellStyle = useCallback(
    (rowIdx: number, colIdx: number): React.CSSProperties => {
      const cell = filteredSortedRows[rowIdx]?.[colIdx];
      if (!cell) return {};
      return getCellStyleByType(cell.cell_type);
    },
    [filteredSortedRows]
  );

  // 検索ハイライト
  const searchIsOpen = useSearchStore((s) => s.isOpen);
  const searchQuery = useSearchStore((s) => s.query);
  const searchUseRegex = useSearchStore((s) => s.options.useRegex);
  const searchCaseSensitive = useSearchStore((s) => s.options.caseSensitive);
  const cellMatches = useSearchStore((s) => s.cellMatches);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const jumpSeq = useSearchStore((s) => s.jumpSeq);
  const scrollToRowRef = useRef<((index: number, col?: number) => void) | null>(null);

  // フォルダ内検索で選んだセルが別のシートにあれば、そのシートへ切り替える。
  // その後は利用者が自由にシートを移れるよう、1 回の移動につき 1 度だけ行う
  const switchedSeqRef = useRef(0);
  const sheetLoaded = Boolean(tab?.sheetData) && !tab?.isLoading;
  useEffect(() => {
    if (!isActive || !sheetLoaded || switchedSeqRef.current === jumpSeq) return;
    switchedSeqRef.current = jumpSeq;
    const sheet = jumpPlace(filePath, "cell")?.sheet;
    if (!sheet) return;
    if (tab?.info?.sheets.some((s) => s.name === sheet)) handleSheetSelect(sheet);
  }, [isActive, sheetLoaded, jumpSeq, filePath, tab?.info, handleSheetSelect]);

  useEffect(() => {
    if (!isActive) return;
    if (!searchIsOpen || !searchQuery) {
      useSearchStore.getState().setCellMatches([]);
      return;
    }
    const regex = buildRegex(searchQuery, { useRegex: searchUseRegex, caseSensitive: searchCaseSensitive });
    if (!regex) {
      useSearchStore.getState().setCellMatches([]);
      return;
    }
    const matches: CellMatch[] = [];
    for (let r = 0; r < displayRows.length; r++) {
      for (let c = 0; c < headers.length; c++) {
        regex.lastIndex = 0;
        if (regex.test(displayRows[r][c] ?? "")) matches.push({ row: r, col: c });
      }
    }
    let index = 0;
    const place = jumpPlace(filePath, "cell");
    // シートの切り替えを待っている間は、まだ探さない
    if (place && place.row !== null && sheetLoaded && place.sheet === tab?.activeSheetName) {
      const target = place.row + 1;
      const found = matches.findIndex((m) => m.col === place.col && rowNumbers[m.row] === target);
      index = Math.max(found, 0);
      // 固定行は常に見えているので、移動しなくてよい
      if (found < 0 && target > frozenDisplayRows.length) {
        notifyJumpMissed(
          filters.length > 0
            ? "絞り込みで隠れている行です。絞り込みを解除すると表示できます"
            : "この箇所は表示できる範囲の外にあるか、検索した後にファイルが変わっています"
        );
      }
    }
    useSearchStore.getState().setCellMatches(matches, index);
  }, [isActive, searchIsOpen, searchQuery, searchUseRegex, searchCaseSensitive, displayRows, headers,
    jumpSeq, filePath, sheetLoaded, tab?.activeSheetName, rowNumbers, frozenDisplayRows, filters]);

  useEffect(() => {
    if (!isActive) return;
    const match = cellMatches[currentMatchIndex];
    if (match) scrollToRowRef.current?.(match.row, match.col);
  }, [isActive, currentMatchIndex, cellMatches]);

  // 同じ値を追って移ってきたら、シートを切り替えてから、そのセルを選んで見える位置へ動かす
  const traceSeq = useTraceStore((s) => s.jumpSeq);
  useEffect(() => {
    const trace = useTraceStore.getState();
    if (!isActive || !sheetLoaded || !trace.jumping) return;
    const place = currentPlace(trace, tabId);
    if (place?.kind !== "cell" || place.row === null) return;
    const hasSheet = tab?.info?.sheets.some((s) => s.name === place.sheet);
    if (hasSheet && place.sheet !== tab?.activeSheetName) {
      handleSheetSelect(place.sheet!);
      return;
    }
    trace.finishJump();
    // 固定行は常に見えている
    if (place.row < frozenDisplayRows.length) return;
    const row = rowNumbers.indexOf(place.row + 1);
    if (row < 0) {
      showInfo(
        filters.length > 0
          ? "絞り込みで隠れている行です。絞り込みを解除すると表示できます"
          : "この箇所は表示できる範囲の外にあります"
      );
      return;
    }
    const cell = { row, col: place.col };
    useXlsxStore.getState().setSelection(tabId, cell, cell);
    scrollToRowRef.current?.(row, place.col);
  }, [isActive, sheetLoaded, traceSeq, tabId, tab?.info, tab?.activeSheetName, handleSheetSelect,
    rowNumbers, frozenDisplayRows, filters]);

  // 行番号の指定 (book.xlsx:120)。番号は、左端に出ている行番号で数える
  useEffect(() => {
    if (!isActive || !sheetLoaded) return;
    const place = jumpPlace(filePath, "line");
    if (!place) return;
    if (place.sheet && place.sheet !== tab?.activeSheetName && tab?.info?.sheets.some((s) => s.name === place.sheet)) {
      handleSheetSelect(place.sheet);
      return;
    }
    // 残しておくと、読み直すたびにこの行へ引き戻してしまう
    useSearchStore.setState({ jump: null });
    const last = tab?.sheetData?.rows.length ?? 0;
    if (last === 0) return;
    const end = headers.length - 1;
    const [left, right] = place.cols ?? [0, end];
    if (place.line >= last) showInfo(`このシートで表示できるのは ${last.toLocaleString()} 行目までです`);
    const target = Math.min(place.line, last - 1);
    // 固定行は常に見えている
    if (target < frozenDisplayRows.length) return;
    const row = rowNumbers.indexOf(target + 1);
    if (row < 0) {
      showInfo("絞り込みで隠れている行です。絞り込みを解除すると表示できます");
      return;
    }
    useXlsxStore.getState().setSelection(tabId, { row, col: Math.min(left, end) }, { row, col: Math.min(right, end) });
    scrollToRowRef.current?.(row, place.cols?.[0]);
  }, [isActive, sheetLoaded, jumpSeq, tabId, filePath, tab?.sheetData, tab?.activeSheetName, tab?.info, handleSheetSelect, rowNumbers, frozenDisplayRows, headers]);

  // 前の場所へ戻るときなどに、指定されたシートへ切り替える
  const wantedSheet = tab?.wantedSheet;
  useEffect(() => {
    if (!wantedSheet || !sheetLoaded) return;
    useXlsxStore.getState().wantSheet(tabId, null);
    if (tab?.info?.sheets.some((s) => s.name === wantedSheet)) handleSheetSelect(wantedSheet);
  }, [wantedSheet, sheetLoaded, tabId, tab?.info, handleSheetSelect]);

  const searchMatchSet = useMemo(() => {
    const set = new Set<string>();
    for (const m of cellMatches) set.add(`${m.row}:${m.col}`);
    return set;
  }, [cellMatches]);

  const currentSearchMatch = cellMatches[currentMatchIndex] ?? null;

  const getCellStyleComposed = useCallback(
    (rowIdx: number, colIdx: number): React.CSSProperties => {
      const base = getCellStyle(rowIdx, colIdx);
      if (currentSearchMatch?.row === rowIdx && currentSearchMatch?.col === colIdx)
        return { ...base, backgroundColor: "#f59e0b", color: "#000000" };
      if (searchMatchSet.has(`${rowIdx}:${colIdx}`))
        return { ...base, backgroundColor: "rgba(254,240,138,0.4)" };
      return base;
    },
    [getCellStyle, searchMatchSet, currentSearchMatch]
  );

  const handleSort = useCallback(
    (colIndex: number) => {
      const { setSort } = useXlsxStore.getState();
      const current = tab?.sort;
      if (!current || current.columnIndex !== colIndex) {
        setSort(tabId, { columnIndex: colIndex, direction: "asc" });
      } else if (current.direction === "asc") {
        setSort(tabId, { columnIndex: colIndex, direction: "desc" });
      } else {
        setSort(tabId, null);
      }
    },
    [tabId, tab?.sort]
  );

  const handleColumnResize = useCallback(
    (colIndex: number, width: number) => {
      useXlsxStore.getState().setColumnWidth(tabId, colIndex, width);
    },
    [tabId]
  );

  const handleCellClick = useCallback(
    (row: number, col: number, shift: boolean) => {
      const { setSelection } = useXlsxStore.getState();
      if (shift && tab?.selectedAnchor) {
        setSelection(tabId, tab.selectedAnchor, { row, col });
      } else {
        setSelection(tabId, { row, col }, null);
      }
    },
    [tabId, tab?.selectedAnchor]
  );

  // 前回読んだ後の変化の印。シートごとに比べる
  const sheetData = tab?.sheetData;
  useEffect(() => {
    if (!sheetData) return;
    const target = { path: filePath, part: sheetData.name };
    void useReadMarksStore.getState().load(tabId, target, { units: sheetData.rows.map(hashRow) });
  }, [tabId, filePath, sheetData]);
  const marks = useTableMarks({
    tabId,
    fixedCount: frozenDisplayRows.length,
    positionOf: useCallback((index: number) => rowNumbers[index] - 1, [rowNumbers]),
    indexOf: (position) => rowNumbers.indexOf(position + 1),
    rowAt: (index) => displayRows[index],
    onReveal: (row) => {
      useXlsxStore.getState().setSelection(tabId, { row, col: 0 }, null);
      scrollToRowRef.current?.(row);
    },
  });

  const summaryOpen = useSummaryStore((s) => s.isOpen);
  const chartOpen = useChartStore((s) => s.open[tabId] ?? false);
  const chartTable = useMemo(
    () => (chartOpen && sheetData ? xlsxChartTable(sheetData, view) : null),
    [chartOpen, sheetData, view]
  );
  const columnNames = useMemo(() => (sheetData ? xlsxColumnNames(sheetData) : []), [sheetData]);
  const applyFilters = (next: FilterCondition[]) => {
    // 行の並びが変わるので、選択を残すと別の行を指してしまう
    useXlsxStore.getState().setSelection(tabId, null, null);
    useXlsxStore.getState().setFilters(tabId, next);
  };
  const isCommented = useCellComments(filePath, tab?.activeSheetName ?? null);
  const { onRowContextMenu, rowCopyMenu } = useRowCopyMenu({
    columnCount: headers.length,
    selectedAnchor: tab?.selectedAnchor ?? null,
    selectedFocus: tab?.selectedFocus ?? null,
    onSelect: (anchor, focus) => useXlsxStore.getState().setSelection(tabId, anchor, focus),
    loadTable: (first, last) =>
      xlsxCopyTable({
        sheetRows: tab?.sheetData?.rows ?? [],
        freezeRows: tab?.sheetData?.freeze_pane.rows ?? 0,
        rowNumbers: rowNumbers.slice(first, last + 1),
        name: tab?.activeSheetName ?? "",
      }),
    valueAt: (row, col) => displayRows[row]?.[col],
    onSchema: () => void openSchema({ id: tabId, filePath }),
    commentOn: (range) => commentOnCells({ id: tabId, filePath, format: "xlsx" }, range),
    filterItems: (row, col) => {
      if (!displayRows[row]) return [];
      const cell = { column: headers[col], columnIndex: col, value: displayRows[row][col] ?? "" };
      return cellFilterItems(cell, filters, applyFilters);
    },
  });

  const handleFilterClick = useCallback(
    (colIndex: number, anchorRect: DOMRect) => {
      setFilterPopover({ column: headers[colIndex], columnIndex: colIndex, anchorRect });
    },
    [headers]
  );

  const handleFilterApply = useCallback(
    (cond: FilterCondition) => {
      // 絞り込みの欄には、その列の最初の条件が出ている。同じ列のほかの条件は残す
      const current = tab?.filters ?? [];
      const edited = current.find((f) => f.column === cond.column) ?? null;
      useXlsxStore.getState().setFilters(tabId, putFilter(current, cond, edited));
      setFilterPopover(null);
    },
    [tabId, tab?.filters]
  );

  const handleFilterClear = useCallback(
    (target: FilterCondition) => {
      useXlsxStore.getState().setFilters(
        tabId,
        (tab?.filters ?? []).filter((f) => f !== target)
      );
      setFilterPopover(null);
    },
    [tabId, tab?.filters]
  );

  const handleClearAllFilters = useCallback(() => {
    useXlsxStore.getState().clearFilters(tabId);
  }, [tabId]);

  const handleExport = useCallback(async () => {
    try {
      const outputPath = await save({
        filters: [{ name: "CSV", extensions: ["csv"] }],
        defaultPath: "export.csv",
      });
      if (!outputPath) return;
      await invoke("export_xlsx_sheet_as_csv", {
        path: filePath,
        sheetName: tab?.activeSheetName ?? "",
        outputPath,
        conditions: filters,
      });
      showInfo("CSV を書き出しました");
    } catch (err) {
      showError(`XLSX エクスポートに失敗しました: ${String(err)}`);
    }
  }, [filePath, tab?.activeSheetName, filters]);

  if (!tab) return null;

  if (tab.isLoading) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-sm"
        style={{ color: "var(--text-secondary)", backgroundColor: "var(--viewer-bg)" }}
      >
        読み込み中...
      </div>
    );
  }

  if (tab.error) {
    // シートの読み込みだけ失敗した場合も、シートタブから別のシートへ移れるようにする
    return (
      <div
        className="flex flex-col flex-1 overflow-hidden"
        style={{ backgroundColor: "var(--viewer-bg)" }}
      >
        <div
          className="flex-1 flex items-center justify-center text-sm"
          style={{ color: "var(--danger)" }}
        >
          エラー: {tab.error}
        </div>
        <SheetTabs
          sheets={tab.info?.sheets ?? []}
          activeSheetName={tab.activeSheetName}
          onSheetSelect={handleSheetSelect}
        />
      </div>
    );
  }

  if (!tab.sheetData) return null;

  const freezeCols = tab.sheetData.freeze_pane.cols;
  const freezeRowCount = tab.sheetData.freeze_pane.rows;
  const loadedRows = tab.sheetData.rows.length;
  const loadedCols = tab.sheetData.loaded_cols ?? tab.sheetData.total_cols;
  const popoverFilter = filterPopover
    ? (filters.find((f) => f.column === filterPopover.column) ?? null)
    : null;

  return (
    <div
      className="flex flex-col flex-1 overflow-hidden"
      style={{ backgroundColor: "var(--viewer-bg)" }}
    >
      <ActiveFiltersBar
        filters={filters}
        filePath={filePath}
        onClearFilter={handleFilterClear}
        onClearAll={handleClearAllFilters}
        onExport={handleExport}
      />
      {(loadedRows < tab.sheetData.total_rows || loadedCols < tab.sheetData.total_cols) && (
        <div
          className="px-3 py-1 text-xs shrink-0"
          style={{ color: "var(--text-secondary)", backgroundColor: "var(--toolbar-bg)", borderBottom: "1px solid var(--border-color)" }}
        >
          先頭 {loadedRows.toLocaleString()} 行 × {loadedCols.toLocaleString()} 列を表示（全{" "}
          {tab.sheetData.total_rows.toLocaleString()} 行 × {tab.sheetData.total_cols.toLocaleString()} 列）
        </div>
      )}
      <div className="flex flex-1 min-h-0">
        {chartTable ? (
          <ChartView
            chartKey={tabId}
            table={chartTable}
            partial={loadedRows < tab.sheetData.total_rows ? `先頭の ${loadedRows.toLocaleString()} 行だけのグラフです（全 ${tab.sheetData.total_rows.toLocaleString()} 行）` : null}
            fileName={`${fileStem(filePath)}_${tab.sheetData.name}`}
          />
        ) : <VirtualTable
          headers={headers}
          rows={displayRows}
          rowNumbers={rowNumbers}
          totalRows={displayRows.length}
          columnWidths={tab.columnWidths}
          layoutKey={tab.activeSheetName ?? ""}
          sort={
            tab.sort
              ? { columnIndex: tab.sort.columnIndex, direction: tab.sort.direction }
              : null
          }
          pinnedCount={freezeCols}
          selectedAnchor={tab.selectedAnchor}
          selectedFocus={tab.selectedFocus}
          onSort={handleSort}
          onColumnResize={handleColumnResize}
          onCellClick={handleCellClick}
          onSelect={(anchor, focus) => useXlsxStore.getState().setSelection(tabId, anchor, focus)}
          onRowContextMenu={onRowContextMenu}
          frozenRows={frozenDisplayRows}
          frozenRowCount={freezeRowCount}
          getCellStyle={getCellStyleComposed}
          scrollToRowRef={scrollToRowRef}
          filters={filters}
          onFilterClick={handleFilterClick}
          initialScroll={tab.scroll}
          onScrollKeep={keepScroll}
          isCommented={isCommented}
          unreadOfRow={marks.unreadOfRow}
          unreadOfFrozen={marks.unreadOfFixed}
          visibleRowsRef={marks.visibleRowsRef}
        />}
        {summaryOpen && (
          <ColumnSummary
            path={filePath}
            delimiter={null}
            sheet={tab.sheetData.name}
            version={0}
            names={columnNames}
            filterNames={headers}
            filters={filters}
            isActive={isActive}
            onFilter={applyFilters}
          />
        )}
      </div>
      {rowCopyMenu}
      {filterPopover && (
        <FilterPopover
          column={filterPopover.column}
          columnIndex={filterPopover.columnIndex}
          anchorRect={filterPopover.anchorRect}
          existing={popoverFilter}
          onApply={handleFilterApply}
          onClear={() => {
            if (popoverFilter) handleFilterClear(popoverFilter);
          }}
          onClose={() => setFilterPopover(null)}
        />
      )}
      <StatusBar
        onSummary={toggleSummary}
        summaryOpen={summaryOpen}
        onChart={() => toggleChart(tabId)}
        chartOpen={chartOpen}
        totalRows={tab.sheetData.total_rows}
        filteredCount={filters.length > 0 ? displayRows.length : null}
        columns={tab.sheetData.total_cols}
        loadedRows={tab.sheetData.total_rows}
        selectedAnchor={tab.selectedAnchor}
        selectedFocus={tab.selectedFocus}
        displayRows={statRows}
        onExport={filters.length === 0 ? () => void handleExport() : undefined}
      />
      <SheetTabs
        sheets={tab.info?.sheets ?? []}
        activeSheetName={tab.activeSheetName}
        onSheetSelect={handleSheetSelect}
      />
    </div>
  );
}
