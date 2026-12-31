import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TextViewer } from "../components/text/TextViewer";
import { parseAnsiLine, stripAnsi } from "../lib/ansi";
import { linesAtLevel, openFormats } from "../lib/logLines";
import { useSearchStore } from "../stores/searchStore";
import { useTabStore } from "../stores/tabStore";

const readText = vi.hoisted(() => vi.fn());
vi.mock("../lib/textCommands", () => ({ readText }));

const E = "\x1b";

describe("parseAnsiLine", () => {
  const styles = (line: string, open?: string) =>
    parseAnsiLine(line, open).spans.map(({ text, style }) => [text, style?.color, style?.fontWeight, style?.backgroundColor]);

  it("色と太字を分け、リセットで戻す", () => {
    expect(styles(`${E}[1;31mERROR${E}[0m ok ${E}[92mg${E}[39m.`)).toEqual([
      ["ERROR", "var(--ansi-1)", 600, undefined],
      [" ok ", undefined, undefined, undefined],
      ["g", "var(--ansi-10)", undefined, undefined],
      [".", undefined, undefined, undefined],
    ]);
  });

  it("256 色と RGB の後の番号を、別の書式と取り違えない", () => {
    expect(styles(`${E}[38;5;196;1mx`)).toEqual([["x", expect.stringContaining("rgb(255 0 0)"), 600, undefined]]);
    expect(styles(`${E}[48;2;1;31;4mx`)).toEqual([["x", undefined, undefined, "rgb(1 31 4)"]]);
    expect(styles(`${E}[38:2::1:2:3mx`)[0][1]).toContain("rgb(1 2 3)");
  });

  it("書式は次の行へ続く", () => {
    const { close } = parseAnsiLine(`${E}[33mwarn`);
    expect(styles("more", close)).toEqual([["more", "var(--ansi-3)", undefined, undefined]]);
    const text = `a\n${E}[33mb\nc${E}[0m\nd`;
    expect(openFormats(text, text.split("\n"))?.map(Boolean)).toEqual([false, false, true, false]);
    expect(openFormats("a\r\nb", ["a\r", "b"])).toBeNull();
  });

  it("色以外の命令は読み捨て、上書きされた行は最後の内容だけにする", () => {
    expect(stripAnsi(`${E}[2K${E}[1G10%\r${E}[2K100%`)).toBe("100%");
    expect(stripAnsi(`${E}]8;;https://a.example${E}\\link${E}]8;;${E}\\ ${E}(Bx`)).toBe("link x");
    expect(stripAnsi("a\r")).toBe("a\r");
  });
});

describe("linesAtLevel", () => {
  const shown = (lines: string[], min: "info" | "warn" | "error") => lines.filter((_, i) => linesAtLevel(lines, min)[i]);

  it("スタックトレースは、元のエラーと一緒に残す", () => {
    const lines = ["INFO start", "ERROR boom", "    at a.ts:1", "Caused by: x", "ready", "WARN slow", ""];
    expect(shown(lines, "error")).toEqual(["ERROR boom", "    at a.ts:1", "Caused by: x"]);
    expect(shown(lines, "warn")).toEqual(["ERROR boom", "    at a.ts:1", "Caused by: x", "WARN slow"]);
  });

  it("時刻の付いたログでは、時刻の無い行を続きとみなす。色が付いていてもレベルを読む", () => {
    const lines = [`2026-12-25 10:00:00 ${E}[31mERROR${E}[0m boom`, "ValueError: x", "2026-12-25 10:00:01 INFO ok", "y"];
    expect(shown(lines, "error")).toEqual(lines.slice(0, 2));
  });

  it("JSON のログは level の値を見る", () => {
    const lines = ['{"level":"info","msg":"no error"}', '{"level":50,"msg":"x"}', '{"msg":"y","severity":"WARNING"}'];
    expect(shown(lines, "error")).toEqual([lines[1]]);
    expect(shown(lines, "warn")).toEqual(lines.slice(1));
  });
});

describe("TextViewer のログ", () => {
  const body = () => screen.getByTestId("text-viewer-body");
  const visible = () => [...body().querySelectorAll(".line:not([data-filtered])")].map((el) => [el.getAttribute("data-number"), el.textContent]);
  const result = (text: string, truncated = false) => ({ text, encoding: "UTF-8", truncated, size: 1 });
  const tab = { id: "t", title: "x", filePath: "/x.log", isDirty: false, reloadCount: 0 };

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    useSearchStore.setState(useSearchStore.getInitialState(), true);
    useTabStore.setState({ tabs: [tab], activeTabId: "t" });
    readText.mockReset().mockResolvedValue(result(`INFO a\n${E}[31mERROR${E}[0m b\n  at c\nINFO d`));
  });

  it("レベルで絞り込んでも元の行番号を出し、行への移動で絞り込みをやめる", async () => {
    render(<TextViewer tabId="t" filePath="/x.log" />);
    fireEvent.change(await screen.findByLabelText("表示するレベル"), { target: { value: "error" } });
    expect(visible()).toEqual([["2", "ERROR b"], ["3", "  at c"]]);
    expect(screen.getByText(/2 \/\s*4 行/)).toBeTruthy();
    expect(body().querySelectorAll(".line")).toHaveLength(4);
    act(() => useSearchStore.getState().goToLine("/x.log", 3));
    expect(visible()).toHaveLength(4);
    expect(body().querySelector("[data-target-line]")?.textContent).toBe("INFO d");
  });

  it("続いている出力は末尾を読み、行番号を出さない。先頭の表示に切り替えられる", async () => {
    useTabStore.setState({ tabs: [{ ...tab, live: true }], activeTabId: "t" });
    readText.mockImplementation(async (_: string, tail: boolean) => result(tail ? "end" : "start", true));
    render(<TextViewer tabId="t" filePath="/x.log" />);
    expect(await screen.findByText(/末尾の約 5 MB/)).toBeTruthy();
    expect(body().hasAttribute("data-trace-lines")).toBe(false);
    expect(visible()).toEqual([[null, "end"]]);
    fireEvent.click(screen.getByText("末尾を表示"));
    expect(await screen.findByText(/先頭 5 MB/)).toBeTruthy();
    expect(body().textContent).toBe("start\n");
    expect(body().hasAttribute("data-trace-lines")).toBe(true);
  });
});
