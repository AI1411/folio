import { useCsvStore } from "../stores/csvStore";
import { useDiffStore } from "../stores/diffStore";
import { usePdfStore } from "../stores/pdfStore";
import { useReviewStore } from "../stores/reviewStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import { useTreeStore } from "../stores/treeStore";
import { useXlsxStore } from "../stores/xlsxStore";
import { isInFolders, placeFields } from "./agentPlace";
import { isCsvTab, pickCells, redactCells, shownTable } from "./cellPassage";
import { pickPassage, type Passage } from "./passage";
import { Redactor } from "./redact";
import { visibleDiffLines, visibleLines, visibleTableRows } from "./visiblePlace";

/** 選んだ文章を渡す長さと、選んだ表の行数の上限 */
const MAX_TEXT = 50_000;
const MAX_ROWS = 200;

function describe(passage: Passage, folders: string[], isSqlite: boolean) {
  const { filePath, place, quote } = passage;
  const redactor = useSettingsStore.getState().redactQuotes ? new Redactor() : null;
  const text = !redactor ? quote : place.kind === "cells" ? redactCells(place, redactor) : redactor.text(quote);
  const { path_before, sheet, cells, ...fields } = placeFields(place);
  return {
    path: filePath,
    ...(isSqlite ? { table: sheet } : { sheet, cells }),
    ...fields,
    ...(path_before && isInFolders(path_before, folders) && { path_before }),
    text: text.slice(0, MAX_TEXT),
    ...(text.length > MAX_TEXT && { truncated: true, total_characters: text.length }),
  };
}

/** 表として見せているタブ。JSON の表は CSV と同じ所に入っている */
function tableTab(tab: Tab): Tab | null {
  if (tab.format === "text") return useTreeStore.getState().tabs[tab.id]?.shown === "table" ? { ...tab, format: "csv" } : null;
  return isCsvTab(tab) || tab.format === "xlsx" || tab.format === "sqlite" ? tab : null;
}

function tableView(tab: Tab, view: Element) {
  const table = shownTable(tab);
  if (!table) return {};
  // Excel だけは、シートでの本当の行番号にする
  const numbers = visibleTableRows(view).map((i) => table.rowNumberAt(i) + table.start[0]);
  const inOrder = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
  const shown = tab.format === "xlsx" ? useXlsxStore.getState().tabs[tab.id] : useCsvStore.getState().tabs[tab.id];
  return {
    ...(tab.format === "xlsx" && { sheet: table.sheet }),
    ...(tab.format === "sqlite" && { table: table.sheet }),
    ...(tab.format !== "sqlite" && { filtered: (shown?.filters.length ?? 0) > 0, sorted: !!shown?.sort }),
    ...(numbers.length > 0 && {
      visible_rows: inOrder ? { from: numbers[0], to: numbers[numbers.length - 1] } : numbers,
    }),
  };
}

function shownPart(tab: Tab, view: Element) {
  const table = tableTab(tab);
  if (table) return tableView(table, view);
  if (tab.format === "pdf") return { page: usePdfStore.getState().tabs[tab.id]?.currentPage ?? 1 };
  const lines = visibleLines(view);
  return lines ? { visible_lines: lines } : {};
}

/** 今見ているファイルと、見えている範囲、選んでいるもの。folders の外のものは、中身も名前も返さない */
export function currentView(folders: string[]) {
  const nothing = (reason: string) => ({ file: null, reason, selection: null });
  const outside = "The user is viewing a file outside the current working directory. Folio does not share it.";
  const { tabs, activeTabId } = useTabStore.getState();
  const tab = tabs.find((t) => t.id === activeTabId);
  const review = useReviewStore.getState();
  const shown = review.shown && `${review.root}/${review.shown.path}`;
  const file = shown ?? tab?.filePath;
  if (file === undefined) return nothing("No file is open in Folio.");
  if (!isInFolders(file, folders)) return nothing(outside);

  const view = tab && document.querySelector(`[data-tab-view="${CSS.escape(tab.id)}"]`);
  const diff = shown ? document.querySelector('[aria-label="変更のレビュー"]') : tab && useDiffStore.getState().bases[tab.id] ? view : null;
  const table = tab && !diff && !shown ? tableTab(tab) : null;
  const passage = table ? pickCells(table, undefined, MAX_ROWS) : pickPassage(shown ? undefined : tab);
  // 2 つのファイルを比べているときは、左側がフォルダの外のことがある
  const hidden = passage !== null && !isInFolders(passage.filePath, folders);
  const lines = diff && visibleDiffLines(diff);
  return {
    file,
    ...(diff ? { showing: shown ? "git changes" : "diff", ...(lines && { visible_lines: lines }) } : view && tab && shownPart(tab, view)),
    ...(!shown && tab?.isDirty && { unsaved_changes: true }),
    selection: passage && !hidden ? describe(passage, folders, table?.format === "sqlite") : null,
    ...(!passage && {
      note: table && shownTable(table)?.selection ? "The selected rows are not loaded yet. Try again." : "Nothing is selected.",
    }),
    ...(hidden && { note: "The selection is in a file outside the current working directory. Folio does not share it." }),
  };
}
