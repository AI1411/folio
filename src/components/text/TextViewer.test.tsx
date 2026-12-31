import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useSearchStore } from "../../stores/searchStore";
import { useReadMarksStore } from "../../stores/readMarksStore";
import { useToastStore } from "../../stores/toastStore";
import { viewportOf } from "../../lib/readMarks";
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

  it("どの行にも行番号を持たせ、本文の文字には含めない", async () => {
    readImpl = () => Promise.resolve(result("INFO a\n\u001b[31mb\u001b[0m\n\nc"));
    const numbers = () =>
      [...screen.getByTestId("text-viewer-body").querySelectorAll(".line")].map((el) => el.getAttribute("data-number"));
    const { unmount } = render(<TextViewer filePath="/tmp/numbered.log" />);
    await screen.findByText(/4 行/);
    expect(numbers()).toEqual(["1", "2", "3", "4"]);
    expect(screen.getByTestId("text-viewer-body").textContent).toBe("INFO a\nb\n\nc\n");
    unmount();
    readImpl = () => Promise.resolve(result('{"a":1}'));
    render(<TextViewer filePath="/tmp/numbered.json" />);
    fireEvent.click(await screen.findByText("JSON を整形"));
    await waitFor(() => expect(numbers()).toEqual(["1", "2", "3"]));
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

  describe("読み直し", () => {
    const sizes = (el: HTMLElement, scrollHeight: number) => {
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
      Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
    };

    it("ログは、末尾を見ているときだけ追記を追いかけ、折り返しの設定を保つ", async () => {
      readImpl = () => Promise.resolve(result("1\n2"));
      const view = render(<TextViewer filePath="/tmp/x.log" />);
      await screen.findByText(/2 行/);
      fireEvent.click(screen.getByText("折り返し"));
      const body = screen.getByTestId("text-viewer-body");
      sizes(body, 1000);
      body.scrollTop = 900;
      fireEvent.scroll(body);
      sizes(body, 1200);
      readImpl = () => Promise.resolve(result("1\n2\n3"));
      view.rerender(<TextViewer filePath="/tmp/x.log" reloadCount={1} />);
      await screen.findByText(/3 行/);
      expect(body.scrollTop).toBe(1200);
      expect(screen.getByText("折り返し")).toHaveAttribute("aria-pressed", "true");

      body.scrollTop = 300;
      fireEvent.scroll(body);
      readImpl = () => Promise.resolve(result("1\n2\n3\n4"));
      view.rerender(<TextViewer filePath="/tmp/x.log" reloadCount={2} />);
      await screen.findByText(/4 行/);
      expect(body.scrollTop).toBe(300);
    });

    it("読み直せなかったら、読めていた内容を残す", async () => {
      readImpl = () => Promise.resolve(result("a\nb"));
      const view = render(<TextViewer filePath="/tmp/x.log" />);
      await screen.findByText(/2 行/);
      readImpl = () => Promise.reject("見つかりません");
      view.rerender(<TextViewer filePath="/tmp/x.log" reloadCount={1} />);
      await act(async () => {});
      expect(screen.getByTestId("text-viewer-body").textContent).toContain("b");
      expect(useToastStore.getState().toasts.slice(-1)[0]?.message).toContain("見つかりません");
    });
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

    it("読み直しても、指している一致と読んでいる場所を変えない", async () => {
      readImpl = () => Promise.resolve(result("error 1\nok\nerror 2"));
      const view = render(<TextViewer filePath="/tmp/x.log" />);
      await screen.findByText(/3 行/);
      act(() => useSearchStore.setState({ isOpen: true, query: "error" }));
      act(() => useSearchStore.getState().nextMatch());
      expect(current()?.closest(".line")?.textContent).toBe("error 2");
      vi.mocked(Element.prototype.scrollIntoView).mockClear();

      readImpl = () => Promise.resolve(result("error 1\nok\nerror 2\nerror 3"));
      view.rerender(<TextViewer filePath="/tmp/x.log" reloadCount={1} />);
      await screen.findByText(/4 行/);
      expect(screen.getByTestId("text-viewer-body").textContent).toBe("error 1\nok\nerror 2\nerror 3\n");
      expect(useSearchStore.getState()).toMatchObject({ matchCount: 3, currentMatchIndex: 1 });
      expect(current()?.closest(".line")?.textContent).toBe("error 2");
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
      act(() => useSearchStore.getState().nextMatch());
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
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

describe("TextViewer の前回読んだ後の変化の印", () => {
  const marked = () =>
    Array.from(document.querySelectorAll("[data-unread]")).map((el) => [el.textContent, el.getAttribute("data-unread")]);

  it("変わった行に付き、整形した表示では消え、移動すると元の表示に戻る", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    readImpl = () => Promise.resolve(result('{\r\n"a": 1,\r\n"b": 2\r\n}'));
    render(<TextViewer tabId="m" filePath="/tmp/m.json" />);
    await screen.findByText(/4 行/);
    const show = (total: number) =>
      act(() =>
        useReadMarksStore.setState({ tabs: { m: { version: 1, total, changed: [[1, 2]], removed: [4] } } })
      );
    // 読み直しの途中で行数が合わない間は付けない
    show(9);
    expect(marked()).toEqual([]);
    show(4);
    expect(marked()).toEqual([[expect.stringContaining('"a": 1'), "changed"], ["}", "removed-after"]]);

    fireEvent.click(screen.getByText("JSON を整形"));
    expect(marked()).toEqual([]);
    expect(viewportOf("m")?.visible()).toEqual([]);
    act(() => viewportOf("m")?.reveal(1));
    expect(marked()).toHaveLength(2);
  });
});
