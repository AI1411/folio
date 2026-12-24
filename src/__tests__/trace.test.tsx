import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HitPlace } from "../types";

const headers = ["id", "city"];
const rows = [["ORD-1", "東京"], ["ORD-1041", "70420"], ["ORD-1042", "京都"]];
const line = (n: number): HitPlace => ({ kind: "line", line: n });
const cell = (row: number): HitPlace => ({ kind: "cell", row, col: 0, column: "id", sheet: null });
const places: Record<string, HitPlace[]> = { "/o.csv": [cell(2)], "/a.log": [line(0), line(2)] };
const finds: string[] = [];

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn(async (cmd: string, args: { path: string; value: string }) => {
    if (cmd === "read_csv") {
      return { headers, rows, meta: { total_rows: 3, columns: 2, encoding: "UTF-8", delimiter: ",", headers } };
    }
    if (cmd === "read_text") {
      return { text: "id=ORD-1042\nid=ORD-1041\nid=ORD-1042", encoding: "UTF-8", truncated: false, size: 1 };
    }
    if (cmd === "find_value") {
      finds.push(`${args.path} ${args.value}`);
      if (args.path === "/bad.xlsx") throw "読めません";
      const hits = args.value === "ORD-1042" ? (places[args.path] ?? []) : [];
      return { hits: hits.map((place) => ({ place, before: "", matched: "", after: "" })), truncated: false };
    }
    return null;
  }),
}));
// jsdom の Range は位置を測れない
Range.prototype.getBoundingClientRect = () => new DOMRect();
// 表の行は、画面の大きさが無い jsdom では描かれない
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: 0 })),
    getTotalSize: () => 0,
    scrollToIndex: vi.fn(),
    measure: vi.fn(),
  }),
}));

import { ViewerArea } from "../components/ViewerArea";
import { useCsvStore } from "../stores/csvStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore } from "../stores/tabStore";
import { useTraceStore } from "../stores/traceStore";
import type { FileFormat } from "../types";

const tab = (id: string, format: FileFormat) => ({
  id, title: id.slice(1), filePath: id, format, isDirty: false, reloadCount: 0,
});
const current = () => useTraceStore.getState().current;

beforeEach(() => {
  finds.length = 0;
  useTraceStore.getState().close();
  useSettingsStore.setState({ traceOnClick: true });
  useTabStore.setState({
    tabs: [tab("/o.csv", "csv"), tab("/a.log", "text"), tab("/p.png", "image")],
    activeTabId: "/o.csv",
  });
});

async function clickOrder() {
  render(<ViewerArea />);
  fireEvent.click(await screen.findByTitle("ORD-1042"));
  await screen.findByText("1 / 3");
}

describe("同じ値を追う", () => {
  it("セルの ID を押すと、開いているファイルから探して件数を出す", async () => {
    await clickOrder();
    const bar = within(screen.getByRole("region", { name: "同じ値" }));
    expect(bar.getByRole("button", { name: /o\.csv\s*1/ })).toHaveAttribute("aria-pressed", "true");
    expect(bar.getByRole("button", { name: /a\.log\s*2/ })).toBeInTheDocument();
    expect(document.querySelectorAll("[data-folio-trace]")).toHaveLength(1);
    expect(document.querySelector("[data-folio-trace-current]")).toHaveTextContent("ORD-1042");
    expect(finds.sort()).toEqual(["/a.log ORD-1042", "/o.csv ORD-1042"]);
  });

  it("次へ進むと別のタブの箇所へ移り、最後の次は最初に戻る", async () => {
    await clickOrder();
    const next = screen.getByRole("button", { name: /次の箇所/ });
    fireEvent.click(next);
    expect(useTabStore.getState().activeTabId).toBe("/a.log");
    expect(current()).toEqual({ tabId: "/a.log", index: 0 });
    fireEvent.click(next);
    fireEvent.click(next);
    expect(useTabStore.getState().activeTabId).toBe("/o.csv");
    await waitFor(() =>
      expect(useCsvStore.getState().tabs["/o.csv"].selectedAnchor).toEqual({ row: 2, col: 0 })
    );
  });

  it("移った後に同じ値の別の箇所を押しても、画面を動かさない", async () => {
    await clickOrder();
    fireEvent.click(screen.getByRole("button", { name: /次の箇所/ }));
    await waitFor(() => expect(useTraceStore.getState().jumping).toBe(false));
    act(() => useTabStore.getState().setActiveTab("/o.csv"));
    fireEvent.click(document.querySelector('[data-trace-pos="2:0"]')!);
    expect(current()).toEqual({ tabId: "/o.csv", index: 0 });
    expect(useTraceStore.getState().jumping).toBe(false);
  });

  it("ID ではないセルでは始まらず、追っている値も変わらない", async () => {
    await clickOrder();
    fireEvent.click(screen.getByTitle("東京"));
    expect(useTraceStore.getState().value).toBe("ORD-1042");
  });

  it("数字だけの値は、ほかに見つからなければ何も出さない", async () => {
    render(<ViewerArea />);
    fireEvent.click(await screen.findByTitle("70420"));
    await waitFor(() => expect(Object.keys(useTraceStore.getState().files)).toHaveLength(2));
    expect(screen.queryByRole("region", { name: "同じ値" })).toBeNull();
  });

  it("Esc で終える。設定で切ると、押しても始まらない", async () => {
    await clickOrder();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "同じ値" })).toBeNull();
    useSettingsStore.setState({ traceOnClick: false });
    fireEvent.click(screen.getByTitle("ORD-1042"));
    expect(useTraceStore.getState().value).toBeNull();
  });

  it("追っている間に開いたタブも探し、読めないファイルは理由を添えて知らせる", async () => {
    await clickOrder();
    act(() => useTabStore.getState().addTab(tab("/bad.xlsx", "xlsx")));
    expect(await screen.findByText("探せなかったファイル 1 件")).toHaveAttribute("title", "bad.xlsx: 読めません");
    expect(finds).toHaveLength(3);
  });

  it("ファイルが読み直されたら、そのファイルだけ探し直し、指している箇所を保つ", async () => {
    await clickOrder();
    act(() => useTraceStore.getState().goTo({ tabId: "/a.log", index: 1 }));
    places["/a.log"] = [line(0), line(2), line(3)];
    act(() => useTabStore.getState().bumpReload("/a.log"));
    expect(await screen.findByText("3 / 4")).toBeInTheDocument();
    expect(finds.filter((f) => f.startsWith("/o.csv"))).toHaveLength(1);
    places["/a.log"] = [line(0), line(2)];
  });
});
