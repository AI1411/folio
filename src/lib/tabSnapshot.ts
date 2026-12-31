import { useCsvStore } from "../stores/csvStore";
import { useMarkdownStore } from "../stores/markdownStore";
import { usePdfStore } from "../stores/pdfStore";
import { useSqliteStore, viewOf } from "../stores/sqliteStore";
import type { Tab } from "../stores/tabStore";
import { useXlsxStore } from "../stores/xlsxStore";
import type { FileInfo, FilterCondition, PdfDisplayMode, ScrollPosition, ViewMode } from "../types";
import { keepScroll, keptScroll } from "./scrollMemory";
import { keepTextView, keptTextView, type TextView } from "./textView";

interface SavedSort {
  columnIndex: number;
  direction: "asc" | "desc";
}

/** 表の見せ方 */
interface TableView {
  sort?: SavedSort;
  filters?: FilterCondition[];
  widths?: Record<number, number>;
  pinned?: number;
}

interface PdfView {
  zoom: number;
  rotation: number;
  displayMode: PdfDisplayMode;
  sidebar: boolean;
}

/** タブを開き直すための、読んでいた位置と見せ方。無い項目は既定のまま開く */
export interface SavedTab {
  path: string;
  scroll?: ScrollPosition;
  /** Excel のシート名か、SQLite の表の名前 */
  sheet?: string;
  /** PDF のページ (1 始まり) */
  page?: number;
  table?: TableView;
  pdf?: PdfView;
  text?: TextView;
  markdown?: ViewMode;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isOffset = (v: unknown): v is number => isNumber(v) && v >= 0;
const isIndex = (v: unknown): v is number => isOffset(v) && Number.isInteger(v);
const oneOf = <T,>(values: readonly T[], v: unknown): T | undefined => values.find((x) => x === v);

const FILTER_TYPES: Record<FilterCondition["filter_type"], true> = {
  exact: true, not_equal: true, empty: true, not_empty: true, contains: true, starts_with: true,
  regex: true, gt: true, lt: true, gte: true, lte: true, eq_num: true,
};

function parseTable(v: unknown): TableView | undefined {
  if (!isObject(v)) return undefined;
  const direction = isObject(v.sort) ? oneOf(["asc", "desc"] as const, v.sort.direction) : undefined;
  const sort = isObject(v.sort) && isIndex(v.sort.columnIndex) && direction
    ? { columnIndex: v.sort.columnIndex, direction }
    : undefined;
  const filters = (Array.isArray(v.filters) ? v.filters : []).filter(
    (f: unknown): f is FilterCondition =>
      isObject(f) &&
      typeof f.column === "string" &&
      typeof f.value === "string" &&
      typeof f.filter_type === "string" &&
      Object.keys(FILTER_TYPES).includes(f.filter_type) &&
      (f.column_index === undefined || isIndex(f.column_index))
  );
  const widths = Object.entries(isObject(v.widths) ? v.widths : {}).filter(
    (entry): entry is [string, number] => isIndex(Number(entry[0])) && isNumber(entry[1]) && entry[1] > 0
  );
  return tableView(sort ?? null, filters, Object.fromEntries(widths), isIndex(v.pinned) ? v.pinned : 0);
}

function parsePdf(v: unknown): PdfView | undefined {
  if (!isObject(v)) return undefined;
  const rotation = oneOf([0, 90, 180, 270], v.rotation);
  const displayMode = oneOf(["single", "continuous"] as const, v.displayMode);
  if (!isNumber(v.zoom) || rotation === undefined || !displayMode) return undefined;
  return { zoom: v.zoom, rotation, displayMode, sidebar: v.sidebar === true };
}

/** 保存された内容を項目ごとに検査し、不正なものは捨てる */
export function parseSavedTab(t: unknown): SavedTab | null {
  if (!isObject(t) || typeof t.path !== "string") return null;
  const { scroll, text } = t;
  return {
    path: t.path,
    scroll:
      isObject(scroll) && isOffset(scroll.top) && isOffset(scroll.left)
        ? { top: scroll.top, left: scroll.left }
        : undefined,
    sheet: typeof t.sheet === "string" ? t.sheet : undefined,
    page: isOffset(t.page) && t.page >= 1 ? Math.floor(t.page) : undefined,
    table: parseTable(t.table),
    pdf: parsePdf(t.pdf),
    text: isObject(text)
      ? {
          wrap: text.wrap === true,
          pretty: text.pretty === true,
          minLevel: oneOf(["info", "warn", "error"] as const, text.minLevel) ?? null,
        }
      : undefined,
    markdown: oneOf(["preview", "source", "split"] as const, t.markdown),
  };
}

/** 既定のままの項目を省く。すべて既定なら undefined */
function tableView(
  sort: { columnIndex: number; direction: "asc" | "desc" | null } | null | undefined,
  filters: FilterCondition[],
  widths: Record<number, number>,
  pinned = 0
): TableView | undefined {
  const view: TableView = {};
  if (sort?.direction) view.sort = { columnIndex: sort.columnIndex, direction: sort.direction };
  if (filters.length > 0) view.filters = filters;
  if (Object.keys(widths).length > 0) view.widths = widths;
  if (pinned > 0) view.pinned = pinned;
  return Object.keys(view).length > 0 ? view : undefined;
}

export function saveTab(tab: Tab): SavedTab {
  const path = tab.filePath;
  switch (tab.format) {
    case "csv":
    case "tsv":
    case "parquet": {
      const csv = useCsvStore.getState().tabs[tab.id];
      if (!csv) return { path };
      return {
        path,
        scroll: csv.scroll ?? undefined,
        table: tableView(csv.sort, csv.filters, csv.columnWidths, csv.pinnedCount),
      };
    }
    case "xlsx": {
      const xlsx = useXlsxStore.getState().tabs[tab.id];
      if (!xlsx) return { path };
      return {
        path,
        scroll: xlsx.scroll ?? undefined,
        sheet: xlsx.activeSheetName ?? undefined,
        table: tableView(xlsx.sort, xlsx.filters, xlsx.columnWidths),
      };
    }
    case "sqlite": {
      const sqlite = useSqliteStore.getState();
      const sheet = sqlite.tables[tab.id];
      // 表を選んでいなければ、先頭の表が出ている
      const shown = sheet ?? Object.keys(sqlite.views[tab.id] ?? {})[0];
      if (shown === undefined) return { path };
      const view = viewOf(sqlite, tab.id, shown);
      return { path, sheet: shown, table: tableView(view.sort, [], view.columnWidths) };
    }
    case "pdf": {
      const pdf = usePdfStore.getState().tabs[tab.id];
      if (!pdf) return { path };
      return {
        path,
        page: pdf.currentPage,
        pdf: { zoom: pdf.zoom, rotation: pdf.rotation, displayMode: pdf.displayMode, sidebar: pdf.isSidebarOpen },
      };
    }
    case "markdown":
      return { path, scroll: keptScroll(tab.id), markdown: useMarkdownStore.getState().tabs[tab.id]?.viewMode };
    default:
      return { path, scroll: keptScroll(tab.id), text: keptTextView(tab.id) };
  }
}

/** ビューアが読み込むときに、保存した位置と見せ方で表示させる */
export function seedTab(tabId: string, format: FileInfo["format"], saved: SavedTab): void {
  const scroll = saved.scroll ?? null;
  const { sort = null, filters = [], widths: columnWidths = {}, pinned: pinnedCount = 0 } = saved.table ?? {};
  switch (format) {
    case "csv":
    case "tsv":
    case "parquet":
      useCsvStore.getState().initTab(tabId);
      useCsvStore.setState((s) => ({
        tabs: { ...s.tabs, [tabId]: { ...s.tabs[tabId], scroll, sort, filters, columnWidths, pinnedCount } },
      }));
      break;
    case "xlsx":
      useXlsxStore.getState().initTab(tabId);
      useXlsxStore.setState((s) => ({
        tabs: {
          ...s.tabs,
          [tabId]: { ...s.tabs[tabId], scroll, activeSheetName: saved.sheet ?? null, sort, filters, columnWidths },
        },
      }));
      break;
    case "sqlite":
      if (!saved.sheet) break;
      useSqliteStore.getState().setTable(tabId, saved.sheet);
      useSqliteStore.getState().updateView(tabId, saved.sheet, () => ({ sort, columnWidths }));
      break;
    case "pdf": {
      const pdf = usePdfStore.getState();
      pdf.initTab(tabId);
      if (saved.page) pdf.setCurrentPage(tabId, saved.page);
      if (!saved.pdf) break;
      pdf.setZoom(tabId, saved.pdf.zoom);
      pdf.setRotation(tabId, saved.pdf.rotation);
      pdf.setDisplayMode(tabId, saved.pdf.displayMode);
      if (usePdfStore.getState().tabs[tabId].isSidebarOpen !== saved.pdf.sidebar) pdf.toggleSidebar(tabId);
      break;
    }
    case "markdown":
      if (scroll) keepScroll(tabId, scroll);
      if (!saved.markdown) break;
      useMarkdownStore.getState().initTab(tabId);
      useMarkdownStore.getState().setViewMode(tabId, saved.markdown);
      break;
    default:
      if (scroll) keepScroll(tabId, scroll);
      if (saved.text) keepTextView(tabId, saved.text);
  }
}
