import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { AgentSettings } from "../components/AgentSettings";
import { SqlResultTable } from "../components/sql/SqlResultTable";
import { answerAgent, type AgentRequest } from "../lib/agentBridge";
import { showSqliteTable } from "../lib/cellPassage";
import { useCsvStore } from "../stores/csvStore";
import { useDiffStore } from "../stores/diffStore";
import { useReviewStore } from "../stores/reviewStore";
import { parseSettings, useSettingsStore } from "../stores/settingsStore";
import { useSqlStore } from "../stores/sqlStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import type { CsvData } from "../types";

const mockInvoke = vi.mocked(invoke);
const tab = (over: Partial<Tab>): Tab =>
  ({ id: "t", title: "", filePath: "/r/a.ts", format: "text", isDirty: false, reloadCount: 0, ...over });
const ask = (request: AgentRequest) => answerAgent(request, async () => false);
const view = (folders = ["/r"]) => ask({ method: "get_view", params: { folders } });
const show = (...tabs: Tab[]) => useTabStore.setState({ tabs, activeTabId: tabs[0]?.id ?? null });
const csvData = (rows: string[][], total = rows.length) =>
  ({ rows, headers: ["店", "password"], meta: { total_rows: total } }) as unknown as CsvData;

function select(node: Node, from: number, to: number) {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

beforeEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
  mockInvoke.mockReset().mockResolvedValue(null);
  useSettingsStore.setState({ agentAccess: true, agentView: true, redactQuotes: false });
  useDiffStore.setState({ bases: {} });
  useReviewStore.setState({ shown: null });
  show();
});

describe("見ている場所", () => {
  it("許可するまで、場所も表も渡さない", async () => {
    useSettingsStore.setState({ agentView: false });
    show(tab({}));
    const requests: AgentRequest[] = [
      { method: "get_view", params: { folders: ["/r"] } },
      { method: "list_tables", params: { folders: ["/r"], table: null } },
      { method: "query_tables", params: { folders: ["/r"], sql: "SELECT 1", max_rows: null } },
    ];
    for (const request of requests) await expect(ask(request)).rejects.toThrow("not allowed");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(parseSettings({ agentAccess: true }).agentView).toBe(false);
  });

  it("何も開いていないときと、フォルダの外を見ているときは、そうと分かる答えにする", async () => {
    expect(await view()).toMatchObject({ file: null, reason: expect.stringContaining("No file is open") });
    show(tab({ filePath: "/secret/給与.csv", format: "csv" }));
    const outside = await view();
    expect(outside).toMatchObject({ file: null, selection: null, reason: expect.stringContaining("outside") });
    expect(JSON.stringify(outside)).not.toContain("給与");
    // フォルダが分からなければ、何も見せない
    expect(await view([])).toMatchObject({ file: null });
  });

  it("選んだ文章を、行番号と一緒に返す", async () => {
    show(tab({ isDirty: true }));
    document.body.innerHTML = `<div data-tab-view="t"><div class="text-viewer" data-trace-lines><pre><span class="line">a</span>\n<span class="line">API_KEY=${"q7Rt9" + "Lm2Xw4"}</span></pre></div></div>`;
    expect(await view()).toMatchObject({ file: "/r/a.ts", selection: null, note: "Nothing is selected.", unsaved_changes: true });
    const line = document.querySelectorAll(".line")[1].firstChild!;
    select(line, 0, line.textContent!.length);
    expect(await view()).toMatchObject({ selection: { path: "/r/a.ts", line: 2, end_line: 2, text: "API_KEY=" + "q7Rt9" + "Lm2Xw4" } });
    useSettingsStore.setState({ redactQuotes: true });
    expect(await view()).toMatchObject({ selection: { text: "API_KEY=[API_KEY_1]" } });
  });

  it("差分では左右のどちらかを区別し、フォルダの外の相手は渡さない", async () => {
    show(tab({}));
    useDiffStore.setState({ bases: { t: { kind: "file", path: "/other/b.ts" } as never } });
    const places = { path: "/r/a.ts", otherPath: "/other/b.ts", base: "b.ts", oldPath: null };
    document.body.innerHTML = `<div data-tab-view="t"><div class="diff-lines"><div data-side="left" data-line="3"><span data-line-text>秘密の行</span></div><div data-side="right" data-line="4"><span data-line-text>今の行</span></div></div></div>`;
    document.querySelector<HTMLElement>(".diff-lines")!.dataset.places = JSON.stringify(places);
    const [left, right] = [...document.querySelectorAll("[data-line-text]")].map((e) => e.firstChild!);
    select(right, 0, 3);
    expect(await view()).toMatchObject({ showing: "diff", selection: { path: "/r/a.ts", line: 4, text: "今の行" } });
    select(left, 0, 4);
    const hidden = await view();
    expect(hidden).toMatchObject({ selection: null, note: expect.stringContaining("outside") });
    expect(JSON.stringify(hidden)).not.toMatch(/秘密|other/);
  });

  it("表では選んだセルを返し、読み込んでいない行は件数だけにする", async () => {
    show(tab({ filePath: "/r/a.csv", format: "csv" }));
    document.body.innerHTML = `<div data-tab-view="t"></div>`;
    const csv = useCsvStore.getState();
    csv.initTab("t");
    csv.setData("t", csvData([["東京", "x1"], ["大阪", "x2"]], 900));
    csv.setSelection("t", { row: 1, col: 0 }, null);
    expect(await view()).toMatchObject({
      file: "/r/a.csv", filtered: false, sorted: false, selection: { rows: [2], columns: ["店"], text: "店: 大阪" },
    });
    csv.setSelection("t", { row: 0, col: 0 }, { row: 899, col: 1 });
    useSettingsStore.setState({ redactQuotes: true });
    expect(await view()).toMatchObject({
      selection: { rows: [1, 2], total_rows: 900, whole_rows: true, text: expect.stringContaining("東京 | [PASSWORD_1]") },
    });
    csv.setSelection("t", { row: 500, col: 0 }, null);
    expect(await view()).toMatchObject({ selection: null, note: expect.stringContaining("not loaded") });
  });

  it("SQLite では、選んだセルと表の名前を返す", async () => {
    show(tab({ filePath: "/r/a.db", format: "sqlite" }));
    const changed = vi.fn();
    render(<SqlResultTable result={{ columns: ["id"], rows: [["7"]], truncated: false, elapsed_ms: 0 }} onSelectionChange={changed} />);
    expect(changed).toHaveBeenLastCalledWith(null);
    const stop = showSqliteTable("t", {
      sheet: "users", names: ["id"], rowAt: () => ["7"], rowNumberAt: (i) => i + 1001,
      selection: { first: 0, last: 0, left: 0, right: 0 }, rowCount: 1, start: [0, 0],
    });
    const shown = (await view()) as { selection: object };
    expect(shown).toMatchObject({ selection: { table: "users", rows: [1001], text: "id: 7" } });
    expect(shown.selection).not.toHaveProperty("cells");
    stop();
    expect(await view()).toMatchObject({ selection: null });
  });
});

describe("開いている表", () => {
  const open = () => show(
    tab({ id: "1", filePath: "/r/売上.csv", format: "csv" }),
    tab({ id: "2", filePath: "/other/給与.csv", format: "csv" })
  );

  it("フォルダの中のファイルだけを渡し、SQL パネルには触らない", async () => {
    open();
    useSqlStore.setState({ query: "SELECT 下書き", result: null });
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === "agent_tables") {
        return {
          tables: [
            { name: "売上", sql: "売上", path: "/r/売上.csv", sheet: null, error: null, info: { rows: 2, columns: [{ name: "a b", sql: '"a b"', kind: "real" }] } },
            { name: "大", sql: "大", path: "/r/大.csv", sheet: null, error: null, info: null },
          ],
          errors: [],
        };
      }
      return { columns: ["店", "password"], rows: [["東京", "Zz9" + "kQ"], ["大阪", null]], truncated: true, cut_cells: 1 };
    });
    const listed = await ask({ method: "list_tables", params: { folders: ["/r"], table: null } });
    expect(listed).toMatchObject({
      tables: [{ name: "売上", rows: 2, columns: [{ sql: '"a b"', type: "real" }] }, { columns_omitted: expect.any(String) }],
      table_files_in_other_folders: 1,
    });
    expect(mockInvoke).toHaveBeenLastCalledWith("agent_tables", { files: [{ path: "/r/売上.csv", delimiter: null }], table: null });

    useSettingsStore.setState({ redactQuotes: true });
    const run = () => ask({ method: "query_tables", params: { folders: ["/r"], sql: "SELECT 1", max_rows: 5 } });
    expect(await run()).toMatchObject({
      rows: [["東京", "[PASSWORD_1]"], ["大阪", null]], row_count: 2, truncated: true, cut_cells: expect.stringContaining("1 long"),
    });
    expect(mockInvoke).toHaveBeenLastCalledWith("agent_query", expect.objectContaining({ query: "SELECT 1", maxRows: 5 }));
    expect(useSqlStore.getState()).toMatchObject({ query: "SELECT 下書き", result: null, busy: null });
    mockInvoke.mockRejectedValue("実行できるのは SELECT だけです");
    await expect(run()).rejects.toMatch("SELECT だけ");
  });
});

it("設定で、連携を許しているときだけ選べる", async () => {
  useSettingsStore.setState({ agentAccess: false, agentView: false });
  await act(async () => void render(<AgentSettings />));
  const box = screen.getByLabelText("見ている場所と、開いている表の中身も渡す");
  expect(box).toBeDisabled();
  act(() => useSettingsStore.setState({ agentAccess: true }));
  fireEvent.click(box);
  expect(useSettingsStore.getState().agentView).toBe(true);
});
