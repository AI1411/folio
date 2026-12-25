import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useSqlStore } from "../sqlStore";
import { useTabStore, type Tab } from "../tabStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mockInvoke = vi.mocked(invoke);

const tab = (path: string, format: Tab["format"]): Tab => ({
  id: path, title: path, filePath: path, format, isDirty: false, reloadCount: 0,
});
const info = { columns: [{ name: "x", sql: "x", kind: "integer" }], rows: 1 };
const tables = [
  { name: "a", sql: "a", path: "/a.csv", sheet: null },
  { name: "b_S1", sql: "b_S1", path: "/b.xlsx", sheet: "S1" },
];

beforeEach(() => {
  mockInvoke.mockReset();
  useSqlStore.setState(useSqlStore.getInitialState(), true);
  useTabStore.setState({
    tabs: [tab("/a.csv", "csv"), tab("/m.md", "markdown"), tab("/b.xlsx", "xlsx"), tab("/t.tsv", "tsv")],
    activeTabId: "/b.xlsx",
  });
});

describe("sqlStore", () => {
  it("表にできるタブだけを渡し、表示中の表を最初の SQL に入れる", async () => {
    mockInvoke.mockImplementation(async (command) => (command === "sql_tables" ? { tables, errors: [] } : info));
    await useSqlStore.getState().refresh();
    expect(mockInvoke.mock.calls[0]).toEqual([
      "sql_tables",
      { files: [
        { path: "/a.csv", delimiter: null },
        { path: "/b.xlsx", delimiter: null },
        { path: "/t.tsv", delimiter: "\t" },
      ] },
    ]);
    const state = useSqlStore.getState();
    expect(state.query).toContain("FROM b_S1");
    expect(state.details).toEqual({ b_S1: { status: "ready", info } });
  });

  it("書きかけの SQL は、表の一覧が変わっても残す", async () => {
    mockInvoke.mockImplementation(async (command) => (command === "sql_tables" ? { tables, errors: [] } : info));
    useSqlStore.getState().setQuery("SELECT 1");
    await useSqlStore.getState().refresh();
    expect(useSqlStore.getState().query).toBe("SELECT 1");
  });

  it("失敗したら前の結果を残してエラーを出す", async () => {
    const result = { columns: ["x"], rows: [["1"]], truncated: false, elapsed_ms: 1 };
    mockInvoke.mockResolvedValueOnce(result);
    await useSqlStore.getState().run("SELECT 1");
    mockInvoke.mockRejectedValueOnce("SQL エラー");
    await useSqlStore.getState().run("SELEC");
    const state = useSqlStore.getState();
    expect(state.error).toBe("SQL エラー");
    expect(state.busy).toBeNull();
    expect(state.result).toMatchObject({ ...result, query: "SELECT 1" });
  });

  it("書き出すのは、入力欄ではなく表示中の結果の SQL", async () => {
    mockInvoke.mockResolvedValue({ columns: [], rows: [], truncated: false, elapsed_ms: 1 });
    await useSqlStore.getState().run("SELECT 1");
    useSqlStore.getState().setQuery("SELECT 2");
    await useSqlStore.getState().exportResult("/out.csv");
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "export_sql",
      expect.objectContaining({ query: "SELECT 1", outputPath: "/out.csv" })
    );
  });

  it("閉じると、実行中の SQL を止めて表を解放する", async () => {
    let finish: (e: string) => void = () => {};
    mockInvoke.mockImplementation((command) =>
      command === "run_sql" ? new Promise((_, reject) => { finish = reject; }) : Promise.resolve(undefined)
    );
    const running = useSqlStore.getState().run("SELECT 1");
    useSqlStore.getState().close();
    expect(mockInvoke).toHaveBeenCalledWith("cancel_sql");
    expect(mockInvoke).toHaveBeenLastCalledWith("sql_tables", { files: [] });
    finish("中止しました");
    await running;
    expect(useSqlStore.getState().busy).toBeNull();
  });
});
