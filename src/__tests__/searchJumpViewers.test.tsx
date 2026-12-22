import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const headers = ["city"];
const meta = { total_rows: 3, columns: 1, encoding: "UTF-8", delimiter: ",", headers };
const sheet = (name: string, values: string[]) => ({
  name,
  rows: values.map((value) => [{ value, raw: value, cell_type: "string", format_code: null }]),
  total_rows: values.length, total_cols: 1, loaded_cols: 1, freeze_pane: { rows: 0, cols: 0 },
});

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: { sheetName?: string }) => {
    switch (cmd) {
      case "read_csv":
        return { headers, rows: [["東京"], ["大阪"], ["東京"]], meta };
      case "search_csv":
        return "conditions" in args && args.conditions
          ? [{ row: 0, col: 0 }]
          : [{ row: 0, col: 0 }, { row: 1, col: 0 }];
      case "read_xlsx":
        return { sheets: [{ name: "S1", index: 0 }, { name: "S2", index: 1 }], active_sheet_index: 0 };
      case "read_xlsx_sheet":
        return args.sheetName === "S2" ? sheet("S2", ["東京", "x", "東京"]) : sheet("S1", ["東京"]);
    }
  }),
}));

import { CsvViewer } from "../components/csv/CsvViewer";
import { XlsxViewer } from "../components/xlsx/XlsxViewer";
import { useCsvStore, useSearchStore, useToastStore } from "../stores";
import { useXlsxStore } from "../stores/xlsxStore";

const plain = { useRegex: false, caseSensitive: false };
const jump = (filePath: string, row: number, sheetName: string | null = null) =>
  act(async () =>
    useSearchStore
      .getState()
      .jumpTo({ filePath, place: { kind: "cell", row, col: 0, column: "", sheet: sheetName } }, "東京", plain)
  );
const current = () => {
  const { cellMatches, currentMatchIndex } = useSearchStore.getState();
  return cellMatches[currentMatchIndex];
};

describe("フォルダ内検索の結果から開いた表", () => {
  beforeEach(() => {
    act(() => {
      useSearchStore.getState().close();
      useToastStore.setState({ toasts: [] });
      useCsvStore.setState({ tabs: {} });
      useXlsxStore.setState({ tabs: {} });
    });
  });

  it("CSV は、並べ替え中でも元の行番号で該当のセルを指す", async () => {
    render(<CsvViewer tabId="t" filePath="/a.csv" />);
    await waitFor(() => expect(useCsvStore.getState().tabs.t?.data).toBeTruthy());
    act(() => {
      useCsvStore.getState().setSort("t", { columnIndex: 0, direction: "asc" });
      useCsvStore.getState().setSortedRows("t", [["東京"], ["東京"], ["大阪"]], [2, 0, 1]);
    });
    await jump("/a.csv", 0);
    await waitFor(() => expect(current()).toEqual({ row: 1, col: 0 }));
  });

  it("CSV で絞り込みに隠れた行を選ぶと、その理由を伝える", async () => {
    render(<CsvViewer tabId="t" filePath="/a.csv" />);
    await waitFor(() => expect(useCsvStore.getState().tabs.t?.data).toBeTruthy());
    const filter = { column: "city", column_index: 0, filter_type: "exact" as const, value: "x" };
    act(() => useCsvStore.getState().setFilters("t", [filter], [["東京"]], [0]));
    await jump("/a.csv", 2);
    await waitFor(() =>
      expect(useToastStore.getState().toasts.map((t) => t.message).join()).toContain("絞り込みで隠れている")
    );
  });

  it("Excel は該当のシートへ切り替え、その後は別のシートへ自由に移れる", async () => {
    render(<XlsxViewer tabId="t" filePath="/a.xlsx" />);
    await screen.findByText("S2");
    const active = () => useXlsxStore.getState().tabs.t.activeSheetName;
    await jump("/a.xlsx", 2, "S2");
    await waitFor(() => expect(active()).toBe("S2"));
    await waitFor(() => expect(current()).toEqual({ row: 2, col: 0 }));
    act(() => screen.getByText("S1").click());
    await waitFor(() => expect(active()).toBe("S1"));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(active()).toBe("S1");
  });
});
