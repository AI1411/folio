import { useEffect, useCallback, useMemo, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useCsvStore } from "../../stores/csvStore";
import { useReadMarksStore } from "../../stores/readMarksStore";
import { useSearchStore } from "../../stores/searchStore";
import { showError, showInfo, showWarning } from "../../stores/toastStore";
import { cellFilterItems, putFilter } from "../../lib/cellFilter";
import { csvDelimiter } from "../../lib/csvDelimiter";
import { csvCopyTable } from "../../lib/rowFormats";
import { jumpPlace, notifyJumpMissed } from "../../lib/searchJump";
import type { CellMatch } from "../../stores/searchStore";
import { currentPlace, useTraceStore } from "../../stores/traceStore";
import { exportCsv } from "../../lib/exportCsv";
import { useSettingsStore, ZOOM_DEFAULT } from "../../stores/settingsStore";
import { VirtualTable, rowHeightAt } from "./VirtualTable";
import { FilterPopover } from "./FilterPopover";
import { ActiveFiltersBar } from "./ActiveFiltersBar";
import { ChartView } from "../chart/ChartView";
import { toggleChart, useChartStore } from "../../stores/chartStore";
import { useChartRows } from "../../hooks/useChartRows";
import { fileStem } from "../../lib/fileStem";
import { ParquetInfoDialog } from "./ParquetInfoDialog";
import { isParquetPath } from "../../lib/fileCommands";
import { ColumnSummary } from "./ColumnSummary";
import { toggleSummary, useSummaryStore } from "../../stores/summaryStore";
import { StatusBar } from "./StatusBar";
import { useTableMarks } from "../../hooks/useTableMarks";
import { openSchema } from "../../stores/schemaStore";
import { useCellComments } from "../../hooks/useCellComments";
import { commentOnCells } from "../../lib/commentOnCells";
import { useRowCopyMenu } from "./useRowCopyMenu";
import type { CsvData, CsvChunk, FilterCondition, ScrollPosition } from "../../types";
import type React from "react";

const CHUNK_SIZE = 200;
const INITIAL_LIMIT = 100;

interface CsvViewerProps {
  tabId: string;
  filePath: string;
  isActive?: boolean;
  /** 増えるたびに、ファイルを読み直す */
  reloadCount?: number;
  /** JSON を表にしたもの。区切り文字は無く、変化の印は元のテキストの行に付ける */
  embedded?: boolean;
}

export function CsvViewer({ tabId, filePath, isActive = true, reloadCount = 0, embedded = false }: CsvViewerProps) {
  const tabState = useCsvStore((s) => s.tabs[tabId]);
  /** このビューアが最後に読み込んだときの reloadCount */
  const loadedCountRef = useRef<number | null>(null);

  // フィルタポップオーバーの表示状態
  const [filterColIndex, setFilterColIndex] = useState<number | null>(null);
  const [filterAnchorRect, setFilterAnchorRect] = useState<DOMRect | null>(null);

  // 初期化 & 索引付き読み込み（Rust 側で CsvIndex を構築・キャッシュ）
  useEffect(() => {
    const { initTab, setFilePath, setLoading, setData, setError } =
      useCsvStore.getState();
    // 表示中の表を読み直すときは、今の行を出したまま入れ替えて、選択やスクロール位置を保つ
    const shownTab = useCsvStore.getState().tabs[tabId];
    const refreshing =
      loadedCountRef.current !== null && loadedCountRef.current !== reloadCount && Boolean(shownTab?.data) && !shownTab.error;
    loadedCountRef.current = reloadCount;
    let cancelled = false;
    if (!refreshing) {
      initTab(tabId);
      setFilePath(tabId, filePath);
      setLoading(tabId, true);
    }
    const t0 = performance.now();
    const delimiter = csvDelimiter(filePath);
    // 再読み込みでは、引き継いだスクロール位置の行までまとめて読む。先頭の 100 行だけだと、
    // 続きを 200 行ずつ読み足す間、表示位置の行が空のままになる。
    // 並べ替えや絞り込みを引き継ぐときは、適用し直した結果が全行を返すので読み足さない
    const kept = useCsvStore.getState().tabs[tabId];
    const keepsView = Boolean(kept?.sort) || (kept?.filters.length ?? 0) > 0;
    const keptRow = keepsView ? 0 : Math.floor(
      (kept?.scroll?.top ?? 0) / rowHeightAt(useSettingsStore.getState().zoomLevel / ZOOM_DEFAULT)
    );
    const limit = refreshing ? Math.max(INITIAL_LIMIT, shownTab.loadedRows) : INITIAL_LIMIT + keptRow;
    invoke<CsvData>("read_csv", { path: filePath, delimiter, limit })
      .then((data) => {
        if (cancelled) return;
        console.info(`[perf] read_csv (indexed): ${(performance.now() - t0).toFixed(1)}ms`);
        const { headers } = shownTab?.data ?? data;
        // 列が同じなら見出しの配列も使い回し、列幅を決め直さない
        const sameHeaders = headers.length === data.headers.length && headers.every((h, i) => h === data.headers[i]);
        setData(tabId, refreshing && sameHeaders ? { ...data, headers } : data);
        if (!embedded) void useReadMarksStore.getState().load(tabId, { path: filePath, part: "" }, { delimiter: delimiter ?? null });
        return reapplyKeptView(data.headers);
      })
      .then(() => {
        // 行が減って、選んでいた行が無くなっていたら選択を外す
        const tab = useCsvStore.getState().tabs[tabId];
        if (cancelled || !refreshing || !tab?.data || !tab.selectedAnchor || !tab.selectedFocus) return;
        const rowCount = (tab.sortedRows ?? tab.filteredRows)?.length ?? tab.data.meta.total_rows;
        const { selectedAnchor: a, selectedFocus: f } = tab;
        if (Math.max(a.row, f.row) >= rowCount || Math.max(a.col, f.col) >= tab.data.headers.length) {
          useCsvStore.getState().setSelection(tabId, null, null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (refreshing) showWarning(`最新の内容を読み込めませんでした: ${String(err)}`);
        else setError(tabId, String(err));
      });

    // 再読み込みで引き継いだ並べ替えと絞り込みを、読み直したデータに適用し直す
    async function reapplyKeptView(headers: string[]) {
      const store = useCsvStore.getState();
      const kept = store.tabs[tabId];
      if (!kept || (kept.filters.length === 0 && !kept.sort)) return;
      const reset = () => {
        useCsvStore.getState().clearFilters(tabId);
        useCsvStore.getState().setSort(tabId, null);
      };
      // ファイルの列が変わって当てはまらなくなったものは捨てる
      const filters = kept.filters.filter((f) =>
        f.column_index != null ? headers[f.column_index] === f.column : headers.includes(f.column)
      );
      const sort = kept.sort && kept.sort.columnIndex < headers.length ? kept.sort : null;
      if (filters.length === 0 && !sort) return reset();
      try {
        const result = sort
          ? await invoke<CsvData>("sort_csv", {
              path: filePath,
              delimiter,
              columnIndex: sort.columnIndex,
              ascending: sort.direction === "asc",
              conditions: filters.length > 0 ? filters : null,
            })
          : await invoke<CsvData>("filter_csv", { path: filePath, delimiter, conditions: filters });
        if (cancelled) return;
        store.setSort(tabId, sort);
        store.setFilters(tabId, filters, sort && filters.length === 0 ? null : result.rows, result.source_rows);
        if (sort) store.setSortedRows(tabId, result.rows, result.source_rows);
      } catch {
        // 外したままにしないと、並べ替え中とみなされて続きの行が読み込まれない
        if (!cancelled) reset();
      }
    }
    return () => { cancelled = true; };
  }, [tabId, filePath, reloadCount, embedded]);

  const keepScroll = useCallback(
    (position: ScrollPosition) => useCsvStore.getState().keepScroll(tabId, position),
    [tabId]
  );

  // チャンク追加読み込み（索引シーク。フィルタ / ソート中は全行取得済みなので無効）
  const handleScrollEnd = useCallback(() => {
    const tab = useCsvStore.getState().tabs[tabId];
    if (!tab || tab.isLoadingChunk || !tab.data) return;
    if (tab.filters.length > 0 || tab.sort || tab.sortedRows) return;
    if (tab.loadedRows >= tab.data.meta.total_rows) return;

    const { setLoadingChunk, appendRows } = useCsvStore.getState();
    setLoadingChunk(tabId, true);
    const t0 = performance.now();
    invoke<CsvChunk>("read_csv_chunk", {
      path: filePath,
      delimiter: csvDelimiter(filePath),
      offset: tab.loadedRows,
      limit: CHUNK_SIZE,
    })
      .then((chunk) => {
        console.info(
          `[perf] read_csv_chunk offset=${chunk.offset}: ${(performance.now() - t0).toFixed(1)}ms`
        );
        // 待つ間に全行を読み込んでいたら、同じ行を重ねて足さない
        if (useCsvStore.getState().tabs[tabId]?.loadedRows === chunk.offset) {
          appendRows(tabId, chunk.rows, chunk.total_rows);
        } else {
          setLoadingChunk(tabId, false);
        }
      })
      .catch(() => setLoadingChunk(tabId, false));
  }, [tabId, filePath]);

  // ソート切り替え（Rust sort_csv で全行ソート）
  const handleSort = useCallback(
    async (colIndex: number) => {
      const store = useCsvStore.getState();
      const tab = store.tabs[tabId];
      if (!tab) return;

      const current = tab.sort;
      let next: { columnIndex: number; direction: "asc" | "desc" } | null;
      if (!current || current.columnIndex !== colIndex) {
        next = { columnIndex: colIndex, direction: "asc" };
      } else if (current.direction === "asc") {
        next = { columnIndex: colIndex, direction: "desc" };
      } else {
        next = null;
      }

      if (!next) {
        store.setSort(tabId, null);
        return;
      }

      store.setSorting(tabId, true);
      store.setSort(tabId, next);
      try {
        const data = await invoke<CsvData>("sort_csv", {
          path: filePath,
          delimiter: csvDelimiter(filePath),
          columnIndex: next.columnIndex,
          ascending: next.direction === "asc",
          conditions: tab.filters.length > 0 ? tab.filters : null,
        });
        useCsvStore.getState().setSortedRows(tabId, data.rows, data.source_rows);
      } catch (err) {
        useCsvStore.getState().setSorting(tabId, false);
        useCsvStore.getState().setSort(tabId, null);
        showError(`ソートに失敗しました: ${String(err)}`);
      }
    },
    [tabId, filePath]
  );

  // セル選択（shift クリックで範囲選択）
  const handleCellClick = useCallback(
    (row: number, col: number, shift: boolean) => {
      const { setSelection } = useCsvStore.getState();
      const tab = useCsvStore.getState().tabs[tabId];
      if (!tab) return;
      if (shift && tab.selectedAnchor) {
        setSelection(tabId, tab.selectedAnchor, { row, col });
      } else {
        setSelection(tabId, { row, col }, { row, col });
      }
    },
    [tabId]
  );

  // フィルタアイコンクリック
  const handleFilterClick = useCallback(
    (colIndex: number, anchorRect: DOMRect) => {
      setFilterColIndex(colIndex);
      setFilterAnchorRect(anchorRect);
    },
    []
  );

  // フィルタ適用後にソートが有効なら sort_csv、なければ filter_csv
  const applyFiltersWithOptionalSort = useCallback(
    async (newFilters: FilterCondition[]) => {
      const tab = useCsvStore.getState().tabs[tabId];
      if (!tab?.data) return;
      const { setFiltering, setFilters, setSorting, setSortedRows } =
        useCsvStore.getState();

      setFiltering(tabId, true);
      try {
        const delimiter = csvDelimiter(filePath);
        if (tab.sort) {
          setSorting(tabId, true);
          const data = await invoke<CsvData>("sort_csv", {
            path: filePath,
            delimiter,
            columnIndex: tab.sort.columnIndex,
            ascending: tab.sort.direction === "asc",
            conditions: newFilters.length > 0 ? newFilters : null,
          });
          setFilters(
            tabId,
            newFilters,
            newFilters.length > 0 ? data.rows : null,
            data.source_rows
          );
          setSortedRows(tabId, data.rows, data.source_rows);
        } else {
          const data = await invoke<CsvData>("filter_csv", {
            path: filePath,
            delimiter,
            conditions: newFilters,
          });
          setFilters(tabId, newFilters, data.rows, data.source_rows);
        }
      } catch (err) {
        setFiltering(tabId, false);
        setSorting(tabId, false);
        showError(`フィルタの適用に失敗しました: ${String(err)}`);
      }
    },
    [tabId, filePath]
  );

  // フィルタ適用（列番号付き。Rust filter_csv / sort_csv を呼び出して結果を store に保存）
  const handleFilterApply = useCallback(
    async (cond: FilterCondition) => {
      const tab = useCsvStore.getState().tabs[tabId];
      if (!tab?.data) return;
      const colIdx =
        cond.column_index ??
        filterColIndex ??
        tab.data.headers.indexOf(cond.column);
      const withIndex: FilterCondition = {
        ...cond,
        column_index: colIdx >= 0 ? colIdx : undefined,
      };
      // 絞り込みの欄には、その列の最初の条件が出ている。同じ列のほかの条件は残す
      const edited = tab.filters.find((f) => f.column_index === withIndex.column_index) ?? null;
      await applyFiltersWithOptionalSort(putFilter(tab.filters, withIndex, edited));
    },
    [tabId, filterColIndex, applyFiltersWithOptionalSort]
  );

  // 単一列フィルタのクリア（同じ名前の列があり得るので、列名ではなく条件そのもので特定する）
  const handleFilterClear = useCallback(
    async (target: FilterCondition) => {
      const tab = useCsvStore.getState().tabs[tabId];
      if (!tab) return;
      const { clearFilters, setSort, setSortedRows, setSorting } =
        useCsvStore.getState();

      const newFilters = tab.filters.filter((f) => f !== target);
      if (newFilters.length === 0) {
        clearFilters(tabId);
        // ソートが残っていれば全行で再ソート
        if (tab.sort) {
          setSorting(tabId, true);
          try {
            const data = await invoke<CsvData>("sort_csv", {
              path: filePath,
              delimiter: csvDelimiter(filePath),
              columnIndex: tab.sort.columnIndex,
              ascending: tab.sort.direction === "asc",
              conditions: null,
            });
            setSortedRows(tabId, data.rows, data.source_rows);
          } catch (err) {
            setSorting(tabId, false);
            setSort(tabId, null);
            showError(`ソートの再適用に失敗しました: ${String(err)}`);
          }
        }
        return;
      }

      await applyFiltersWithOptionalSort(newFilters);
    },
    [tabId, filePath, applyFiltersWithOptionalSort]
  );

  // 全フィルタのクリア
  const handleClearAllFilters = useCallback(async () => {
    const tab = useCsvStore.getState().tabs[tabId];
    useCsvStore.getState().clearFilters(tabId);
    if (!tab?.sort) return;
    const { setSorting, setSortedRows, setSort } = useCsvStore.getState();
    setSorting(tabId, true);
    try {
      const data = await invoke<CsvData>("sort_csv", {
        path: filePath,
        delimiter: csvDelimiter(filePath),
        columnIndex: tab.sort.columnIndex,
        ascending: tab.sort.direction === "asc",
        conditions: null,
      });
      setSortedRows(tabId, data.rows, data.source_rows);
    } catch (err) {
      setSorting(tabId, false);
      setSort(tabId, null);
      showError(`ソートの再適用に失敗しました: ${String(err)}`);
    }
  }, [tabId, filePath]);

  // 表示行（ソート結果 → フィルタ結果 → チャンク読み込み行）
  const displayRows = useMemo(() => {
    if (!tabState?.data) return [];
    return tabState.sortedRows ?? tabState.filteredRows ?? tabState.data.rows;
  }, [tabState?.data, tabState?.filteredRows, tabState?.sortedRows]);

  // 並べ替え・絞り込み後も、各行には元ファイルでの行番号を表示する
  const rowNumbers = useMemo(() => {
    const sourceRows = tabState?.sortedRows
      ? tabState.sortedSourceRows
      : tabState?.filteredRows
        ? tabState.filteredSourceRows
        : null;
    return sourceRows?.map((i) => i + 1);
  }, [
    tabState?.sortedRows,
    tabState?.sortedSourceRows,
    tabState?.filteredRows,
    tabState?.filteredSourceRows,
  ]);

  /** 表示順の first 行目から last 行目まで。まだ読み込んでいない行はファイルから読む */
  const loadRows = async (first: number, last: number): Promise<string[][]> => {
    const isPartial = !tabState?.sortedRows && !tabState?.filteredRows;
    if (!isPartial || last < displayRows.length) return displayRows.slice(first, last + 1);
    const chunk = await invoke<CsvChunk>("read_csv_chunk", {
      path: filePath,
      delimiter: csvDelimiter(filePath),
      offset: first,
      limit: last - first + 1,
    });
    return chunk.rows;
  };

  // 読み込んでいない行まで選んだら、合計を出せるよう全行を読む
  const selectedLast = Math.max(tabState?.selectedAnchor?.row ?? -1, tabState?.selectedFocus?.row ?? -1);
  const needsAllRows =
    Boolean(tabState?.data) &&
    !tabState?.sort &&
    !tabState?.filteredRows &&
    selectedLast >= displayRows.length;
  useEffect(() => {
    if (!needsAllRows) return;
    let cancelled = false;
    invoke<CsvData>("filter_csv", { path: filePath, delimiter: csvDelimiter(filePath), conditions: [] })
      .then((all) => {
        const data = useCsvStore.getState().tabs[tabId]?.data;
        if (cancelled || !data) return;
        useCsvStore.getState().setData(tabId, {
          ...data,
          rows: all.rows,
          meta: { ...data.meta, total_rows: all.meta.total_rows },
        });
      })
      .catch((err) => !cancelled && showError(`行の読み込みに失敗しました: ${String(err)}`));
    return () => {
      cancelled = true;
    };
  }, [needsAllRows, tabId, filePath]);

  // 前回読んだ後の変化の印。0 番目が見出しなので、データ行の位置は行番号と同じになる
  const marks = useTableMarks({
    tabId,
    enabled: !embedded,
    fixedCount: 1,
    positionOf: useCallback((index: number) => rowNumbers?.[index] ?? index + 1, [rowNumbers]),
    indexOf: (position) => (rowNumbers ? rowNumbers.indexOf(position) : position - 1),
    rowAt: (index) => displayRows[index],
    onReveal: (row) => {
      // まだ読み込んでいない行も、選ぶと読み込まれる
      useCsvStore.getState().setSelection(tabId, { row, col: 0 }, { row, col: 0 });
      scrollToRowRef.current?.(row);
    },
  });

  const isParquet = isParquetPath(filePath);
  const [infoOpen, setInfoOpen] = useState(false);
  const closeInfo = useCallback(() => setInfoOpen(false), []);
  const summaryOpen = useSummaryStore((s) => s.isOpen);
  const chartOpen = useChartStore((s) => s.open[tabId] ?? false);
  const chartTable = useChartRows(
    { path: filePath, delimiter: csvDelimiter(filePath) },
    tabState?.data ?? null,
    tabState?.sortedRows ?? tabState?.filteredRows ?? null,
    chartOpen && isActive
  );
  const applyFilters = (next: FilterCondition[]) => {
    // 行の並びが変わるので、選択を残すと別の行を指してしまう
    useCsvStore.getState().setSelection(tabId, null, null);
    // 条件が無くなったときは、読み足しながら見せる普段の形に戻す
    void (next.length > 0 ? applyFiltersWithOptionalSort(next) : handleClearAllFilters());
  };
  const { onRowContextMenu, rowCopyMenu } = useRowCopyMenu({
    columnCount: tabState?.data?.headers.length ?? 0,
    selectedAnchor: tabState?.selectedAnchor ?? null,
    selectedFocus: tabState?.selectedFocus ?? null,
    onSelect: (anchor, focus) => useCsvStore.getState().setSelection(tabId, anchor, focus),
    loadTable: async (first, last) => {
      const rows = await loadRows(first, last);
      const fileName = filePath.split(/[\\/]/).pop() ?? "";
      return csvCopyTable(tabState?.data?.headers ?? [], rows, fileName.replace(/\.[^.]+$/, ""));
    },
    valueAt: (row, col) => displayRows[row]?.[col],
    onSchema: () => void openSchema({ id: tabId, filePath }),
    commentOn: embedded ? undefined : (range) => commentOnCells({ id: tabId, filePath, format: "csv" }, range),
    filterItems: (row, col) => {
      const value = displayRows[row]?.[col];
      if (!tabState?.data || value === undefined) return [];
      const cell = { column: tabState.data.headers[col], columnIndex: col, value };
      return cellFilterItems(cell, tabState.filters, applyFilters);
    },
  });

  const isCommented = useCellComments(embedded ? null : filePath, null);

  // 検索ハイライト（Rust search_csv で全行検索）
  const searchIsOpen = useSearchStore((s) => s.isOpen);
  const searchQuery = useSearchStore((s) => s.query);
  const searchUseRegex = useSearchStore((s) => s.options.useRegex);
  const searchCaseSensitive = useSearchStore((s) => s.options.caseSensitive);
  const cellMatches = useSearchStore((s) => s.cellMatches);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const jumpSeq = useSearchStore((s) => s.jumpSeq);
  const searchedKeyRef = useRef<string | null>(null);
  const skipMatchScrollRef = useRef(false);
  const scrollToRowRef = useRef<((index: number, col?: number) => void) | null>(null);

  // ソート中に全行が揃っていない場合、検索のために全行をロードして sortedRows 相当を確保
  useEffect(() => {
    if (!isActive) return;
    if (!searchIsOpen || !searchQuery) {
      searchedKeyRef.current = null;
      useSearchStore.getState().setCellMatches([]);
      return;
    }

    let cancelled = false;
    const tab = useCsvStore.getState().tabs[tabId];
    if (!tab?.data) return;

    const run = async () => {
      // チャンク表示のみ（全行未取得）のときは search と同時に全行を取得して表示に使う
      const needsFullLoad =
        !tab.sortedRows &&
        !tab.filteredRows &&
        tab.loadedRows < tab.data!.meta.total_rows;

      try {
        if (needsFullLoad) {
          // sort_csv with current no-op isn't available; load via filter_csv empty → all rows
          // Prefer sort if active, else filter_csv with empty conditions returns all rows.
          const delimiter = csvDelimiter(filePath);
          const data = tab.sort
            ? await invoke<CsvData>("sort_csv", {
                path: filePath,
                delimiter,
                columnIndex: tab.sort.columnIndex,
                ascending: tab.sort.direction === "asc",
                conditions: null,
              })
            : await invoke<CsvData>("filter_csv", {
                path: filePath,
                delimiter,
                conditions: [],
              });
          if (cancelled) return;
          if (tab.sort) {
            useCsvStore.getState().setSortedRows(tabId, data.rows, data.source_rows);
          } else {
            // stash full rows into data so displayRows covers the file
            useCsvStore.getState().setData(tabId, {
              ...tab.data!,
              rows: data.rows,
              meta: { ...tab.data!.meta, total_rows: data.meta.total_rows },
            });
          }
        }

        const latest = useCsvStore.getState().tabs[tabId];
        const matches = await invoke<CellMatch[]>("search_csv", {
          path: filePath,
          delimiter: csvDelimiter(filePath),
          query: searchQuery,
          useRegex: searchUseRegex,
          caseSensitive: searchCaseSensitive,
          conditions: latest?.filters.length ? latest.filters : null,
          sortColumnIndex: latest?.sort?.columnIndex ?? null,
          sortAscending:
            latest?.sort != null ? latest.sort.direction === "asc" : null,
        });
        if (cancelled) return;
        // フォルダ内検索から開いたときは、選んだセルを指す。並べ替え中は元の行番号で探す
        const place = jumpPlace(filePath, "cell");
        // ファイルの読み直しや行の追加読み込みでは、指している一致も読んでいる場所も変えない
        const key = JSON.stringify([
          searchQuery, searchUseRegex, searchCaseSensitive, jumpSeq, latest?.sort ?? null, latest?.filters ?? [],
        ]);
        const sameSearch = searchedKeyRef.current === key;
        searchedKeyRef.current = key;
        skipMatchScrollRef.current = sameSearch;
        let index = sameSearch
          ? Math.max(0, Math.min(useSearchStore.getState().currentMatchIndex, matches.length - 1))
          : 0;
        if (place && place.row !== null) {
          const sourceRows = latest?.sort
            ? latest.sortedSourceRows
            : latest?.filters.length
              ? latest.filteredSourceRows
              : null;
          index = matches.findIndex(
            (m) => m.col === place.col && (sourceRows?.[m.row] ?? m.row) === place.row
          );
          if (index < 0) {
            index = 0;
            notifyJumpMissed(
              latest?.filters.length
                ? "絞り込みで隠れている行です。絞り込みを解除すると表示できます"
                : "この箇所が見つかりません。検索した後にファイルが変わった可能性があります"
            );
          }
        }
        useSearchStore.getState().setCellMatches(matches, index);
      } catch (err) {
        if (!cancelled) {
          useSearchStore.getState().setCellMatches([]);
          showError(`検索に失敗しました: ${String(err)}`);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    isActive,
    searchIsOpen,
    searchQuery,
    searchUseRegex,
    searchCaseSensitive,
    tabId,
    filePath,
    tabState?.sort,
    tabState?.filters,
    tabState?.sortedRows,
    tabState?.filteredRows,
    tabState?.data,
    jumpSeq,
  ]);

  useEffect(() => {
    if (!isActive) return;
    const match = cellMatches[currentMatchIndex];
    if (!match) return;
    const skip = skipMatchScrollRef.current;
    skipMatchScrollRef.current = false;
    if (!skip) scrollToRowRef.current?.(match.row, match.col);
  }, [isActive, currentMatchIndex, cellMatches]);

  // 同じ値を追って移ってきたら、そのセルを選んで見える位置へ動かす。
  // まだ読み込んでいない行でも、選ぶと全行が読み込まれる
  const traceSeq = useTraceStore((s) => s.jumpSeq);
  const readyForTrace =
    Boolean(tabState?.data) && !tabState?.isLoading && !tabState?.isSorting && !tabState?.isFiltering &&
    // 引き継いだ並べ替えと絞り込みを適用し直すまでは、行の位置が決まらない
    (!tabState?.sort || tabState.sortedRows !== null) &&
    (!tabState?.filters.length || tabState.filteredRows !== null);
  useEffect(() => {
    const trace = useTraceStore.getState();
    if (!isActive || !readyForTrace || !trace.jumping) return;
    const place = currentPlace(trace, tabId);
    if (place?.kind !== "cell") return;
    trace.finishJump();
    const tab = useCsvStore.getState().tabs[tabId];
    const sourceRows = tab.sortedRows ? tab.sortedSourceRows : tab.filteredRows ? tab.filteredSourceRows : null;
    if (place.row === null) {
      scrollToRowRef.current?.(0, place.col);
      return;
    }
    const row = sourceRows ? sourceRows.indexOf(place.row) : place.row;
    if (row < 0) {
      showInfo("絞り込みで隠れている行です。絞り込みを解除すると表示できます");
      return;
    }
    const cell = { row, col: place.col };
    useCsvStore.getState().setSelection(tabId, cell, cell);
    scrollToRowRef.current?.(row, place.col);
  }, [isActive, readyForTrace, traceSeq, tabId]);

  // 行番号の指定 (data.csv:120)。番号は、左端に出ている行番号で数える
  useEffect(() => {
    // JSON の行は表の行と対応しないので、テキスト表示に任せる
    if (!isActive || !readyForTrace || embedded) return;
    const place = jumpPlace(filePath, "line");
    if (!place) return;
    // 残しておくと、読み直すたびにこの行へ引き戻してしまう
    useSearchStore.setState({ jump: null });
    const tab = useCsvStore.getState().tabs[tabId];
    const total = tab.data!.meta.total_rows;
    if (total === 0) return;
    if (place.line >= total) showInfo(`このファイルは ${total.toLocaleString()} 行までです`);
    const target = Math.min(place.line, total - 1);
    const sourceRows = tab.sortedRows ? tab.sortedSourceRows : tab.filteredRows ? tab.filteredSourceRows : null;
    const row = sourceRows ? sourceRows.indexOf(target) : target;
    if (row < 0) {
      showInfo("絞り込みで隠れている行です。絞り込みを解除すると表示できます");
      return;
    }
    const end = tab.data!.headers.length - 1;
    const [left, right] = place.cols ?? [0, end];
    useCsvStore.getState().setSelection(tabId, { row, col: Math.min(left, end) }, { row, col: Math.min(right, end) });
    scrollToRowRef.current?.(row, place.cols?.[0]);
  }, [isActive, readyForTrace, jumpSeq, tabId, filePath, embedded]);

  const cellMatchSet = useMemo(() => {
    const set = new Set<string>();
    for (const m of cellMatches) set.add(`${m.row}:${m.col}`);
    return set;
  }, [cellMatches]);

  const currentMatch = cellMatches[currentMatchIndex] ?? null;

  const getCellStyleSearch = useCallback(
    (rowIdx: number, colIdx: number): React.CSSProperties => {
      if (currentMatch?.row === rowIdx && currentMatch?.col === colIdx)
        return { backgroundColor: "#f59e0b", color: "#000000" };
      if (cellMatchSet.has(`${rowIdx}:${colIdx}`))
        return { backgroundColor: "rgba(254,240,138,0.4)" };
      return {};
    },
    [cellMatchSet, currentMatch]
  );

  if (tabState?.error) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-sm"
        style={{ color: "var(--danger)" }}
      >
        {embedded ? tabState.error : `エラー: ${tabState.error}`}
      </div>
    );
  }

  // tabState 未初期化（初回 render）/ isLoading / data 未到着はすべて読み込み中表示にする
  if (!tabState || tabState.isLoading || !tabState.data) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-sm"
        style={{ color: "var(--text-secondary)" }}
      >
        読み込み中...
      </div>
    );
  }

  const { headers, meta } = tabState.data;

  // フィルタポップオーバーで表示する既存条件
  const existingFilter =
    filterColIndex !== null
      ? (tabState.filters.find((f) => f.column_index === filterColIndex) ?? null)
      : null;

  const viewRowCount = displayRows.length;
  const totalRowsForTable =
    tabState.sortedRows || tabState.filteredRows
      ? viewRowCount
      : meta.total_rows;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* アクティブフィルタバー */}
      <ActiveFiltersBar
        filters={tabState.filters}
        filePath={filePath}
        delimiter={csvDelimiter(filePath)}
        onClearFilter={handleFilterClear}
        onClearAll={handleClearAllFilters}
      />

      {meta.note && (
        <div className="px-3 py-1 text-xs shrink-0" style={{ color: "var(--warn)", borderBottom: "1px solid var(--border)" }}>
          {meta.note}
        </div>
      )}

      {/* フィルタ / ソート中インジケータ */}
      {(tabState.isFiltering || tabState.isSorting) && (
        <div
          className="flex items-center justify-center text-xs py-1 flex-shrink-0"
          style={{ color: "var(--text-secondary)", backgroundColor: "var(--tabbar-bg)" }}
        >
          {tabState.isSorting ? "ソート適用中..." : "フィルタ適用中..."}
        </div>
      )}

      <div className="flex flex-1 min-h-0">
        {chartOpen ? (
          chartTable.table ? (
            <ChartView chartKey={tabId} table={chartTable.table} partial={chartTable.partial} fileName={fileStem(filePath)} />
          ) : (
            <div className="flex-1 flex items-center justify-center text-sm" style={{ color: "var(--text-secondary)" }}>
              {chartTable.error ?? "読み込み中..."}
            </div>
          )
        ) : <VirtualTable
          headers={headers}
          rows={displayRows}
          rowNumbers={rowNumbers}
          totalRows={totalRowsForTable}
          columnWidths={tabState.columnWidths}
          sort={tabState.sort}
          pinnedCount={tabState.pinnedCount}
          selectedAnchor={tabState.selectedAnchor}
          selectedFocus={tabState.selectedFocus}
          filters={tabState.filters}
          onSort={handleSort}
          onColumnResize={(ci, w) =>
            useCsvStore.getState().setColumnWidth(tabId, ci, w)
          }
          onPin={(count) => useCsvStore.getState().setPinnedCount(tabId, count)}
          onSelect={(anchor, focus) => useCsvStore.getState().setSelection(tabId, anchor, focus)}
          loadRows={loadRows}
          onCellClick={handleCellClick}
          onRowContextMenu={onRowContextMenu}
          onScrollEnd={handleScrollEnd}
          onFilterClick={handleFilterClick}
          getCellStyle={getCellStyleSearch}
          scrollToRowRef={scrollToRowRef}
          initialScroll={tabState.scroll}
          onScrollKeep={keepScroll}
          isCommented={isCommented}
          unreadOfRow={marks.unreadOfRow}
          headerUnread={marks.unreadOfFixed(0)}
          visibleRowsRef={marks.visibleRowsRef}
        />}
        {summaryOpen && (
          <ColumnSummary
            path={filePath}
            delimiter={csvDelimiter(filePath)}
            sheet={null}
            version={reloadCount}
            names={headers}
            filterNames={headers}
            filters={tabState.filters}
            isActive={isActive}
            onFilter={applyFilters}
          />
        )}
      </div>

      {rowCopyMenu}

      {/* ステータスバー */}
      {infoOpen && <ParquetInfoDialog path={filePath} onClose={closeInfo} />}
      <StatusBar
        onSummary={toggleSummary}
        summaryOpen={summaryOpen}
        onChart={() => toggleChart(tabId)}
        chartOpen={chartOpen}
        totalRows={meta.total_rows}
        filteredCount={tabState.filteredRows !== null ? tabState.filteredRows.length : null}
        columns={headers.length}
        encoding={isParquet ? undefined : meta.encoding}
        delimiter={embedded || isParquet ? undefined : meta.delimiter}
        onInfo={isParquet ? () => setInfoOpen(true) : undefined}
        loadedRows={
          tabState.sortedRows
            ? tabState.sortedRows.length
            : tabState.filteredRows
              ? tabState.filteredRows.length
              : tabState.loadedRows
        }
        selectedAnchor={tabState.selectedAnchor}
        selectedFocus={tabState.selectedFocus}
        displayRows={displayRows}
        onExport={
          tabState.filters.length === 0
            ? () => void exportCsv(filePath, csvDelimiter(filePath), [])
            : undefined
        }
      />

      {/* フィルタポップオーバー */}
      {filterColIndex !== null && filterAnchorRect !== null && (
        <FilterPopover
          column={headers[filterColIndex]}
          columnIndex={filterColIndex}
          anchorRect={filterAnchorRect}
          existing={existingFilter}
          onApply={handleFilterApply}
          onClear={() => {
            if (existingFilter) void handleFilterClear(existingFilter);
          }}
          onClose={() => {
            setFilterColIndex(null);
            setFilterAnchorRect(null);
          }}
        />
      )}
    </div>
  );
}
