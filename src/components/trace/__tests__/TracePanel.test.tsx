import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { TracePanel, jumpTarget } from "../TracePanel";
import { traceFrom } from "../NumberMenu";
import { useSearchStore } from "../../../stores/searchStore";
import { useSqlStore } from "../../../stores/sqlStore";
import { useTabStore } from "../../../stores/tabStore";
import { useToastStore } from "../../../stores/toastStore";
import { useNumberTraceStore } from "../../../stores/numberTraceStore";
import type { TraceCandidate } from "../../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// jsdom では表の大きさが 0 になり、仮想スクロールの行が描画されない
vi.mock("../../csv/VirtualTable", () => ({
  VirtualTable: ({ headers, rows, onSort, onCellClick }: {
    headers: string[];
    rows: string[][];
    onSort: (i: number) => void;
    onCellClick: (row: number, col: number, shift: boolean) => void;
  }) => (
    <div>
      {headers.map((h, i) => <button key={h} onClick={() => onSort(i)}>{`sort ${h}`}</button>)}
      {rows.map((r, i) => <div key={i} data-row-index={i} onClick={() => onCellClick(i, 0, false)}>{r.join(",")}</div>)}
    </div>
  ),
}));
const mockInvoke = vi.mocked(invoke);

const candidate = (over: Partial<TraceCandidate>): TraceCandidate => ({
  table: "売上", path: "/売上.csv", sheet: null, sum_column: "金額",
  conditions: [{ column: "店舗", value: "東京", mentioned: true }],
  value: 8410, rows: 2, rounding: "exact", sql: "SELECT SUM(金額)", rows_sql: "SELECT rowid, * FROM 売上",
  has_row_number: true, ...over,
});
const picked = { text: "8,410 円", before: "東京は", after: "" };
const candidates = [candidate({}), candidate({ sum_column: null, conditions: [], rows_sql: "SELECT rowid, * FROM 他" })];

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (command) => {
    if (command === "trace_number") return { likely: true, candidates, errors: [] };
    if (command === "run_sql") {
      return { columns: ["rowid", "店舗", "金額"], rows: [["2", "東京", "5270"], ["4", "東京", "3140"]], truncated: false, elapsed_ms: 1 };
    }
    if (command === "sql_tables") return { tables: [], errors: [] };
  });
  for (const store of [useNumberTraceStore, useSqlStore, useSearchStore, useToastStore]) {
    (store as typeof useNumberTraceStore).setState((store as typeof useNumberTraceStore).getInitialState(), true);
  }
  useTabStore.setState({
    tabs: [
      { id: "m", title: "報告.md", filePath: "/報告.md", format: "markdown", isDirty: false, reloadCount: 0 },
      { id: "t", title: "売上.csv", filePath: "/売上.csv", format: "csv", isDirty: false, reloadCount: 0 },
    ],
    activeTabId: "m",
  });
});

describe("TracePanel", () => {
  it("候補と元の行を出し、ダブルクリックでファイルの行へ移動する", async () => {
    render(<TracePanel />);
    await act(async () => traceFrom(picked));
    expect(screen.getByText("有力")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("候補 2 件");
    // 行番号の列は見せない
    expect(screen.queryByText("sort rowid")).toBeNull();

    // 並べ替えた後でも、元の行番号へ移動する
    fireEvent.click(screen.getByText("sort 金額"));
    const row = screen.getByText("東京,3140");
    fireEvent.click(row);
    fireEvent.doubleClick(row);
    expect(useTabStore.getState().activeTabId).toBe("t");
    expect(useSearchStore.getState().query).toBe("東京");
    expect(useSearchStore.getState().jump).toEqual({
      filePath: "/売上.csv",
      place: { kind: "cell", row: 3, col: 0, column: "店舗", sheet: null },
    });
  });

  it("はっきりした候補が無ければ、そう知らせる", async () => {
    mockInvoke.mockImplementation(async (command) =>
      command === "trace_number" ? { likely: false, candidates, errors: [] } : { columns: [], rows: [], truncated: false, elapsed_ms: 0 }
    );
    render(<TracePanel />);
    await act(async () => traceFrom(picked));
    expect(screen.queryByText("有力")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("偶然の一致かもしれません");
  });

  it("候補を SQL パネルで開く", async () => {
    render(<TracePanel />);
    await act(async () => traceFrom(picked));
    await act(async () => { fireEvent.click(screen.getByText("SQL で開く")); });
    expect(useNumberTraceStore.getState().picked).toBeNull();
    expect(useSqlStore.getState()).toMatchObject({ isOpen: true, query: "SELECT SUM(金額)" });
  });

  it("別の数字を選んだ後に届いた古い結果は、捨てる", async () => {
    const finish: ((v: unknown) => void)[] = [];
    mockInvoke.mockImplementation((command) =>
      command === "trace_number" ? new Promise((r) => finish.push(r)) : Promise.resolve({ columns: [], rows: [], truncated: false, elapsed_ms: 0 })
    );
    render(<TracePanel />);
    await act(async () => traceFrom(picked));
    await act(async () => traceFrom({ ...picked, text: "99" }));
    expect(mockInvoke.mock.calls.map(([c]) => c)).toContain("cancel_sql");
    await act(async () => finish[1]({ likely: false, candidates: [], errors: [] }));
    await act(async () => finish[0]({ likely: true, candidates, errors: [] }));
    expect(screen.getByRole("status").textContent).toBe("一致する合計や件数はありません");
  });

  it("表を開いていなければ、探さずに知らせる", async () => {
    useTabStore.setState((s) => ({ tabs: s.tabs.slice(0, 1) }));
    await act(async () => traceFrom(picked));
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0].message).toContain("CSV か Excel");
  });
});

describe("jumpTarget", () => {
  it("書かれた形と違いうる数値より、文字の値を手がかりにする", () => {
    const columns = ["年", "店舗", "メモ"];
    const byYear = candidate({ conditions: [{ column: "年", value: "2026", mentioned: true }] });
    expect(jumpTarget(byYear, columns, ["2026", "東京", null])).toEqual({ col: 1, query: "東京" });
    expect(jumpTarget(byYear, columns, ["2026", "", null])).toEqual({ col: 0, query: "2026" });
    expect(jumpTarget(byYear, columns, [null, "", null])).toBeNull();
  });
});
