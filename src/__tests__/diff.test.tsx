import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { DiffMenu } from "../components/diff/DiffMenu";
import { DiffViewer } from "../components/diff/DiffViewer";
import { changeStarts, diffWords, foldLines } from "../lib/diffView";
import { useDiffStore } from "../stores/diffStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import type { DiffLine, TableDiff } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../components/csv/VirtualTable", () => ({
  VirtualTable: ({ headers, rows, rowNumbers }: { headers: string[]; rows: string[][]; rowNumbers: number[] }) => (
    <div data-testid="table">{[headers, ...rows.map((r, i) => [rowNumbers[i], ...r])].map((r) => r.join("|")).join("\n")}</div>
  ),
}));
const mockInvoke = vi.mocked(invoke);

const same = (n: number): DiffLine => ({ left: n, right: n, after: `line ${n}`, same: true });
const changed = (n: number): DiffLine => ({ left: n, right: n, before: "a", after: "b", same: false });

describe("foldLines", () => {
  const lines = Array.from({ length: 30 }, (_, i) => (i === 10 || i === 11 || i === 20 ? changed(i + 1) : same(i + 1)));
  const shape = (opened: number[] = []) =>
    foldLines(lines, new Set(opened)).map((item) => (item.kind === "line" ? item.index : `${item.from}-${item.to}`));

  it("変わった行の前後 3 行を残して畳み、開ける", () => {
    expect(shape()).toEqual(["0-7", 7, 8, 9, 10, 11, 12, 13, 14, "15-17", 17, 18, 19, 20, 21, 22, 23, "24-30"]);
    expect(shape([15])).toContain(16);
    expect(shape([0, 15, 24])).toEqual(lines.map((_, i) => i));
    expect(changeStarts(lines)).toEqual([10, 20]);
  });

  it("短い隙間は畳まない", () => {
    expect(foldLines([changed(1), ...[2, 3, 4, 5, 6, 7, 8].map(same), changed(9)], new Set())).toHaveLength(9);
  });
});

describe("diffWords", () => {
  const mark = (parts: { text: string; changed: boolean }[]) => parts.map((p) => (p.changed ? `[${p.text}]` : p.text)).join("");

  it("変わった語だけに印を付ける", () => {
    const { before, after } = diffWords("const total = price * 2;", "const sum = price * 3 + tax;");
    expect(mark(before)).toBe("const [total] = price * [2];");
    expect(mark(after)).toBe("const [sum] = price * [3 + tax];");
  });

  it("日本語は 1 文字ずつ比べ、長い行でも元の文字を保つ", () => {
    const { before, after } = diffWords("売上は増えた", "売上は減った");
    expect(mark(before)).toBe("売上は[増え]た");
    expect(mark(after)).toBe("売上は[減っ]た");
    const long = "あ".repeat(2000);
    const result = diffWords(`x${long}`, `y${long.slice(1)}い`);
    expect(result.before.map((p) => p.text).join("")).toBe(`x${long}`);
  });
});

const tab: Tab = { id: "t", title: "a.csv", filePath: "/a.csv", format: "csv", isDirty: false, reloadCount: 0 };
const table: TableDiff = {
  columns: [{ name: "id", change: "same" }, { name: "x", change: "same" }, { name: "new", change: "added" }],
  key_choices: ["id", "x"],
  key: "id",
  key_repeats: false,
  added: 1,
  removed: 0,
  changed: 1,
  same: 8,
  rows: [
    { change: "changed", number: 2, cells: [{ value: "2" }, { value: "120", before: "100" }, { value: "p" }] },
    { change: "added", number: 5, cells: [{ value: "9" }, { value: "" }, { value: "q" }] },
  ],
};

describe("差分の表示", () => {
  beforeEach(() => {
    mockInvoke.mockReset().mockResolvedValue({ kind: "table", base: "前回のコミット (abc)", table });
    useDiffStore.setState({ bases: {} });
    useTabStore.setState({ tabs: [tab], activeTabId: "t" });
  });
  const args = () => mockInvoke.mock.calls.slice(-1)[0][1];

  it("変わったセルを前後で示し、行の対応に使う列を変えられる", async () => {
    render(<DiffViewer tab={tab} base={{ kind: "commit" }} />);
    expect((await screen.findByTestId("table")).textContent).toBe(
      "違い|id|x|new（追加）\n2|変更|2|100 → 120|p\n5|追加|9||q"
    );
    expect(screen.getByRole("status").textContent).toBe("変更 1 行・追加 1 行・同じ 8 行");
    expect(args()).toMatchObject({ path: "/a.csv", base: { kind: "commit" }, key: null, asText: false });
    fireEvent.change(screen.getByLabelText("行の対応"), { target: { value: "" } });
    await waitFor(() => expect(args()).toMatchObject({ key: "" }));
    fireEvent.click(screen.getByText("文字で比べる"));
    await waitFor(() => expect(args()).toMatchObject({ asText: true }));
  });

  it("どちらかのファイルが変わると比べ直す", async () => {
    const other = { ...tab, id: "o", title: "b.csv", filePath: "/b.csv" };
    useTabStore.setState({ tabs: [tab, other], activeTabId: "t" });
    render(<DiffViewer tab={tab} base={{ kind: "file", path: "/b.csv" }} />);
    await screen.findByTestId("table");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    await act(async () => useTabStore.getState().bumpReload("o"));
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it("違いが無いことと、比べられない理由を出す", async () => {
    mockInvoke.mockResolvedValueOnce({ kind: "text", base: "b", lines: [same(1)] });
    const { unmount } = render(<DiffViewer tab={tab} base={{ kind: "commit" }} />);
    expect(await screen.findByText("違いはありません。")).toBeTruthy();
    unmount();
    mockInvoke.mockRejectedValueOnce("このファイルは、まだコミットされていません");
    render(<DiffViewer tab={tab} base={{ kind: "commit" }} />);
    expect((await screen.findByRole("alert")).textContent).toContain("まだコミットされていません");
  });

  it("メニューで、開いているほかのファイルを相手に選べる", () => {
    const image: Tab = { ...tab, id: "i", title: "c.png", filePath: "/c.png", format: "image" };
    const other: Tab = { ...tab, id: "o", title: "b.csv", filePath: "/b.csv" };
    useTabStore.setState({ tabs: [tab, image, other], activeTabId: "t" });
    render(<DiffMenu x={0} y={0} onClose={() => {}} />);
    expect(screen.queryByText(/c\.png/)).toBeNull();
    fireEvent.click(screen.getByText("「b.csv」と比べる"));
    expect(useDiffStore.getState().bases).toEqual({ t: { kind: "file", path: "/b.csv" } });
  });
});
