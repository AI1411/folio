import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 20,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 20 })),
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

import { ChangesPanel } from "../components/review/ChangesPanel";
import { ReviewView } from "../components/review/ReviewView";
import { formatPrompt, parseComments, placeLabel, type Comment } from "../lib/comments";
import { pickPassage } from "../lib/passage";
import { useCommentStore } from "../stores/commentStore";
import { useFolderStore } from "../stores/folderStore";
import { finishShown, useReviewedStore } from "../stores/reviewedStore";
import { useReviewStore } from "../stores/reviewStore";
import { useTabStore } from "../stores/tabStore";
import type { ChangedFile, ChangeList, DiffLine, Revisions } from "../types";

const mockInvoke = vi.mocked(invoke);
const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
  path, from: null, change: "modified", added: 1, removed: 1, id: "0..1", ...over,
});
const a = file("a.ts");
const b = file("src/b.ts", { change: "renamed", from: "src/old.ts" });
const c = file("src/c.png", { change: "deleted", added: null, removed: null });
let list: ChangeList | string;
let lines: DiffLine[];
const commit = { id: "c0ffee00", short: "c0ffee0", subject: "直した", is_merge: false };
const revisions: Revisions = {
  branches: ["origin/main", "main"],
  default_branch: "origin/main",
  commits: [
    { ...commit, author: "AI", time: 1_790_000_000 },
    { id: "beef0000", short: "beef000", subject: "足した", author: "人", time: 1_780_000_000, is_merge: true },
  ],
};

beforeEach(() => {
  list = { commit: "abc1234", branch: null, files: [a, b, c], truncated: false };
  lines = [
    { left: 1, right: 1, after: "same", same: true },
    { left: 2, right: 2, before: "old two", after: "new two", same: false },
    { left: 3, right: null, before: "old three", after: null, same: false },
    { left: null, right: 3, after: "added", same: false },
  ];
  mockInvoke.mockReset().mockImplementation(async (cmd) => {
    if (cmd === "git_changes") {
      if (typeof list === "string") throw list;
      return structuredClone(list);
    }
    if (cmd === "git_revisions") return revisions;
    if (cmd === "diff_change") return { kind: "text", base: "前回のコミット (abc1234)", lines };
    return null;
  });
  useFolderStore.setState({ root: "/r" });
  useReviewStore.setState({ root: null, scope: { kind: "working" }, picking: false, revisions: null, list: null, error: null, shown: null });
  useReviewedStore.setState({ marks: new Set() });
  useCommentStore.setState({ comments: [], draft: null, draftBody: "", isOpen: false });
});

describe("変更の一覧", () => {
  it("種類と行数を出し、矢印キーで順に選ぶ", async () => {
    await act(() => useReviewStore.getState().refresh());
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    expect(screen.getByText("3 ファイル")).toBeTruthy();
    const files = () => within(screen.getByRole("listbox", { name: "変更したファイル" })).getAllByRole("option");
    expect(files().map((o) => o.textContent)).toEqual([
      "変更a.ts+1 −1", "名前b.tssrc+1 −1", "削除c.pngsrc",
    ]);
    const box = screen.getByRole("listbox", { name: "変更したファイル" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(useReviewStore.getState().shown?.path).toBe("src/b.ts");
    fireEvent.contextMenu(files()[2]);
    expect(screen.queryByText("ファイルを開く")).toBeNull();
  });

  it("Git の管理下に無いフォルダでは、その旨を出す", async () => {
    list = "Git で管理しているフォルダの中にありません";
    await act(() => useReviewStore.getState().refresh());
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("Git で管理している");
  });

  it("端では止まり、一覧から消えたファイルからは隣へ移る", async () => {
    const { refresh, show, step } = useReviewStore.getState();
    await refresh();
    const shown = () => useReviewStore.getState().shown?.path;
    show(c);
    step(1);
    expect(shown()).toBe("src/c.png");
    show(b);
    list = { commit: "abc1234", branch: null, files: [a, c], truncated: false };
    await refresh();
    expect(shown()).toBe("src/b.ts");
    step(1);
    expect(shown()).toBe("src/c.png");
    show(b);
    step(-1);
    expect(shown()).toBe("a.ts");
  });

  it("中身が同じなら、一覧も差分も作り直さない", async () => {
    await useReviewStore.getState().refresh();
    const before = useReviewStore.getState().list;
    await useReviewStore.getState().refresh();
    expect(useReviewStore.getState().list).toBe(before);
  });

  it("別のフォルダを開くと、前の一覧と差分を捨てる", async () => {
    await useReviewStore.getState().refresh();
    useReviewStore.getState().show(a);
    useFolderStore.setState({ root: "/other" });
    list = "だめ";
    await useReviewStore.getState().refresh();
    expect(useReviewStore.getState()).toMatchObject({ root: "/other", list: null, shown: null, error: "だめ" });
  });
});

describe("見る範囲", () => {
  const scopes = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "git_changes").map(([, args]) => (args as { scope: unknown }).scope);
  const choose = (value: string) => fireEvent.change(screen.getByLabelText("変更を見る範囲"), { target: { value } });

  it("ブランチ全体では、元のブランチを自動で選び、変えられる", async () => {
    await act(() => useReviewStore.getState().refresh());
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    choose("branch");
    expect(await screen.findByText("自動 (origin/main)")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("元のブランチ"), { target: { value: "main" } });
    await waitFor(() => expect(scopes()).toEqual([
      { kind: "working" }, { kind: "branch", base: null }, { kind: "branch", base: "main" },
    ]));
  });

  it("元のブランチが見つからなければ、理由と選ぶ欄を出す", async () => {
    list = "元のブランチが見つかりません";
    await act(() => useReviewStore.getState().setScope({ kind: "branch", base: null }));
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("見つかりません");
    expect(await screen.findByRole("option", { name: "main" })).toBeTruthy();
  });

  it("コミットを絞り込んで選ぶと、そのコミットの変更を出し、調べ直さない", async () => {
    await act(() => useReviewStore.getState().refresh());
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    choose("commit");
    fireEvent.change(await screen.findByLabelText("コミットを絞り込む"), { target: { value: "直し ai" } });
    expect(screen.queryByText("足した")).toBeNull();
    fireEvent.click(screen.getByText("直した"));
    await screen.findByText("3 ファイル");
    expect(scopes()[1]).toEqual({ kind: "commit", ...commit });
    await act(() => useReviewStore.getState().refresh());
    expect(scopes()).toHaveLength(2);
  });

  it("前の範囲を調べている途中で変えても、前の結果を出さない", async () => {
    let finish: (list: ChangeList) => void = () => {};
    mockInvoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = useReviewStore.getState().refresh();
    await Promise.resolve();
    const second = useReviewStore.getState().setScope({ kind: "commit", ...commit });
    finish({ commit: "old", branch: null, files: [], truncated: false });
    await Promise.all([first, second]);
    expect(useReviewStore.getState()).toMatchObject({ scope: { kind: "commit" }, list: { commit: "abc1234" } });
  });
});

describe("確認済みの印", () => {
  it("残りの件数を出し、中身が変わると外れ、読み直しても残る", async () => {
    await act(() => useReviewStore.getState().refresh());
    render(<ChangesPanel root="/r" onOpenFile={() => {}} />);
    fireEvent.click(screen.getByLabelText("a.ts を確認済みにする"));
    fireEvent.click(screen.getByLabelText("src/b.ts を確認済みにする"));
    expect(screen.getByText("残り 1")).toBeTruthy();

    const saved = mockInvoke.mock.calls.filter(([cmd]) => cmd === "save_app_data").pop()![1] as { value: string };
    useReviewedStore.setState({ marks: new Set() });
    mockInvoke.mockImplementationOnce(async () => saved.value);
    await act(() => useReviewedStore.getState().loadFromDisk());
    expect(screen.getByText("残り 1")).toBeTruthy();

    list = { commit: "abc1234", branch: null, files: [{ ...a, id: "0..2" }, b, c], truncated: false };
    await act(() => useReviewStore.getState().refresh());
    expect(screen.getByText("残り 2")).toBeTruthy();
    // コミットしただけなら、別の範囲で見ても付いたまま
    await act(() => useReviewStore.getState().setScope({ kind: "commit", ...commit }));
    expect((screen.getByLabelText("src/b.ts を確認済みにする") as HTMLInputElement).checked).toBe(true);
  });

  it("確認済みにすると、まだ見ていない次のファイルへ移る", async () => {
    await useReviewStore.getState().refresh();
    useReviewedStore.getState().set("/r", b, true);
    useReviewStore.getState().show(a);
    const shown = () => useReviewStore.getState().shown?.path;
    expect(finishShown()).toBe(true);
    expect(shown()).toBe("src/c.png");
    expect(finishShown()).toBe(false);
    expect(shown()).toBe("src/c.png");
  });
});

describe("差分のレビュー", () => {
  const Shown = () => {
    const shown = useReviewStore((s) => s.shown);
    return shown && <ReviewView key={shown.path} root="/r" file={shown} onOpenFile={() => {}} onFinish={finishShown} />;
  };
  const show = async (target: ChangedFile) => {
    await useReviewStore.getState().refresh();
    useReviewStore.getState().show(target);
    render(<Shown />);
    await screen.findByText(/^\+/);
  };
  const diffs = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "diff_change");

  it("ファイルが書き換わると比べ直し、消えると知らせる", async () => {
    await show(b);
    expect(diffs()[0][1]).toMatchObject({ root: "/r", path: "src/b.ts", from: "src/old.ts" });
    list = { commit: "abc1234", branch: null, files: [a, { ...b, id: "0..2" }, c], truncated: false };
    await act(() => useReviewStore.getState().refresh());
    await waitFor(() => expect(diffs()).toHaveLength(2));
    list = { commit: "def", branch: null, files: [a, c], truncated: false };
    await act(() => useReviewStore.getState().refresh());
    expect(screen.getByText(/一覧から無くなりました/)).toBeTruthy();
    expect(screen.queryByText("ファイルを開く")).toBeNull();
  });

  it("タブを選ぶと閉じる", async () => {
    await show(a);
    act(() => useTabStore.getState().setActiveTab("t"));
    expect(screen.queryByLabelText("変更のレビュー")).toBeNull();
  });

  const select = (from: string, to: string) => {
    const node = (text: string) => {
      const span = [...document.querySelectorAll("[data-line-text]")].find((el) => el.textContent === text)!;
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      return walker.nextNode()!;
    };
    const range = document.createRange();
    range.setStart(node(from), 0);
    const end = node(to);
    range.setEnd(end, (end as Text).length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };

  it("右側では今の行、左側では変わる前の行にコメントが付く", async () => {
    await show(b);
    // 間に反対側の行が挟まっていても、選び始めた側だけを引用する
    select("same", "added");
    expect(pickPassage(undefined)).toMatchObject({ filePath: "/r/src/b.ts" });
    const left = document.querySelectorAll('[data-side="left"]');
    const right = await waitFor(() => {
      const lines = document.querySelectorAll('[data-side="right"]');
      expect(lines.length).toBeGreaterThan(1);
      return lines;
    });
    const range = document.createRange();
    range.selectNodeContents(right[1].querySelector("[data-line-text]")!);
    range.setEndAfter(right[3].querySelector("[data-line-text]")!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(pickPassage(undefined)).toMatchObject({
      filePath: "/r/src/b.ts", quote: "new two\nadded", place: { kind: "lines", from: 2, to: 3 },
    });
    range.setStart(left[1].querySelector("[data-line-text]")!, 0);
    range.setEndAfter(left[2].querySelector("[data-line-text]")!);
    const old = { kind: "old_lines", from: 2, to: 3, base: "前回のコミット (abc1234)", path: "/r/src/old.ts" };
    expect(pickPassage(undefined)).toMatchObject({ filePath: "/r/src/b.ts", quote: "old two\nold three", place: old });

    fireEvent.contextMenu(left[1]);
    fireEvent.click(screen.getByText("コメントを付ける"));
    act(() => useCommentStore.getState().setDraftBody("消さないで"));
    await act(() => useCommentStore.getState().addDraft());
    expect([...document.querySelectorAll("[data-commented]")].map((el) => el.textContent)).toEqual(["2old two", "3old three"]);
  });
});

describe("過去のコミットの行へのコメント", () => {
  it("右側の行も、今のファイルの行と区別する", async () => {
    const scope = { kind: "commit", ...commit } as const;
    await useReviewStore.getState().setScope(scope);
    useReviewStore.getState().show(a);
    render(<ReviewView root="/r" file={a} onOpenFile={() => {}} onFinish={() => {}} />);
    fireEvent.click(await screen.findByText("確認済みにして次へ"));
    const right = document.querySelectorAll('[data-side="right"]');
    const range = document.createRange();
    range.selectNodeContents(right[1].querySelector("[data-line-text]")!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const passage = pickPassage(undefined)!;
    expect(passage.place).toEqual({ kind: "old_lines", from: 2, to: 2, base: "コミット c0ffee0", path: null, after: true, scope });
    useCommentStore.getState().startDraft(passage);
    useCommentStore.getState().setDraftBody("ここ");
    await act(() => useCommentStore.getState().addDraft());
    expect([...document.querySelectorAll("[data-commented]")].map((el) => el.textContent)).toEqual(["2new two"]);
    const { comments } = useCommentStore.getState();
    expect(formatPrompt(comments, "/r")).toContain("## 1. a.ts の、コミット c0ffee0 の 2 行目（今のファイルの行番号ではありません）");
    expect(parseComments(JSON.parse(JSON.stringify(comments)))).toEqual(comments);
    const before = { ...comments[0], place: { kind: "old_lines", from: 2, to: 2, base: "1 つ前のコミット (def)", path: null, scope } } as Comment;
    expect(placeLabel(before.place)).toBe("コミット c0ffee0 で変わる前の 2 行目");
  });
});

describe("変わる前の行へのコメント", () => {
  const comment: Comment = {
    id: "1", filePath: "/r/b.ts", quote: "x", body: "戻して", anchor: null, stale: false,
    place: { kind: "old_lines", from: 4, to: 5, base: "前回のコミット (abc1234)", path: "/r/old.ts" },
  };

  it("コピーした文で、今の行番号と区別できる", () => {
    const text = formatPrompt([comment, { ...comment, id: "2", place: { kind: "lines", from: 4, to: 4 } }], "/r");
    expect(text).toContain(
      "## 1. b.ts の、変わる前の 4-5 行目（前回のコミット (abc1234) での行番号。当時のパスは old.ts。今のファイルの行番号ではありません）"
    );
    expect(text).toContain("## 2. b.ts:4\n");
    expect(placeLabel(comment.place)).toBe("変わる前の 4-5 行目");
  });

  it("保存して読み直せる", () => {
    expect(parseComments(JSON.parse(JSON.stringify([comment])))).toEqual([comment]);
  });
});
