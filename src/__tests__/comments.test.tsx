import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const files: Record<string, string> = {};
const saved: Record<string, string> = {};
const copied: string[] = [];
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async (t: string) => { copied.push(t); }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn(async (cmd: string, args: { path: string; key: string; value: string }) => {
    if (cmd === "read_text") return { text: files[args.path], encoding: "UTF-8", truncated: false, size: 1 };
    if (cmd === "save_app_data") saved[args.key] = args.value;
    if (cmd === "load_app_data") return saved[args.key] ?? null;
    return null;
  }),
}));

import { CommentPanel, commentOnSelection } from "../components/comments/CommentPanel";
import { ViewerArea } from "../components/ViewerArea";
import { formatPrompt, parseComments, relocate, type Comment } from "../lib/comments";
import { pickPassage } from "../lib/passage";
import { useCommentStore } from "../stores/commentStore";
import { useFolderStore } from "../stores/folderStore";
import { useTabStore, type Tab } from "../stores/tabStore";

const tab: Tab = { id: "t", title: "a.txt", filePath: "/repo/src/a.txt", format: "text", isDirty: false, reloadCount: 0 };
const comment = (over: Partial<Comment> = {}): Comment => ({
  id: "1", filePath: "/repo/src/a.txt", place: { kind: "lines", from: 2, to: 3 }, quote: "b\nc", body: "直して",
  anchor: "b\nc", stale: false, ...over,
});

function select(start: Node, from: number, end: Node, to: number) {
  const range = document.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

/** 行やブロックを直接書いた画面で、選択した箇所を調べる */
function viewOf(html: string): HTMLElement {
  document.body.innerHTML = `<div data-tab-view="t">${html}</div>`;
  return document.body.firstElementChild as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
  copied.length = 0;
  for (const key of Object.keys(saved)) delete saved[key];
  files[tab.filePath] = "a\nb\nc\nd";
  useCommentStore.setState({ comments: [], isOpen: false, draft: null, draftBody: "" });
  useFolderStore.setState({ root: null });
  useTabStore.setState({ tabs: [tab], activeTabId: "t" });
});

describe("コメントを付ける箇所", () => {
  it("テキストでは行番号になり、選択の端の改行は含めない", () => {
    const view = viewOf(
      `<div class="text-viewer" data-trace-lines="true"><pre><code>${["a", "  b", "c", "d"]
        .map((l) => `<span class="line">${l}</span>\n`)
        .join("")}</code></pre></div>`
    );
    const lines = view.querySelectorAll(".line");
    // 1 行目の終わりから 4 行目の頭まで
    select(lines[0].firstChild!, 1, lines[3].firstChild!, 0);
    expect(pickPassage(tab)).toMatchObject({ place: { kind: "lines", from: 2, to: 3 }, quote: "  b\nc" });
  });

  it("整形した JSON では行番号を付けない", () => {
    const view = viewOf(`<div class="text-viewer"><span class="line">abc</span></div>`);
    const text = view.querySelector(".line")!.firstChild!;
    select(text, 0, text, 3);
    expect(pickPassage(tab)?.place).toEqual({ kind: "none" });
  });

  it("プレビューでは文字が掛かった段落の行になり、入れ子の項目は含めない", () => {
    const view = viewOf(
      `<div class="markdown-body"><p data-lines="0-2">段落</p>` +
        `<ul><li data-lines="3-6">親<ul><li data-lines="4-5">子</li></ul></li></ul><p data-lines="7-8">次</p></div>`
    );
    const [p, li, child, next] = Array.from(view.querySelectorAll("[data-lines]"), (el) => el.firstChild!);
    select(p, 0, li, 1);
    expect(pickPassage(tab)?.place).toEqual({ kind: "lines", from: 1, to: 4 });
    select(child, 0, next, 0);
    expect(pickPassage(tab)?.place).toEqual({ kind: "lines", from: 5, to: 5 });
  });

  it("PDF ではページになる", () => {
    const view = viewOf(`<div data-pdf-page="2"><div class="textLayer"><span>⽉次</span></div></div>`);
    const text = view.querySelector("span")!.firstChild!;
    select(text, 0, text, 2);
    expect(pickPassage(tab)).toMatchObject({ place: { kind: "page", page: 3 }, quote: "月次" });
  });

  it("編集中の入力欄では、書きかけの内容の行になる", () => {
    const view = viewOf("<textarea></textarea>");
    const input = view.querySelector("textarea")!;
    input.value = "a\nb\nc\n";
    input.focus();
    input.setSelectionRange(2, 6);
    expect(pickPassage(tab)).toMatchObject({ place: { from: 2, to: 3 }, quote: "b\nc", source: "a\nb\nc\n" });
  });
});

describe("コメントの行を追いかける", () => {
  it("行が増えてずれたら、一番近い同じ内容の行に移る", () => {
    expect(relocate(comment(), "b\nc\nx\ny\nb\nc")).toEqual({ place: { kind: "lines", from: 1, to: 2 }, stale: false });
    expect(relocate(comment(), "x\r\ny\r\nz\r\nb\r\nc").place).toEqual({ kind: "lines", from: 4, to: 5 });
  });
  it("同じ内容の行が無ければ、書き換わったことにする", () => {
    expect(relocate(comment(), "a\nB\nc")).toEqual({ place: comment().place, stale: true });
  });
});

describe("指示の文章", () => {
  it("上から順に、相対パスと行番号、引用、コメントを並べる", () => {
    const text = formatPrompt(
      [comment(), comment({ id: "2", place: { kind: "lines", from: 1, to: 1 }, quote: "a", body: "消す" })],
      "/repo"
    );
    expect(text).toContain("/repo からの相対パス");
    expect(text).toContain("## 1. src/a.txt:1\n\n> a\n\n消す\n\n## 2. src/a.txt:2-3\n\n> b\n> c\n\n直して\n");
  });
  it("長い引用は途中で省く", () => {
    const quote = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    const text = formatPrompt([comment({ quote })], null);
    expect(text).toContain("> l11\n> …（全 30 行）");
    expect(text).toContain("/repo/src/a.txt:2-3");
  });
  it("壊れた保存データは捨てる", () => {
    expect(parseComments([null, { id: 1 }, comment(), { ...comment(), place: { kind: "lines", from: 0 } }])).toEqual([
      comment(),
      comment({ place: { kind: "none" } }),
    ]);
    expect(parseComments({})).toEqual([]);
  });
});

describe("コメントの一覧", () => {
  it("選んで書くと行に色が付いて保存され、まとめてコピーできる", async () => {
    const onJump = vi.fn();
    render(<><ViewerArea /><CommentPanel onJump={onJump} /></>);
    await waitFor(() => expect(document.querySelectorAll(".line")).toHaveLength(4));
    const lines = document.querySelectorAll(".line");
    select(lines[1].firstChild!, 0, lines[2].firstChild!, 1);
    commentOnSelection();
    fireEvent.change(await screen.findByLabelText("コメント", { selector: "textarea" }), { target: { value: "直して" } });
    fireEvent.click(screen.getByRole("button", { name: "追加" }));

    fireEvent.click(await screen.findByRole("button", { name: "2〜3 行目" }));
    expect(onJump).toHaveBeenCalledWith(tab.filePath, { kind: "lines", from: 2, to: 3 });
    await waitFor(() => expect(document.querySelectorAll("[data-commented]")).toHaveLength(2));
    expect(JSON.parse(saved.comments)[0]).toMatchObject({ body: "直して", anchor: "b\nc" });

    // コピーするときに、今のファイルの行に合わせ直す
    files[tab.filePath] = "new\na\nb\nc";
    fireEvent.click(screen.getByRole("button", { name: "まとめてコピー" }));
    await waitFor(() => expect(copied[0]).toContain("a.txt:3-4\n\n> b\n> c\n\n直して"));
  });

  it("すべて消した後に元に戻せる", async () => {
    useCommentStore.setState({ comments: [comment()] });
    useCommentStore.getState().clear();
    expect(useCommentStore.getState().comments).toEqual([]);
    const { useToastStore } = await import("../stores/toastStore");
    await useToastStore.getState().toasts.slice(-1)[0].action!.onClick();
    expect(useCommentStore.getState().comments).toEqual([comment()]);
  });
});
