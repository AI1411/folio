import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));

import { SqlPanel } from "../components/sql/SqlPanel";
import { tableProblems, usedTables } from "../lib/sqlTables";
import { MAX_HISTORY, parseHistory, parseSaved, useSqlLibraryStore } from "../stores/sqlLibraryStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useSqlStore } from "../stores/sqlStore";
import { useTabStore } from "../stores/tabStore";
import { useToastStore } from "../stores/toastStore";
import type { SqlTable } from "../types";

const mockInvoke = vi.mocked(invoke);
const sales: SqlTable = { name: "売上", sql: "売上", path: "/r/売上.csv", sheet: null };
const ref = (name: string, path = `/r/${name}.csv`) => ({ name, path, sheet: null });

describe("SQL が使う表", () => {
  it("ほかの名前の一部や、開いていない別の名前とは取り違えない", () => {
    const tables = [ref("売上"), ref("売上_2"), ref("Log 2026"), ref("x")];
    expect(usedTables('SELECT * FROM 売上_2 JOIN "log 2026" USING (xx)', tables).map((t) => t.name)).toEqual(["売上_2", "Log 2026"]);
  });

  it("開いていない表と、名前が変わった表を分ける。書き直して使わなくなった表は数えない", () => {
    const refs = [ref("売上"), ref("店舗"), ref("古い")];
    const tables = [{ ...sales, name: "売上_2", sql: "売上_2" }];
    expect(tableProblems("SELECT * FROM 売上 JOIN 店舗", refs, tables)).toEqual({
      missing: [ref("店舗")],
      renamed: [{ from: "売上", to: "売上_2" }],
    });
    // 別の場所の同じ名前の表なら、そのまま実行できる
    expect(tableProblems("SELECT * FROM 売上", [ref("売上", "/old/売上.csv")], [sales])).toEqual({ missing: [], renamed: [] });
  });
});

const disk: Record<string, string | null> = {};
let runError: string | null;
const reset = () => {
  useSqlStore.setState(useSqlStore.getInitialState(), true);
  useSqlLibraryStore.setState({ history: [], saved: [] });
};
const onDisk = (key: string) => JSON.parse(disk[key] ?? "[]") as { sql: string; name?: string; state?: string }[];
const input = () => screen.getByLabelText<HTMLTextAreaElement>("SQL を入力");
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const execute = async (sql: string) => {
  type(sql);
  await act(async () => { fireEvent.click(screen.getByText("実行")); });
};
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const historyRows = () => within(screen.getByRole("list", { name: "SQL の履歴" })).getAllByRole("listitem").map((li) => li.textContent);

beforeEach(async () => {
  runError = null;
  mockInvoke.mockReset().mockImplementation(async (command, args) => {
    const { key, value } = (args ?? {}) as { key: string; value: string };
    if (command === "load_app_data") return disk[key] ?? null;
    if (command === "save_app_data") disk[key] = value;
    if (command === "sql_tables") return { tables: [sales], errors: [] };
    if (command === "sql_columns") return { columns: [], rows: 0 };
    if (command === "run_sql") {
      if (runError) throw runError;
      return { columns: ["n"], rows: [["1"]], truncated: false, elapsed_ms: 1 };
    }
    return null;
  });
  useSettingsStore.setState({ keepSqlHistory: true });
  useToastStore.setState({ toasts: [] });
  useTabStore.setState({ tabs: [], activeTabId: null });
  await useSqlLibraryStore.getState().loadFromDisk();
  reset();
  for (const key of Object.keys(disk)) delete disk[key];
});

describe("SQL の履歴", () => {
  it("新しい順に残し、続けた同じ SQL は 1 つにまとめ、エラーも残す", async () => {
    render(<SqlPanel />);
    await screen.findByText("売上");
    await execute("SELECT 1");
    await execute("  SELECT 1\n");
    runError = "no such column: x";
    await execute("SELECT x FROM 売上");
    tab("履歴");
    expect(historyRows()).toHaveLength(2);
    expect(historyRows()[0]).toMatch(/^SELECT x FROM 売上.*・エラー/);
    await waitFor(() => expect(onDisk("sql_history")).toMatchObject([
      { sql: "SELECT x FROM 売上", state: "failed", tables: [{ name: "売上", path: "/r/売上.csv", sheet: null }] },
      { sql: "SELECT 1", tables: [] },
    ]));
    // 直して動いたら、エラーの印は付けない
    runError = null;
    await execute("SELECT x FROM 売上");
    expect(historyRows()[0]).not.toContain("エラー");
  });

  it("中止したものは、エラーにしない", async () => {
    render(<SqlPanel />);
    runError = "中止しました";
    await execute("SELECT 1");
    expect(useSqlLibraryStore.getState().history[0].state).toBeUndefined();
  });

  it("選ぶと実行せずに入力欄へ入り、書きかけの SQL へ戻せる", async () => {
    render(<SqlPanel />);
    await screen.findByText("売上");
    await execute("SELECT 1");
    await execute("SELECT 2");
    type("SELECT 書きかけ");
    tab("履歴");
    const runs = () => mockInvoke.mock.calls.filter(([c]) => c === "run_sql").length;
    fireEvent.click(screen.getByRole("button", { name: /SELECT 1/ }));
    expect(input().value).toBe("SELECT 1");
    expect(runs()).toBe(2);
    expect(historyRows()[0]).toMatch(/^SELECT 書きかけ.*・未実行/);
    // 履歴にあるものを見比べても、書きかけは残る
    fireEvent.click(screen.getByRole("button", { name: /SELECT 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "書きかけに戻す" }));
    expect(input().value).toBe("SELECT 書きかけ");
    expect(screen.queryByRole("button", { name: "書きかけに戻す" })).toBeNull();
  });

  it("文字で探し、まとめて消し、元に戻せる", async () => {
    render(<SqlPanel />);
    await execute("SELECT 店 FROM a");
    await execute("SELECT 金額 FROM a");
    tab("履歴");
    fireEvent.change(screen.getByLabelText("SQL を探す"), { target: { value: "select 店" } });
    expect(historyRows()).toHaveLength(1);
    act(() => useSqlLibraryStore.getState().save("毎月", "SELECT 金額 FROM a", []));
    fireEvent.click(screen.getByRole("button", { name: "すべて消す" }));
    await waitFor(() => expect(onDisk("sql_history")).toEqual([]));
    expect(onDisk("sql_saved")).toMatchObject([{ name: "毎月", sql: "SELECT 金額 FROM a" }]);
    await act(async () => { await useToastStore.getState().toasts[0].action!.onClick(); });
    expect(useSqlLibraryStore.getState().history).toHaveLength(2);
  });

  it("件数の上限を超えたら、古いものから消す", () => {
    const { record } = useSqlLibraryStore.getState();
    for (let i = 0; i <= MAX_HISTORY; i++) record(`SELECT ${i}`, []);
    const { history } = useSqlLibraryStore.getState();
    expect([history.length, history[0].sql, history[history.length - 1].sql]).toEqual([MAX_HISTORY, `SELECT ${MAX_HISTORY}`, "SELECT 1"]);
  });

  it("残さない設定にすると、ファイルの履歴を消し、その後も書かない", async () => {
    const { record } = useSqlLibraryStore.getState();
    record("SELECT 'a@example.com'", []);
    await waitFor(() => expect(onDisk("sql_history")).toHaveLength(1));
    useSettingsStore.getState().setKeepSqlHistory(false);
    await waitFor(() => expect(onDisk("sql_history")).toEqual([]));
    record("SELECT 2", []);
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(onDisk("sql_history")).toEqual([]);
    expect(useSqlLibraryStore.getState().history).toHaveLength(2);
  });
});

describe("名前を付けた SQL", () => {
  it("保存、上書き、名前の変更、削除ができる", async () => {
    render(<SqlPanel />);
    await screen.findByText("売上");
    type("SELECT * FROM 売上");
    tab("保存済み");
    const nameInput = screen.getByLabelText("保存する名前");
    fireEvent.change(nameInput, { target: { value: " 月次  集計 " } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onDisk("sql_saved")).toMatchObject([{ name: "月次 集計", sql: "SELECT * FROM 売上", tables: [{ name: "売上" }] }]));
    type("SELECT 2");
    fireEvent.change(nameInput, { target: { value: "月次 集計" } });
    fireEvent.click(screen.getByRole("button", { name: "上書き" }));
    expect(useSqlLibraryStore.getState().saved).toMatchObject([{ sql: "SELECT 2" }]);
    fireEvent.click(screen.getByRole("button", { name: "「月次 集計」の名前を変える" }));
    fireEvent.change(screen.getByLabelText("新しい名前"), { target: { value: "月次" } });
    fireEvent.keyDown(screen.getByLabelText("新しい名前"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "「月次」を削除" }));
    await waitFor(() => expect(onDisk("sql_saved")).toEqual([]));
    act(() => void useToastStore.getState().toasts[0].action!.onClick());
    expect(useSqlLibraryStore.getState().saved).toMatchObject([{ name: "月次" }]);
  });

  it("足りない表を知らせ、そのファイルを開ける", async () => {
    const onOpenPath = vi.fn();
    render(<SqlPanel onOpenPath={onOpenPath} />);
    await screen.findByText("売上");
    act(() => useSqlLibraryStore.getState().save("結合", "SELECT * FROM 売上 JOIN 店舗", [ref("売上"), ref("店舗")]));
    tab("保存済み");
    fireEvent.click(screen.getByRole("button", { name: /^結合/ }));
    expect(screen.getByText("開いていない表があります: 店舗（店舗.csv）")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ファイルを開く" }));
    expect(onOpenPath).toHaveBeenCalledExactlyOnceWith("/r/店舗.csv");
    type("SELECT * FROM 売上");
    expect(screen.queryByText(/開いていない表/)).toBeNull();
  });
});

describe("保存ファイル", () => {
  it("壊れた項目だけを捨てる", () => {
    const good = { id: "1", sql: "SELECT 1", at: 1, tables: [] };
    expect(parseHistory([good, { id: 2 }, null, { ...good, state: "?" }, { ...good, tables: [{ name: "a" }, ref("b")] }])).toEqual([
      good, good, { ...good, tables: [ref("b")] },
    ]);
    expect(parseSaved([good, { ...good, name: "a" }])).toEqual([{ ...good, name: "a" }]);
    expect(parseHistory({})).toEqual([]);
  });

  it("読めなかったファイルは、上書きしない", async () => {
    vi.resetModules();
    mockInvoke.mockImplementation(async (command) => (command === "load_app_data" ? "{壊れた" : null));
    const { useSqlLibraryStore: store } = await import("../stores/sqlLibraryStore");
    await store.getState().loadFromDisk();
    store.getState().save("a", "SELECT 1", []);
    store.getState().record("SELECT 1", []);
    await new Promise((r) => setTimeout(r, 5));
    expect(mockInvoke.mock.calls.filter(([c]) => c === "save_app_data")).toEqual([]);
  });
});
