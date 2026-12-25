import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { SqliteViewer } from "../SqliteViewer";
import { useSearchStore } from "../../../stores/searchStore";
import { useSqliteStore } from "../../../stores/sqliteStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../csv/VirtualTable", () => ({
  VirtualTable: ({ headers, rows, rowNumbers, onSort }: {
    headers: string[];
    rows: string[][];
    rowNumbers: number[];
    onSort: (i: number) => void;
  }) => (
    <div>
      {headers.map((h, i) => <button key={h} onClick={() => onSort(i)}>{`sort ${h}`}</button>)}
      <div data-testid="rows">{`${rowNumbers[0]}: ${rows[0]?.join(",")}`}</div>
    </div>
  ),
}));
const mockInvoke = vi.mocked(invoke);

type RowsArgs = { table: string; offset: number; sort: unknown; filter: { query: string } | null };
const lastRead = () => mockInvoke.mock.calls.filter(([c]) => c === "read_sqlite_rows").slice(-1)[0][1] as RowsArgs;

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (command, args) => {
    const { table, offset, filter } = args as RowsArgs;
    if (command === "sqlite_tables") {
      return [
        { name: "users", kind: "table", definition: "CREATE TABLE users (id, name)" },
        { name: "names", kind: "view", definition: null },
      ];
    }
    if (command === "count_sqlite_rows") return filter ? 1 : 2500;
    if (command === "read_sqlite_rows") {
      const rows = Array.from({ length: filter ? 1 : Math.min(1000, 2500 - offset) }, (_, i) => [table, String(offset + i), null]);
      return { columns: ["t", "id", "x"], rows };
    }
  });
  useSearchStore.setState(useSearchStore.getInitialState(), true);
  useSqliteStore.setState({ tables: {} });
});

const view = (reloadCount = 0) => <SqliteViewer tabId="t" filePath="/a.db" isActive reloadCount={reloadCount} />;
const status = () => screen.getByRole("status").textContent;

describe("SqliteViewer", () => {
  it("最初の表をページごとに出し、並べ替えは表全体に効かせる", async () => {
    render(view());
    expect((await screen.findByTestId("rows")).textContent).toBe("1: users,0,NULL");
    await waitFor(() => expect(status()).toBe("1〜1,000 行目 / 全 2,500 行"));
    fireEvent.click(screen.getByText("次の 1,000 行"));
    await waitFor(() => expect(screen.getByTestId("rows").textContent).toBe("1001: users,1000,NULL"));
    fireEvent.click(screen.getByText("次の 1,000 行"));
    await waitFor(() => expect(status()).toBe("2,001〜2,500 行目 / 全 2,500 行"));
    expect(screen.getByText<HTMLButtonElement>("次の 1,000 行").disabled).toBe(true);
    fireEvent.click(screen.getByText("sort id"));
    await waitFor(() => expect(lastRead()).toMatchObject({ offset: 0, sort: { column: "id", descending: false } }));
    fireEvent.click(await screen.findByText("sort id"));
    await waitFor(() => expect(lastRead()).toMatchObject({ sort: { column: "id", descending: true } }));
  });

  it("検索欄の文字で行を絞り込み、閉じると戻す", async () => {
    render(view());
    await screen.findByTestId("rows");
    fireEvent.click(screen.getByText("次の 1,000 行"));
    act(() => {
      useSearchStore.getState().setOpen(true);
      useSearchStore.getState().setQuery("abc");
    });
    await waitFor(() => expect(status()).toBe("1〜1 行目 / 一致する行 1 行"));
    expect(lastRead()).toMatchObject({ offset: 0, filter: { query: "abc", useRegex: false } });
    act(() => useSearchStore.getState().close());
    await waitFor(() => expect(lastRead().filter).toBeNull());
  });

  it("表を選び、定義を見る。再読み込みしても選んだ表のまま", async () => {
    const { rerender } = render(view());
    fireEvent.click(await screen.findByText("定義"));
    expect(screen.getByText("CREATE TABLE users (id, name)")).toBeTruthy();
    fireEvent.click(screen.getByText("names"));
    await waitFor(() => expect(screen.getByTestId("rows").textContent).toBe("1: names,0,NULL"));
    expect(screen.queryByText("定義")).toBeNull();
    const reads = mockInvoke.mock.calls.length;
    rerender(view(1));
    await waitFor(() => expect(mockInvoke.mock.calls.length).toBe(reads + 3));
    expect(lastRead().table).toBe("names");
  });

  it("開けないときは理由を出す", async () => {
    mockInvoke.mockRejectedValue("SQLite のファイルが壊れています");
    render(view());
    expect((await screen.findByRole("alert")).textContent).toBe("SQLite のファイルが壊れています");
  });
});
