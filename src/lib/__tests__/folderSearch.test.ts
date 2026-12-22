import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchFile } from "../../types";

let files: SearchFile[] = [];
let filesTruncated = false;
let searchFile: (path: string) => unknown = () => ({ hits: [], truncated: false });
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { path: string }) =>
    cmd === "list_search_files" ? { files, truncated: filesTruncated } : searchFile(args.path),
}));

let pages: string[] = [];
const load = vi.fn(async (path: string) => ({ path, numPages: pages.length, destroy: () => {} }));
vi.mock("../pdfLib", () => ({ loadPdfDocument: (path: string) => load(path) }));
vi.mock("../pdfTextIndex", () => ({
  getPageText: async (_doc: unknown, i: number) => pages[i],
  clearPdfTextCache: () => {},
}));

import { MAX_HITS_PER_FILE, MAX_TOTAL_HITS, makeSnippet, searchFolder, type FolderSearchProgress } from "../folderSearch";
import rustSource from "../../../src-tauri/src/search_commands.rs?raw";

const plain = { useRegex: false, caseSensitive: false };
const file = (name: string, format: SearchFile["format"] = "text", modified = 1): SearchFile => ({
  path: `/r/${name}`, relative: name, format, size: 1, modified,
});
const lineHit = (line: number) => ({ place: { kind: "line", line }, before: "", matched: "x", after: "" });

async function run(query = "x", signal = new AbortController().signal): Promise<FolderSearchProgress> {
  let last: FolderSearchProgress | undefined;
  await searchFolder("/r", query, plain, signal, (p) => (last = p));
  return last!;
}

describe("searchFolder", () => {
  beforeEach(() => {
    files = [];
    filesTruncated = false;
    searchFile = () => ({ hits: [], truncated: false });
    load.mockClear();
  });

  it("早く終わった順ではなく、一覧の順に結果を並べる", async () => {
    files = [file("slow.txt"), file("none.txt"), file("fast.txt")];
    searchFile = async (path) => {
      if (path.includes("slow")) await new Promise((r) => setTimeout(r, 20));
      return { hits: path.includes("none") ? [] : [lineHit(0)], truncated: false };
    };
    const p = await run();
    expect(p.results.map((r) => r.file.relative)).toEqual(["slow.txt", "fast.txt"]);
    expect([p.searched, p.total]).toEqual([3, 3]);
  });

  it("読めないファイルがあっても、残りを検索する", async () => {
    files = [file("bad.txt"), file("ok.txt")];
    searchFile = (path) => {
      if (path.includes("bad")) throw "読めません";
      return { hits: [lineHit(0)], truncated: false };
    };
    const p = await run();
    expect(p.failed.map((f) => [f.file.relative, f.message])).toEqual([["bad.txt", "読めません"]]);
    expect(p.results).toHaveLength(1);
  });

  it("全体の上限で打ち切る", async () => {
    files = Array.from({ length: 30 }, (_, i) => file(`${i}.txt`));
    searchFile = () => ({ hits: Array.from({ length: MAX_HITS_PER_FILE }, (_, i) => lineHit(i)), truncated: false });
    const p = await run();
    expect(p.hitsTruncated).toBe(true);
    expect(p.results.reduce((n, r) => n + r.hits.length, 0)).toBe(MAX_TOTAL_HITS);
  });

  it("中止すると、残りのファイルを読まない", async () => {
    files = Array.from({ length: 50 }, (_, i) => file(`${i}.txt`));
    const controller = new AbortController();
    let read = 0;
    searchFile = () => {
      if (++read === 5) controller.abort();
      return { hits: [], truncated: false };
    };
    await expect(run("x", controller.signal)).rejects.toThrow();
    expect(read).toBeLessThan(10);
  });

  it("PDF はページと、ページ内で何番目かを返す。変わっていなければ解析し直さない", async () => {
    files = [file("a.pdf", "pdf")];
    pages = ["はじめに", "東京と東京"];
    const places = (p: FolderSearchProgress) => p.results.flatMap((r) => r.hits.map((h) => h.place));
    expect(places(await run("東京"))).toEqual([
      { kind: "page", pageIndex: 1, matchIndexOnPage: 0 },
      { kind: "page", pageIndex: 1, matchIndexOnPage: 1 },
    ]);
    await run("はじめ");
    expect(load).toHaveBeenCalledTimes(1);
    files = [file("a.pdf", "pdf", 2)];
    await run("はじめ");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("文字のない PDF は、一致なしではなく検索できなかったと伝える", async () => {
    files = [file("scan.pdf", "pdf")];
    pages = ["", " "];
    expect((await run()).failed[0].message).toContain("文字の情報がない");
  });
});

it("前後を短く切り出す", () => {
  expect(makeSnippet(`  ${"あ".repeat(30)}東京 `, 32, 34)).toEqual({
    before: `…${"あ".repeat(24)}`, matched: "東京", after: "",
  });
});

it("1 ファイルの上限が Rust と揃っている", () => {
  expect(rustSource).toContain(`const MAX_HITS: usize = ${MAX_HITS_PER_FILE};`);
});
