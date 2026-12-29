import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { SHORTCUT_COMMANDS } from "../lib/appCommands";
import { QuickOpen } from "../components/QuickOpen";
import { useRecentFilesStore, useTabStore } from "../stores";
import { useFolderStore } from "../stores/folderStore";

const recent = (path: string) => ({
  path, name: path.split("/").pop()!, format: "text" as const, openedAt: "",
});
const input = () => screen.getByRole("combobox");
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const options = () => screen.queryAllByRole("option").map((o) => o.getAttribute("title"));
const show = async () => {
  const props = { onOpen: vi.fn(), onClose: vi.fn() };
  render(<QuickOpen {...props} />);
  await act(async () => {});
  return props;
};

describe("QuickOpen", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    invoke.mockReset();
    invoke.mockResolvedValue({ files: ["src/main.rs", "src/lib.rs", "a.csv", "b.pdf"], truncated: false });
    useFolderStore.setState({ root: "/r" });
    useRecentFilesStore.setState({ recentFiles: [recent("/r/src/lib.rs"), recent("/else/memo.md")] });
    useTabStore.setState({ tabs: [], activeTabId: null });
  });

  it("名前の一部と行番号で開く", async () => {
    const { onOpen, onClose } = await show();
    type("main:120");
    expect(options()).toEqual(["/r/src/main.rs"]);
    expect(screen.getByRole("option")).toHaveTextContent("120 行");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("/r/src/main.rs", 119);
    expect(onClose).toHaveBeenCalled();
  });

  it("入力前は、最近開いたファイルを先に、表示中のファイルを除いて並べる", async () => {
    useTabStore.setState({
      tabs: [{ id: "t", title: "lib.rs", filePath: "/r/src/lib.rs", format: "text", isDirty: false, reloadCount: 0 }],
      activeTabId: "t",
    });
    await show();
    expect(options()).toEqual(["/else/memo.md", "/r/src/main.rs", "/r/a.csv", "/r/b.pdf"]);
  });

  it(":行番号 だけなら、表示中のファイルの行へ移動する", async () => {
    useTabStore.setState({
      tabs: [{ id: "t", title: "lib.rs", filePath: "/r/src/lib.rs", format: "text", isDirty: false, reloadCount: 0 }],
      activeTabId: "t",
    });
    const { onOpen } = await show();
    type(":5");
    expect(options()).toEqual(["/r/src/lib.rs"]);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("/r/src/lib.rs", 4);
  });

  it("↑↓ で選び、端では反対側へ回る。入力を変えると先頭に戻る", async () => {
    const { onOpen } = await show();
    type("rs");
    const selected = () => screen.getByRole("option", { selected: true }).getAttribute("title");
    expect(selected()).toBe("/r/src/lib.rs");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(selected()).toBe("/r/src/main.rs");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(selected()).toBe("/r/src/lib.rs");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    type("src rs");
    expect(selected()).toBe("/r/src/lib.rs");
    fireEvent.click(screen.getByTitle("/r/src/main.rs"));
    expect(onOpen).toHaveBeenCalledWith("/r/src/main.rs", null);
  });

  it("日本語の変換を確定する Enter では開かない", async () => {
    const { onOpen } = await show();
    type("main");
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("Esc で閉じると、元の場所にフォーカスを戻す", async () => {
    const before = document.createElement("textarea");
    document.body.append(before);
    before.focus();
    const props = { onOpen: vi.fn(), onClose: vi.fn() };
    const view = render(<QuickOpen {...props} />);
    await act(async () => {});
    expect(input()).toHaveFocus();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
    view.unmount();
    expect(before).toHaveFocus();
    before.remove();
  });

  it("行を指定できない形式では、行番号を使わないことを示す", async () => {
    const { onOpen } = await show();
    type("b.pdf:3");
    expect(screen.getByRole("option")).toHaveTextContent("この形式は行を指定できません");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("/r/b.pdf", null);
  });

  it("表も行番号で開ける", async () => {
    const { onOpen } = await show();
    type("a.csv:120");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("/r/a.csv", 119);
  });

  it("> で始めると機能を探し、閉じて選択を戻してから呼び出す", async () => {
    const text = document.createElement("p");
    text.textContent = "売上は 1,284 万円";
    document.body.append(text);
    window.getSelection()!.selectAllChildren(text);
    const onRun = vi.fn();
    const props = { onOpen: vi.fn(), onClose: vi.fn(), onRun, commands: SHORTCUT_COMMANDS };
    const view = render(<QuickOpen {...props} />);
    await act(async () => {});
    type("＞差分");
    expect(screen.getByRole("option")).toHaveTextContent("前回のコミットとの差分⇧⌘D");
    window.getSelection()!.removeAllRanges(); // 入力欄に打つと、本文の選択は消える
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ combo: "cmd+shift+d" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onOpen).not.toHaveBeenCalled();
    view.unmount();
    expect(window.getSelection()!.toString()).toBe("売上は 1,284 万円");
    text.remove();
  });

  it("フォルダを開いていなければ、最近開いたファイルから探す", async () => {
    useFolderStore.setState({ root: null });
    await show();
    expect(invoke).not.toHaveBeenCalled();
    expect(options()).toEqual(["/r/src/lib.rs", "/else/memo.md"]);
    expect(screen.getByText(/フォルダを開くと/)).toBeInTheDocument();
  });

  it("一覧を読めなければ理由を出す", async () => {
    invoke.mockRejectedValue("権限がありません");
    useFolderStore.setState({ root: "/other" });
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("権限がありません");
  });
});
