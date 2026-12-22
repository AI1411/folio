import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSearchStore } from "../../stores/searchStore";
import { useToastStore } from "../../stores/toastStore";
import { useTreeStore } from "../../stores/treeStore";
import { TextViewer } from "./TextViewer";

let text = "";
vi.mock("../../lib/textCommands", () => ({
  readText: () => Promise.resolve({ text, encoding: "UTF-8", truncated: text.startsWith("CUT"), size: text.length }),
}));
vi.mock("../../lib/highlighter", () => ({
  getHighlighter: () => Promise.reject(new Error("no highlighter in test")),
}));
const copied: string[] = [];
let copyFails = false;
vi.mock("../../lib/clipboard", () => ({
  copyText: (t: string) => {
    if (copyFails) return Promise.reject(new Error("使えません"));
    copied.push(t);
    return Promise.resolve();
  },
}));

const JSON_TEXT = '{\n"items": [{"id": 7, "name": "Bob"}],\n"total": 1\n}';

const labels = () => screen.getAllByRole("treeitem").map((r) => r.textContent);
const row = (label: string) => screen.getAllByRole("treeitem").find((r) => r.textContent?.startsWith(label))!;

async function openTree(content: string, filePath = "/tmp/x.json") {
  text = content;
  const view = render(<TextViewer tabId="t1" filePath={filePath} />);
  fireEvent.click(await screen.findByText("ツリー"));
  return view;
}

describe("ツリー表示", () => {
  beforeEach(() => {
    copied.length = 0;
    copyFails = false;
    // jsdom は大きさを測れないので、画面に行が入る高さを返す
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
    HTMLElement.prototype.scrollTo = vi.fn() as never;
    useTreeStore.setState({ tabs: {} });
    useToastStore.setState({ toasts: [] });
    act(() => useSearchStore.getState().close());
  });
  afterEach(() => vi.restoreAllMocks());

  it("最初は 2 階層目まで開き、行ごとに開閉できる", async () => {
    await openTree(JSON_TEXT);
    expect(labels()).toEqual(["2 項目", "items1 件", "02 項目", "total1"]);
    fireEvent.click(within(row("0")).getByRole("button"));
    expect(labels()).toEqual(["2 項目", "items1 件", "02 項目", "id7", 'name"Bob"', "total1"]);
    fireEvent.doubleClick(row("items"));
    expect(labels()).toEqual(["2 項目", "items1 件", "total1"]);
  });

  it("すべて開く、すべて閉じる", async () => {
    await openTree(JSON_TEXT);
    fireEvent.click(screen.getByText("すべて開く"));
    expect(labels()).toHaveLength(6);
    fireEvent.click(screen.getByText("すべて閉じる"));
    expect(labels()).toHaveLength(3);
  });

  it("選んだ行の場所を下に出し、ボタンでコピーする", async () => {
    await openTree(JSON_TEXT);
    fireEvent.click(screen.getByText("すべて開く"));
    fireEvent.click(row("id"));
    expect(screen.getByTestId("tree-path").textContent).toBe(".items[0].id");
    fireEvent.click(screen.getByText("パスをコピー"));
    await waitFor(() => expect(copied).toEqual([".items[0].id"]));
  });

  it("右クリックのメニューから、場所、キー、値をコピーできる", async () => {
    await openTree(JSON_TEXT);
    fireEvent.click(screen.getByText("すべて開く"));
    for (const item of ["パスをコピー", "キーをコピー", "値をコピー"]) {
      fireEvent.contextMenu(row("name"));
      fireEvent.click(within(screen.getByRole("menu")).getByText(item));
    }
    await waitFor(() => expect(copied).toEqual([".items[0].name", "name", "Bob"]));
    fireEvent.contextMenu(row("items"));
    expect(within(screen.getByRole("menu")).getByText("値をコピー")).toBeDisabled();
  });

  it("コピーできなかったら知らせる", async () => {
    copyFails = true;
    await openTree(JSON_TEXT);
    fireEvent.click(row("total"));
    fireEvent.click(screen.getByText("パスをコピー"));
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.message.includes("使えません"))).toBe(true));
  });

  it("矢印キーで移動と開閉ができる", async () => {
    await openTree(JSON_TEXT);
    const tree = screen.getByRole("tree");
    const path = () => screen.getByTestId("tree-path").textContent;
    const press = (key: string) => fireEvent.keyDown(tree, { key });
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    expect(path()).toBe(".items[0]");
    press("ArrowRight");
    press("ArrowRight");
    expect(path()).toBe(".items[0].id");
    press("ArrowLeft");
    expect(path()).toBe(".items[0]");
    press("ArrowLeft");
    expect(labels()).toHaveLength(4);
    press("End");
    expect(path()).toBe(".total");
  });

  it("⌘F は閉じている中も探し、一致した行を開いて見せる", async () => {
    await openTree(JSON_TEXT);
    act(() => {
      useSearchStore.getState().setOpen(true);
      useSearchStore.getState().setQuery("bob");
    });
    expect(useSearchStore.getState().matchCount).toBe(1);
    expect(row("name").querySelector("mark[data-current]")?.textContent).toBe("Bob");
    expect(screen.getByTestId("tree-path").textContent).toBe(".items[0].name");
  });

  it("行を指定して開かれたら、テキスト表示に戻してその行を指す", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await openTree(JSON_TEXT);
    act(() =>
      useSearchStore
        .getState()
        .jumpTo({ filePath: "/tmp/x.json", place: { kind: "line", line: 2 } }, "total", { useRegex: false, caseSensitive: false }),
    );
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.getByTestId("text-viewer-body").querySelector("[data-current]")?.closest(".line")?.textContent).toBe('"total": 1');
    // もう一度ツリーに切り替えたら、そのまま表示する
    fireEvent.click(screen.getByText("ツリー"));
    expect(screen.getByRole("tree")).toBeTruthy();
  });

  it("行番号で開かれたときも、テキスト表示に戻してその行を指す", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await openTree(JSON_TEXT);
    act(() => useSearchStore.getState().goToLine("/tmp/x.json", 2));
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.getByTestId("text-viewer-body").querySelector("[data-target-line]")?.textContent).toBe('"total": 1');
  });

  it("再読み込みしても、開閉と選択を保つ", async () => {
    const { unmount } = await openTree(JSON_TEXT);
    fireEvent.click(within(row("0")).getByRole("button"));
    fireEvent.click(row("id"));
    unmount();
    text = JSON_TEXT.replace("7", "8");
    render(<TextViewer tabId="t1" filePath="/tmp/x.json" />);
    await screen.findByRole("tree");
    expect(labels()).toContain("id8");
    expect(screen.getByTestId("tree-path").textContent).toBe(".items[0].id");
  });

  it("YAML も表示できる", async () => {
    await openTree("a:\n  b: hi\n", "/tmp/x.yml");
    expect(labels()).toEqual(["1 項目", "a1 項目", 'b"hi"']);
  });

  it("読み取れない内容なら理由を出し、テキスト表示に戻せる", async () => {
    await openTree('{\n"a": }');
    expect(screen.getByRole("alert").textContent).toContain("2 行目");
    fireEvent.click(screen.getByText("ツリー"));
    expect(screen.getByTestId("text-viewer-body").textContent).toContain('"a": }');
  });

  it("対象外の形式と、途中までしか読んでいないファイルにはボタンを出さない", async () => {
    text = "a = 1";
    const { unmount } = render(<TextViewer filePath="/tmp/x.toml" />);
    await screen.findByText(/1 行/);
    expect(screen.queryByText("ツリー")).toBeNull();
    unmount();
    text = "CUT";
    render(<TextViewer filePath="/tmp/x.json" />);
    await screen.findByText(/先頭 5 MB/);
    expect(screen.queryByText("ツリー")).toBeNull();
  });
});
