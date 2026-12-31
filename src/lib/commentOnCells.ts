import { useCommentStore } from "../stores/commentStore";
import { useCsvStore } from "../stores/csvStore";
import type { Tab } from "../stores/tabStore";
import { showInfo } from "../stores/toastStore";
import { useXlsxStore } from "../stores/xlsxStore";
import { isCsvTab, pickCells, type CellRange } from "./cellPassage";

/** range のセルを選び、そこへのコメントを書き始める */
export function commentOnCells(tab: Pick<Tab, "id" | "format" | "filePath">, range: CellRange): void {
  const store = isCsvTab(tab) ? useCsvStore : useXlsxStore;
  store.getState().setSelection(tab.id, { row: range.first, col: range.left }, { row: range.last, col: range.right });
  const passage = pickCells(tab, range);
  if (passage) useCommentStore.getState().startDraft(passage);
  else showInfo("行を読み込んでいます。少し待ってから、もう一度試してください");
}
