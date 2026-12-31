import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { ColumnSummary } from "../components/csv/ColumnSummary";
import { xlsxColumnNames } from "../lib/xlsxView";
import type { ColumnProfile, FilterCondition, Profiles, XlsxCell, XlsxSheetData } from "../types";

const mockInvoke = vi.mocked(invoke);
const column = (index: number, over: Partial<ColumnProfile>): ColumnProfile => ({
  index, kind: "text", blank: 0, distinct: 1, distinct_capped: false, min: null, max: null, mean: null,
  bins: [], top: [], odd: 0, odd_values: [], padded: 0, ...over,
});
const profiles = (elapsed_ms = 10): Profiles => ({
  rows: 1000,
  elapsed_ms,
  columns: [
    column(0, { distinct: 1000 }),
    column(1, { blank: 50, distinct: 3, top: [{ value: "東京", count: 600 }, { value: "大阪", count: 350 }], padded: 2 }),
    column(2, {
      kind: "number", distinct: 400, min: "-5", max: "1,200", mean: 12.3456789,
      bins: [{ from: 0, to: 10, count: 900 }, { from: 10, to: 20, count: 98 }],
      top: [{ value: "7", count: 30 }], odd: 2, odd_values: [{ value: "不明", count: 2 }],
    }),
  ],
});
const names = ["id", "店", "金額"];
const onFilter = vi.fn();
const panel = (over: Partial<Parameters<typeof ColumnSummary>[0]> = {}) => (
  <ColumnSummary
    path="/r/a.csv" delimiter="," sheet={null} version={0} names={names} filterNames={names}
    filters={[]} isActive onFilter={onFilter} {...over}
  />
);
const runs = () => mockInvoke.mock.calls.filter(([c]) => c === "profile_columns").length;
const section = (name: string) => within(screen.getByRole("region", { name }));

beforeEach(() => {
  onFilter.mockReset();
  mockInvoke.mockReset().mockImplementation(async (cmd) => (cmd === "profile_columns" ? profiles() : null));
});

describe("列の要約", () => {
  it("空欄、種類、最小と最大、数値でない値を出す", async () => {
    render(panel());
    await screen.findByText("ファイル全体 1,000 行");
    expect(section("店").getByText("空欄 50（5.0%）")).toBeInTheDocument();
    expect(section("店").getByText("3 種類")).toBeInTheDocument();
    expect(section("店").getByText(/前後に空白の付いた値が 2 件/)).toBeInTheDocument();
    expect(section("金額").getByText("平均 12.3457")).toBeInTheDocument();
    expect(section("金額").getByText("1,200")).toBeInTheDocument();
    expect(section("金額").getByText(/数値でない値が 2 件/)).toBeInTheDocument();
    // 種類の多い数値の列では、多い値を出さない
    expect(section("金額").queryByText("7")).toBeNull();
    expect(section("金額").getByRole("img").getAttribute("aria-label")).toContain("0〜10: 900 件");
  });

  it("値を押すと、同じ列の条件を置き換えて絞り込む。もう 1 度押すとやめる", async () => {
    const other: FilterCondition = { column: "id", column_index: 0, filter_type: "contains", value: "1" };
    const old: FilterCondition = { column: "店", column_index: 1, filter_type: "contains", value: "京" };
    const { rerender } = render(panel({ filters: [other, old] }));
    fireEvent.click(await screen.findByRole("button", { name: /東京/ }));
    const on: FilterCondition = { column: "店", column_index: 1, filter_type: "exact", value: "東京" };
    expect(onFilter).toHaveBeenLastCalledWith([other, on]);
    rerender(panel({ filters: [other, on] }));
    const button = screen.getByRole("button", { name: /東京/ });
    expect(button).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button);
    expect(onFilter).toHaveBeenLastCalledWith([other]);
    fireEvent.click(screen.getByRole("button", { name: /空欄 50/ }));
    expect(onFilter).toHaveBeenLastCalledWith([other, { ...on, filter_type: "empty", value: "" }]);
  });

  it("中止すると計算を止め、「計算する」でやり直せる", async () => {
    let finish: (p: Profiles) => void = () => {};
    mockInvoke.mockImplementation((cmd) =>
      cmd === "profile_columns" ? new Promise((resolve) => { finish = resolve as typeof finish; }) : Promise.resolve(null));
    render(panel());
    await waitFor(() => expect(runs()).toBe(1));
    const { job } = mockInvoke.mock.calls[0][1] as { job: number };
    fireEvent.click(screen.getByRole("button", { name: "中止" }));
    expect(mockInvoke).toHaveBeenCalledWith("cancel_profile", { job });
    await act(async () => finish(profiles()));
    expect(screen.queryByText("ファイル全体 1,000 行")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "計算する" }));
    await act(async () => finish(profiles()));
    expect(screen.getByText("ファイル全体 1,000 行")).toBeInTheDocument();
  });

  it("ファイルが変わったら、早く終わる計算だけを自動でやり直す", async () => {
    const { rerender, unmount } = render(panel());
    await screen.findByText("ファイル全体 1,000 行");
    rerender(panel({ version: 1 }));
    await waitFor(() => expect(runs()).toBe(2));
    unmount();

    mockInvoke.mockImplementation(async () => profiles(9000));
    const slow = render(panel());
    await screen.findByText("ファイル全体 1,000 行");
    slow.rerender(panel({ version: 1 }));
    await screen.findByText("計算した後に、ファイルが変わりました");
    expect(runs()).toBe(3);
  });

  it("見せていない間は計算しない。別のファイルの要約は残さない", async () => {
    const { rerender } = render(panel({ isActive: false }));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(runs()).toBe(0);
    rerender(panel());
    await screen.findByText("ファイル全体 1,000 行");
    rerender(panel({ isActive: false }));
    rerender(panel());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(runs()).toBe(1);
    rerender(panel({ path: "/r/b.csv" }));
    expect(screen.queryByText("ファイル全体 1,000 行")).toBeNull();
    await waitFor(() => expect(runs()).toBe(2));
  });

  it("計算できない理由を出す", async () => {
    mockInvoke.mockRejectedValue("ファイルがありません");
    render(panel());
    expect(await screen.findByRole("alert")).toHaveTextContent("ファイルがありません");
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("Excel の列には、見出しの行の名前を出す", () => {
    const cell = (value: string) => ({ value, cell_type: "string" }) as unknown as XlsxCell;
    const sheet = {
      name: "s", rows: [[cell("品"), cell("")], [cell("a"), cell("b")]], freeze_pane: { rows: 1, cols: 0 }, total_rows: 2, total_cols: 2,
    } as unknown as XlsxSheetData;
    expect(xlsxColumnNames(sheet)).toEqual(["品", "B"]);
  });
});
