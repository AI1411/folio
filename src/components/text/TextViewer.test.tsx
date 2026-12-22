import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useSearchStore } from "../../stores/searchStore";
import { TextViewer } from "./TextViewer";

// vi.fn() が返した拒否済み Promise を未処理の拒否として報告してしまうため、素の関数で差し替える
let readImpl: (path: string) => Promise<unknown> = () => Promise.resolve(null);
vi.mock("../../lib/textCommands", () => ({ readText: (path: string) => readImpl(path) }));
vi.mock("../../lib/highlighter", () => ({
  getHighlighter: () => Promise.reject(new Error("no highlighter in test")),
}));


const result = (text: string, truncated = false) => ({ text, encoding: "UTF-8", truncated, size: text.length });

describe("TextViewer", () => {
  beforeEach(() => {
    readImpl = () => Promise.resolve(null);
  });

  it("本文と行数を表示する", async () => {
    readImpl = () => Promise.resolve(result("a\nb\nc"));
    render(<TextViewer filePath="/tmp/x.log" />);
    expect(await screen.findByText(/3 行/)).toBeTruthy();
    expect(screen.getByTestId("text-viewer-body").textContent).toContain("b");
  });

  it("JSON は整形ボタンで切り替えられる", async () => {
    readImpl = () => Promise.resolve(result('{"a":1}'));
    render(<TextViewer filePath="/tmp/x.json" />);
    fireEvent.click(await screen.findByText("JSON を整形"));
    await waitFor(() => expect(screen.getByTestId("text-viewer-body").textContent).toContain('  "a": 1'));
  });

  it("JSON 以外には整形ボタンを出さない", async () => {
    readImpl = () => Promise.resolve(result('{"a":1}'));
    render(<TextViewer filePath="/tmp/x.txt" />);
    await screen.findByText(/1 行/);
    expect(screen.queryByText("JSON を整形")).toBeNull();
  });

  it("切り詰めた場合は注意書きを出す", async () => {
    readImpl = () => Promise.resolve(result("x", true));
    render(<TextViewer filePath="/tmp/big.log" />);
    expect(await screen.findByText(/先頭 5 MB/)).toBeTruthy();
  });

  it("読み込み失敗はエラーを表示する", async () => {
    readImpl = () => Promise.reject("バイナリファイルのためテキストとして開けません");
    render(<TextViewer filePath="/tmp/bin.log" />);
    expect((await screen.findByRole("alert")).textContent).toContain("バイナリ");
  });

  describe("検索", () => {
    const plain = { useRegex: false, caseSensitive: false };
    const current = () => screen.getByTestId("text-viewer-body").querySelector("[data-current]");

    beforeEach(() => {
      Element.prototype.scrollIntoView = vi.fn();
      act(() => useSearchStore.getState().close());
    });

    it("⌘F の検索語に目印を付け、次へ進める", async () => {
      readImpl = () => Promise.resolve(result("error 1\nok\nerror 2"));
      render(<TextViewer filePath="/tmp/x.log" />);
      await screen.findByText(/3 行/);
      act(() => {
        useSearchStore.getState().setOpen(true);
        useSearchStore.getState().setQuery("error");
      });
      expect(useSearchStore.getState().matchCount).toBe(2);
      expect(current()?.closest(".line")?.textContent).toBe("error 1");
      act(() => useSearchStore.getState().nextMatch());
      expect(current()?.closest(".line")?.textContent).toBe("error 2");
    });

    it("フォルダ内検索で選んだ行を指し、整形した表示は元に戻す", async () => {
      readImpl = () => Promise.resolve(result('{"a":1,\n"b":1,\n"c":1}'));
      render(<TextViewer filePath="/tmp/x.json" />);
      fireEvent.click(await screen.findByText("JSON を整形"));
      act(() =>
        useSearchStore.getState().jumpTo({ filePath: "/tmp/x.json", place: { kind: "line", line: 1 } }, "1", plain),
      );
      expect(current()?.closest(".line")?.textContent).toBe('"b":1,');
      expect(screen.getByText("JSON を整形")).toHaveAttribute("aria-pressed", "false");
    });

    it("行番号で開いた行を強調し、タブを戻しただけではスクロールし直さない", async () => {
      readImpl = () => Promise.resolve(result("a\nb\nc"));
      const view = render(<TextViewer filePath="/tmp/x.log" />);
      await screen.findByText(/3 行/);
      const target = () => screen.getByTestId("text-viewer-body").querySelector("[data-target-line]")?.textContent;
      act(() => useSearchStore.getState().goToLine("/tmp/x.log", 1));
      expect(target()).toBe("b");
      expect(useSearchStore.getState().isOpen).toBe(false);
      view.rerender(<TextViewer filePath="/tmp/x.log" isActive={false} />);
      view.rerender(<TextViewer filePath="/tmp/x.log" />);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
      act(() => useSearchStore.getState().goToLine("/tmp/x.log", 99));
      expect(target()).toBe("c");
      act(() => {
        useSearchStore.getState().setOpen(true);
        useSearchStore.getState().setQuery("a");
      });
      expect(target()).toBeUndefined();
    });

    it("裏のタブは、表示中のタブの件数を書き換えない", async () => {
      readImpl = () => Promise.resolve(result("error"));
      render(<TextViewer filePath="/tmp/x.log" isActive={false} />);
      await screen.findByText(/1 行/);
      act(() => {
        useSearchStore.setState({ isOpen: true, query: "error" });
        useSearchStore.getState().setMatchCount(7);
      });
      expect(useSearchStore.getState().matchCount).toBe(7);
    });
  });
});
