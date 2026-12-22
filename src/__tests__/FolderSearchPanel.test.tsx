import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderSearchProgress } from "../lib/folderSearch";
import type { SearchHit } from "../types";

const searchFolder = vi.fn();
vi.mock("../lib/folderSearch", () => ({
  MAX_TOTAL_HITS: 2000,
  searchFolder: (...args: unknown[]) => searchFolder(...args),
}));

import { FolderSearchPanel } from "../components/FolderSearchPanel";
import { useFolderSearchStore } from "../stores/folderSearchStore";

const cell: SearchHit = {
  place: { kind: "cell", row: 11, col: 1, column: "住所", sheet: null },
  before: "", matched: "東京", after: "都",
};
const page: SearchHit = {
  place: { kind: "page", pageIndex: 2, matchIndexOnPage: 0 },
  before: "", matched: "東京", after: "",
};
const file = (relative: string) => ({
  path: `/r/${relative}`, relative, format: "csv" as const, size: 1, modified: 1,
});
const progress: FolderSearchProgress = {
  results: [
    { file: file("sub/a.csv"), hits: [cell], truncated: false },
    { file: file("b.pdf"), hits: [page], truncated: true },
  ],
  failed: [{ file: file("c.pdf"), message: "読めません" }],
  searched: 3, total: 3, filesTruncated: false, hitsTruncated: false,
};
const type = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
const settle = () => act(() => vi.advanceTimersByTimeAsync(1000));

describe("FolderSearchPanel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    searchFolder.mockReset();
    searchFolder.mockImplementation(async (_r, _q, _o, _s, report) => report(progress));
    useFolderSearchStore.setState({
      query: "", options: { useRegex: false, caseSensitive: false },
      status: "idle", error: null, progress: null, searched: null,
    });
    return () => vi.useRealTimers();
  });

  it("入力が止まってから 1 度だけ検索し、結果を選ぶと検索した語と一緒に渡す", async () => {
    const onOpenHit = vi.fn();
    render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={onOpenHit} />);
    type("東");
    type("東京");
    await settle();
    expect(searchFolder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("2 ファイルに 2 件");
    expect(screen.getByText("12 行・住所")).toBeInTheDocument();
    expect(screen.getByText("p.3")).toBeInTheDocument();
    expect(screen.getByText("検索できなかったファイル 1 件")).toBeInTheDocument();

    type("東京都"); // 入力途中の語ではなく、結果を出した語で開く
    fireEvent.click(screen.getByText("12 行・住所"));
    expect(onOpenHit).toHaveBeenCalledWith("/r/sub/a.csv", cell, "東京", { useRegex: false, caseSensitive: false });
  });

  it("日本語の変換中は検索しない", async () => {
    render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={vi.fn()} />);
    const input = screen.getByRole("searchbox");
    fireEvent.compositionStart(input);
    type("とうきょう");
    await settle();
    expect(searchFolder).not.toHaveBeenCalled();
    type("東京");
    fireEvent.compositionEnd(input);
    await settle();
    expect(searchFolder.mock.calls.map((c) => c[1])).toEqual(["東京"]);
  });

  it("表示し直しただけでは検索し直さず、Enter では検索し直す", async () => {
    const view = render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={vi.fn()} />);
    type("東京");
    await settle();
    view.unmount();
    render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={vi.fn()} />);
    await settle();
    expect(searchFolder).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    await settle();
    expect(searchFolder).toHaveBeenCalledTimes(2);
  });

  it("↑↓ で結果を移動する", async () => {
    render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={vi.fn()} />);
    type("東京");
    await settle();
    const input = screen.getByRole("searchbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toHaveTextContent("12 行・住所");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toHaveTextContent("p.3");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });

  it("失敗したら理由を表示する", async () => {
    searchFolder.mockRejectedValue(new Error("正規表現が正しくありません"));
    render(<FolderSearchPanel root="/r" focusSeq={0} onOpenHit={vi.fn()} />);
    type("(");
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("正規表現が正しくありません");
  });
});
