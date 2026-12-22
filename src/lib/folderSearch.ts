import { invoke } from "@tauri-apps/api/core";
import type { FileHits, SearchFile, SearchFileList, SearchHit } from "../types";
import type { SearchOptions } from "../stores/searchStore";
import { csvDelimiter } from "./csvDelimiter";
import { errorMessage } from "./errorUtils";
import { loadPdfDocument } from "./pdfLib";
import { clearPdfTextCache, getPageText } from "./pdfTextIndex";
import { buildRegex } from "./searchHighlight";

/** 1 ファイルから出す件数の上限。Rust の MAX_HITS (search_commands.rs) と揃える */
export const MAX_HITS_PER_FILE = 200;
/** 全体の上限。これだけあれば、見て回るより検索語を絞るほうが早い */
export const MAX_TOTAL_HITS = 2_000;
const CONCURRENCY = 3;
const MAX_PDF_SIZE = 100 * 1024 * 1024;

const BEFORE_CHARS = 24;
const MATCH_CHARS = 100;
const AFTER_CHARS = 80;

/** Rust の snippet と同じ切り出し方 */
export function makeSnippet(text: string, start: number, end: number): Omit<SearchHit, "place"> {
  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
  const head = text.slice(0, start).trimStart();
  return {
    before: head.length > BEFORE_CHARS ? `…${head.slice(-BEFORE_CHARS)}` : head,
    matched: cut(text.slice(start, end), MATCH_CHARS),
    after: cut(text.slice(end).trimEnd(), AFTER_CHARS),
  };
}

// ── PDF ──────────────────────────────────────────────────

/** 取り出したページの文字。検索語を変えるたびに PDF を解析し直さないために持っておく */
const pdfTexts = new Map<string, { stamp: string; pages: string[]; chars: number }>();
const MAX_CACHED_CHARS = 20_000_000;

async function pdfPages(file: SearchFile, signal: AbortSignal): Promise<string[]> {
  const stamp = `${file.size}:${file.modified}`;
  const cached = pdfTexts.get(file.path);
  if (cached?.stamp === stamp) return cached.pages;

  if (file.size > MAX_PDF_SIZE) throw new Error("100 MB を超えるため検索していません");
  const doc = await loadPdfDocument(file.path).catch((e: unknown) => {
    if (e instanceof Error && e.name === "PasswordException") throw new Error("パスワード付きのため検索できません");
    throw e;
  });
  const pages: string[] = [];
  try {
    for (let i = 0; i < doc.numPages; i++) {
      signal.throwIfAborted();
      pages.push(await getPageText(doc, i));
    }
  } finally {
    clearPdfTextCache(doc);
    void doc.destroy();
  }

  pdfTexts.delete(file.path);
  pdfTexts.set(file.path, { stamp, pages, chars: pages.reduce((n, p) => n + p.length, 0) });
  let total = 0;
  for (const entry of pdfTexts.values()) total += entry.chars;
  for (const [path, entry] of pdfTexts) {
    if (total <= MAX_CACHED_CHARS) break;
    pdfTexts.delete(path);
    total -= entry.chars;
  }
  return pages;
}

async function searchPdf(
  file: SearchFile,
  query: string,
  options: SearchOptions,
  signal: AbortSignal
): Promise<FileHits> {
  const pages = await pdfPages(file, signal);
  if (pages.every((p) => p.trim() === "")) {
    throw new Error("文字の情報がない PDF です (スキャンした画像など)");
  }
  const regex = buildRegex(query, options)!;
  const hits: SearchHit[] = [];
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const text = pages[pageIndex];
    regex.lastIndex = 0;
    // ビューアの findPdfMatches と同じ数え方にして、開いたときに同じ箇所を指せるようにする
    let matchIndexOnPage = 0;
    let found: RegExpExecArray | null;
    while ((found = regex.exec(text)) !== null) {
      if (found[0].length === 0) {
        regex.lastIndex++;
      } else {
        if (hits.length >= MAX_HITS_PER_FILE) return { hits, truncated: true };
        hits.push({
          place: { kind: "page", pageIndex, matchIndexOnPage },
          ...makeSnippet(text, found.index, regex.lastIndex),
        });
      }
      matchIndexOnPage++;
    }
  }
  return { hits, truncated: false };
}

// ── 全体 ─────────────────────────────────────────────────

export interface FolderSearchResult {
  file: SearchFile;
  hits: SearchHit[];
  /** このファイルにはほかにも一致がある */
  truncated: boolean;
}

export interface FolderSearchProgress {
  /** 見つかったファイルを、サイドバーと同じ順に並べたもの */
  results: FolderSearchResult[];
  failed: Array<{ file: SearchFile; message: string }>;
  searched: number;
  total: number;
  /** フォルダ内のファイルが多すぎて、一部だけを対象にした */
  filesTruncated: boolean;
  /** 全体の上限に達して途中でやめた */
  hitsTruncated: boolean;
}

function searchOne(
  file: SearchFile,
  query: string,
  options: SearchOptions,
  signal: AbortSignal
): Promise<FileHits> {
  if (file.format === "pdf") return searchPdf(file, query, options, signal);
  return invoke<FileHits>("search_file", {
    path: file.path,
    query,
    useRegex: options.useRegex,
    caseSensitive: options.caseSensitive,
    delimiter: csvDelimiter(file.path),
  });
}

/** フォルダの中を検索し、ファイルを 1 つ終えるたびに途中経過を渡す */
export async function searchFolder(
  root: string,
  query: string,
  options: SearchOptions,
  signal: AbortSignal,
  onProgress: (progress: FolderSearchProgress) => void
): Promise<void> {
  if (!buildRegex(query, options)) throw new Error("正規表現が正しくありません");
  const { files, truncated } = await invoke<SearchFileList>("list_search_files", {
    root,
    query,
    useRegex: options.useRegex,
    caseSensitive: options.caseSensitive,
  });
  signal.throwIfAborted();

  const found: Array<FolderSearchResult | undefined> = new Array(files.length);
  const failed: Array<{ file: SearchFile; message: string } | undefined> = new Array(files.length);
  let next = 0;
  let searched = 0;
  let hitCount = 0;
  let hitsTruncated = false;
  const report = () =>
    onProgress({
      results: found.filter((r) => r !== undefined),
      failed: failed.filter((f) => f !== undefined),
      searched,
      total: files.length,
      filesTruncated: truncated,
      hitsTruncated,
    });
  report();

  const worker = async () => {
    while (next < files.length && !hitsTruncated) {
      const index = next++;
      const file = files[index];
      try {
        const result = await searchOne(file, query, options, signal);
        signal.throwIfAborted();
        const room = MAX_TOTAL_HITS - hitCount;
        const hits = result.hits.slice(0, room);
        hitCount += hits.length;
        if (result.hits.length > room) hitsTruncated = true;
        if (hits.length > 0) {
          found[index] = { file, hits, truncated: result.truncated || hits.length < result.hits.length };
        }
      } catch (e) {
        signal.throwIfAborted();
        failed[index] = { file, message: errorMessage(e) };
      }
      searched++;
      report();
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}
