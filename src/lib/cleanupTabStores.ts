import { forgetChart } from "../stores/chartStore";
import { useCsvStore } from "../stores/csvStore";
import { useDiffStore } from "../stores/diffStore";
import { useImageStore } from "../stores/imageStore";
import { useMarkdownStore } from "../stores/markdownStore";
import { usePdfStore } from "../stores/pdfStore";
import { useReadMarksStore } from "../stores/readMarksStore";
import { useSqliteStore } from "../stores/sqliteStore";
import { useTreeStore } from "../stores/treeStore";
import { useXlsxStore } from "../stores/xlsxStore";
import { forgetScroll } from "./scrollMemory";
import { forgetTextView } from "./textView";

/** Free per-format viewer store state when a tab is closed. */
export function cleanupTabStores(tabId: string): void {
  useCsvStore.getState().removeTab(tabId);
  useDiffStore.getState().close(tabId);
  usePdfStore.getState().removeTab(tabId);
  useXlsxStore.getState().removeTab(tabId);
  useMarkdownStore.getState().removeTab(tabId);
  useImageStore.getState().removeTab(tabId);
  useSqliteStore.getState().removeTab(tabId);
  useTreeStore.getState().removeTab(tabId);
  useReadMarksStore.getState().removeTab(tabId);
  forgetChart(tabId);
  forgetScroll(tabId);
  forgetTextView(tabId);
}
