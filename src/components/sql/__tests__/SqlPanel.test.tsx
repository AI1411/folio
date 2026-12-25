import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { SqlPanel } from "../SqlPanel";
import { copyText } from "../../../lib/clipboard";
import { useSqlStore } from "../../../stores/sqlStore";
import { useTabStore } from "../../../stores/tabStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
// jsdom では表の大きさが 0 になり、仮想スクロールの行が描画されない
vi.mock("../../csv/VirtualTable", () => ({
  VirtualTable: ({ headers, rows, onSort, onRowContextMenu }: {
    headers: string[];
    rows: string[][];
    onSort: (i: number) => void;
    onRowContextMenu: (row: number, e: React.MouseEvent) => void;
  }) => (
    <div>
      {headers.map((h, i) => <button key={h} onClick={() => onSort(i)}>{`sort ${h}`}</button>)}
      <div data-testid="rows" onContextMenu={(e) => onRowContextMenu(1, e)}>{rows.map((r) => r.join(",")).join(" / ")}</div>
    </div>
  ),
}));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
const mockInvoke = vi.mocked(invoke);

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (command) => {
    if (command === "sql_tables") return { tables: [{ name: "売上", sql: "売上", path: "/売上.csv", sheet: null }], errors: [] };
    if (command === "sql_columns") {
      return { columns: [{ name: "単価 (円)", sql: '"単価 (円)"', kind: "integer" }], rows: 3 };
    }
    if (command === "run_sql") return { columns: ["n"], rows: [["10"], [null], ["9"]], truncated: true, elapsed_ms: 5 };
  });
  useSqlStore.setState(useSqlStore.getInitialState(), true);
  useTabStore.setState({
    tabs: [{ id: "t", title: "売上.csv", filePath: "/売上.csv", format: "csv", isDirty: false, reloadCount: 0 }],
    activeTabId: "t",
  });
});

const input = () => screen.getByLabelText<HTMLTextAreaElement>("SQL を入力");
const runCalls = () => mockInvoke.mock.calls.filter(([c]) => c === "run_sql").map(([, a]) => (a as { query: string }).query);

describe("SqlPanel", () => {
  it("⌘Return で実行し、NULL と打ち切りを示す。見出しで並べ替える", async () => {
    render(<SqlPanel />);
    await screen.findByText("単価 (円)");
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    expect((await screen.findByTestId("rows")).textContent).toBe("10 / NULL / 9");
    expect(screen.getByRole("status").textContent).toContain("先頭の 3 行を表示");
    fireEvent.click(screen.getByText("sort n"));
    expect(screen.getByTestId("rows").textContent).toBe("9 / 10 / NULL");
  });

  it("結果の行を右クリックでコピーする。NULL は文字の NULL にしない", async () => {
    render(<SqlPanel />);
    await screen.findByText("単価 (円)");
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    fireEvent.contextMenu(await screen.findByTestId("rows"));
    await act(async () => { fireEvent.click(screen.getByText(/JSON でコピー/)); });
    expect(JSON.parse(vi.mocked(copyText).mock.calls[0][0])).toEqual([{ n: null }]);
  });

  it("選んでいる部分だけを実行する", async () => {
    render(<SqlPanel />);
    await screen.findByText("単価 (円)");
    fireEvent.change(input(), { target: { value: "SELECT 1; SELECT 2" } });
    input().setSelectionRange(10, 18);
    await act(async () => { fireEvent.click(screen.getByText("実行")); });
    expect(runCalls()).toEqual(["SELECT 2"]);
  });

  it("列の名前を押すと、引用符の付いた形でカーソルの位置に入る", async () => {
    render(<SqlPanel />);
    const column = await screen.findByText("単価 (円)");
    fireEvent.change(input(), { target: { value: "SELECT FROM 売上" } });
    input().setSelectionRange(6, 6);
    fireEvent.click(column);
    expect(input().value).toBe('SELECT "単価 (円)" FROM 売上');
  });

  it("日本語の変換中の Return では実行しない", async () => {
    render(<SqlPanel />);
    await screen.findByText("単価 (円)");
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true, isComposing: true });
    expect(runCalls()).toEqual([]);
  });

  it("タブを再読み込みすると、表の一覧を作り直す", async () => {
    render(<SqlPanel />);
    await screen.findByText("単価 (円)");
    const count = () => mockInvoke.mock.calls.filter(([c]) => c === "sql_tables").length;
    expect(count()).toBe(1);
    await act(async () => useTabStore.getState().bumpReload("t"));
    expect(count()).toBe(2);
  });
});
