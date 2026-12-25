import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { usePdfStore } from "../stores/pdfStore";
import type { Tab } from "../stores/tabStore";
import type { TraceFile } from "../stores/traceStore";
import type { FileHits, HitPlace } from "../types";
import { csvDelimiter } from "./csvDelimiter";
import { errorMessage } from "./errorUtils";
import { MAX_HITS_PER_FILE } from "./folderSearch";
import { loadPdfDocument } from "./pdfLib";
import { valueRegex } from "./traceValue";

const CONCURRENCY = 3;

/** 開いている PDF の文字。値を選ぶたびに取り出し直さないために持っておく */
const pdfTexts = new Map<string, { reloadCount: number; pages: string[] }>();

/** 画面の文字の層を readTextFlow で読んだときと同じ並びにする */
async function readPage(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const { items } = await (await doc.getPage(pageNumber)).getTextContent();
  let text = "";
  for (const item of items) {
    if (!("str" in item)) continue;
    text += item.str;
    if (item.hasEOL && !text.endsWith("\n")) text += "\n";
  }
  return text;
}

async function pdfPages(tab: Tab, signal: AbortSignal): Promise<string[]> {
  const cached = pdfTexts.get(tab.id);
  if (cached?.reloadCount === tab.reloadCount) return cached.pages;
  const shown = usePdfStore.getState().tabs[tab.id]?.pdfDocument;
  const doc = shown ?? (await loadPdfDocument(tab.filePath));
  const pages: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      pages.push(await readPage(doc, n));
    }
  } finally {
    if (!shown) void doc.destroy();
  }
  pdfTexts.set(tab.id, { reloadCount: tab.reloadCount, pages });
  return pages;
}

export function findInPages(pages: string[], value: string): Pick<TraceFile, "places" | "truncated"> {
  const places: HitPlace[] = [];
  for (const [pageIndex, text] of pages.entries()) {
    const count = Array.from(text.matchAll(valueRegex(value))).length;
    for (let matchIndexOnPage = 0; matchIndexOnPage < count; matchIndexOnPage++) {
      if (places.length >= MAX_HITS_PER_FILE) return { places, truncated: true };
      places.push({ kind: "page", pageIndex, matchIndexOnPage });
    }
  }
  return { places, truncated: false };
}

async function findInTab(tab: Tab, value: string, signal: AbortSignal) {
  if (tab.format === "pdf") {
    const pages = await pdfPages(tab, signal);
    if (pages.every((p) => p.trim() === "")) throw new Error("文字の情報がない PDF です (スキャンした画像など)");
    return findInPages(pages, value);
  }
  const { hits, truncated } = await invoke<FileHits>("find_value", {
    path: tab.filePath,
    value,
    delimiter: csvDelimiter(tab.filePath),
  });
  return { places: hits.map((h) => h.place), truncated };
}

export const isTraceable = (tab: Tab): boolean =>
  tab.format !== undefined && tab.format !== "image" && tab.format !== "sqlite";

/** 閉じたタブの文字を捨てる */
export function forgetClosedPdfs(openTabIds: string[]): void {
  for (const id of pdfTexts.keys()) if (!openTabIds.includes(id)) pdfTexts.delete(id);
}

/** それぞれのタブから値を探し、1 つ終えるたびに渡す */
export async function traceTabs(
  tabs: Tab[],
  value: string,
  signal: AbortSignal,
  onFile: (tabId: string, file: TraceFile) => void
): Promise<void> {
  const queue = [...tabs];
  const worker = async () => {
    for (let tab = queue.shift(); tab && !signal.aborted; tab = queue.shift()) {
      const { id, reloadCount } = tab;
      const file = await findInTab(tab, value, signal).then(
        (found): TraceFile => ({ ...found, reloadCount, error: null }),
        (e: unknown): TraceFile => ({ places: [], truncated: false, reloadCount, error: errorMessage(e) })
      );
      if (!signal.aborted) onFile(id, file);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}
