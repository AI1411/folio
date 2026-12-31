import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

import { ChartView } from "../components/chart/ChartView";
import { useChartRows, MAX_CHART_ROWS } from "../hooks/useChartRows";
import { buildChart, columnKinds, dateTicks, niceTicks, parseDate, suggestChart, type ChartTable } from "../lib/chart";
import { layoutChart, nearestPoint } from "../lib/drawChart";
import { fileStem } from "../lib/fileStem";
import { xlsxChartTable, xlsxView } from "../lib/xlsxView";
import { useChartStore } from "../stores/chartStore";
import type { CsvData, XlsxCell, XlsxSheetData } from "../types";

const mockInvoke = vi.mocked(invoke);
const table = (columns: string[], ...rows: (string | null)[][]): ChartTable => ({ columns, rows });
const measure = (text: string) => text.length * 7;

describe("グラフの軸を選ぶ", () => {
  it.each([
    ["月ごとの売上", table(["月", "売上", "件数"], ["2026-01", "1,200", "3"], ["2026-02", "900", "2"]), { kind: "line", x: 0, ys: [1], by: null }],
    ["店ごと。ID は縦軸にしない", table(["id", "店", "金額"], ["1", "東京", "10"], ["2", "大阪", "20"]), { kind: "bar", x: 1, ys: [2], by: null }],
    ["数値の年", table(["店", "年", "売上"], ["a", "2025", "1"], ["b", "2026", "2"]), { kind: "line", x: 1, ys: [2], by: null }],
    ["月と店ごとの売上は、店で分ける", table(["月", "店", "売上"], ["2026-01", "a", "1"], ["2026-01", "b", "2"], ["2026-02", "a", "3"]), { kind: "line", x: 0, ys: [2], by: 1 }],
    ["店で分けても重なるなら、分けない", table(["月", "店", "売上"], ["2026-01", "a", "1"], ["2026-01", "a", "2"]), { kind: "line", x: 0, ys: [2], by: null }],
    ["数値が 1 列だけ", table(["n"], ["1"], ["2"]), { kind: "line", x: null, ys: [0], by: null }],
    ["数値が無い", table(["名前"], ["a"]), { kind: "bar", x: 0, ys: [], by: null }],
  ])("%s", (_, t, expected) => expect(suggestChart(t as ChartTable)).toEqual(expected));

  it("先頭がゼロの番号は、数値の列にしない", () => {
    expect(columnKinds(table(["コード", "率", "空"], ["0600001", "0.5", ""], ["600002", "12%", null]))).toEqual(["text", "number", "empty"]);
  });

  it("日付を読む。無い日は読まない", () => {
    expect(parseDate("2026/11/3")).toBe(Date.UTC(2026, 10, 3));
    expect(parseDate("2026年11月3日")).toBe(Date.UTC(2026, 10, 3));
    expect(parseDate("2026年11月")).toBe(Date.UTC(2026, 10, 1));
    expect(parseDate("2026-11-03T09:30:05Z")).toBe(Date.UTC(2026, 10, 3, 9, 30, 5));
    expect(parseDate("2026-02-30")).toBeNull();
    expect(parseDate("20261103")).toBeNull();
  });
});

describe("グラフの元を作る", () => {
  it("空を 0 にせず、日付の順に並べる", () => {
    const chart = buildChart(
      table(["日", "a"], ["2026-01-03", "3"], ["2026-01-01", "1"], ["2026-01-02", null], ["", "9"], ["2026-01-04", "x"]),
      { kind: "line", x: 0, ys: [1], by: null }
    );
    expect(chart.series[0].values).toEqual([1, null, 3, null]);
    expect(chart).toMatchObject({ xKind: "date", blank: 1, odd: 1, dropped: 1, repeated: false });
  });

  it("棒は行の順のまま並べ、同じ区分があることを知らせる", () => {
    const chart = buildChart(table(["店", "a"], ["b", "1"], ["a", "2"], ["b", "3"]), { kind: "bar", x: 0, ys: [1], by: null });
    expect(chart.points.map((p) => p.label)).toEqual(["b", "a", "b"]);
    expect(chart.repeated).toBe(true);
  });

  it("1 列の値で線を分ける。行の無い組み合わせは値なしにする", () => {
    const t = table(["月", "店", "売上"], ["2026-02", "a", "3"], ["2026-01", "a", "1"], ["2026-01", "b", "2"], ["2026-01", "b", "9"]);
    const line = buildChart(t, { kind: "line", x: 0, ys: [2], by: 1 });
    expect(line.points.map((p) => p.label)).toEqual(["2026-01", "2026-02"]);
    expect(line.series).toEqual([
      { name: "a", values: [1, 3], texts: ["1", "3"] },
      { name: "b", values: [2, null], texts: ["2", ""] },
    ]);
    expect(line).toMatchObject({ blank: 1, repeated: true, hiddenSeries: 0 });
    expect(buildChart(t, { kind: "bar", x: 0, ys: [2], by: 1 }).points.map((p) => p.label)).toEqual(["2026-02", "2026-01"]);
    const many = table(["x", "k", "v"], ...Array.from({ length: 10 }, (_, i) => ["1", `k${i}`, "1"]));
    expect(buildChart(many, { kind: "bar", x: 0, ys: [2], by: 1 })).toMatchObject({ hiddenSeries: 2, series: { length: 8 } });
  });

  it("目盛りは切りのよい値にする", () => {
    expect(niceTicks(0, 97, 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(0, 0.3, 3)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(niceTicks(-5, 12, 4)).toEqual([-5, 0, 5, 10, 15]);
    expect(dateTicks(Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 1), 6).map((t) => t.label)).toEqual(["2026-01", "2026-03", "2026-05", "2026-07", "2026-09", "2026-11"]);
    expect(dateTicks(Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 3), 6).map((t) => t.label)[1]).toBe("01-01 12:00");
    expect(dateTicks(Date.UTC(1990, 0, 1), Date.UTC(2026, 0, 1), 8).map((t) => t.label)).toEqual(["1990", "1995", "2000", "2005", "2010", "2015", "2020", "2025"]);
  });

  it("棒は 0 から描き、細くなり過ぎる分は切って知らせる", () => {
    const rows = Array.from({ length: 500 }, (_, i) => [`店${i}`, String(100 + (i % 3))]);
    const chart = buildChart(table(["店", "a"], ...rows), { kind: "bar", x: 0, ys: [1], by: null });
    const layout = layoutChart(chart, 800, 300, measure);
    expect(layout.yTicks[0].label).toBe("0");
    expect(layout.cut).toBe(true);
    expect(layout.xs.length).toBeLessThan(100);
    // 名前は重ならないように省く
    const xs = layout.xTicks.map((t) => t.x);
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(measure("店10") + 12);
    expect(layoutChart({ ...chart, kind: "line" }, 800, 300, measure)).toMatchObject({ cut: false });
  });

  it("離れた値だけの折れ線では、0 を含めない", () => {
    const chart = buildChart(table(["a"], ["1000"], ["1010"]), { kind: "line", x: null, ys: [0], by: null });
    expect(layoutChart(chart, 400, 300, measure).yTicks[0].label).toBe((1000).toLocaleString());
  });

  it("一番近い点を選ぶ", () => {
    expect([-5, 14, 16, 99].map((x) => nearestPoint([10, 20, 30], x))).toEqual([0, 0, 1, 2]);
    expect(nearestPoint([], 1)).toBeNull();
  });
});

describe("Excel の表", () => {
  it("見出しの行を除き、書式の付いた値も元の数値で描く", () => {
    const cell = (value: string, raw = value, cell_type = "string") => ({ value, raw, cell_type, format_code: null }) as XlsxCell;
    const sheet = {
      name: "s", total_rows: 3, total_cols: 2, freeze_pane: { rows: 0, cols: 0 },
      rows: [[cell("店"), cell("金額")], [cell("東京"), cell("1.2万円", "12345", "number")], [cell("大阪"), cell("", "", "empty")]],
    } as unknown as XlsxSheetData;
    const t = xlsxChartTable(sheet, xlsxView(sheet, [], null));
    expect(t.columns).toEqual(["店", "金額"]);
    expect(t.rows).toEqual([["東京", "1.2万円"], ["大阪", ""]]);
    const chart = buildChart(t, suggestChart(t));
    expect(chart.series[0]).toMatchObject({ name: "金額", values: [12345, null], texts: ["1.2万円", ""] });
  });
});

describe("ChartView", () => {
  // jsdom は描けないので、呼ばれた命令だけを受け取る
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (name === "measureText" ? (t: string) => ({ width: measure(t) }) : () => {}),
    set: (target, name: string, value) => { target[name] = value; return true; },
  });
  beforeEach(() => {
    mockInvoke.mockReset().mockResolvedValue(null);
    useChartStore.setState({ open: {}, settings: {} });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");
  });
  const sales = table(["月", "売上", "件数"], ["2026-01", "1,200", "3"], ["2026-02", null, "2"], ["2026-03", "900", "5"]);

  it("重ねた所の値を、書かれているままに出す。空は空と出す", async () => {
    render(<ChartView chartKey="t" table={sales} fileName="売上" />);
    expect(screen.getByText("値の無い所が 1 件あります（× の所。0 ではありません）")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("件数"));
    const canvas = screen.getByRole("img", { name: /縦軸は売上、件数/ });
    fireEvent.mouseMove(canvas, { clientX: 70 });
    expect(await screen.findByRole("tooltip")).toHaveTextContent("2026-011,200売上3件数");
    fireEvent.mouseMove(canvas, { clientX: 430 });
    expect(screen.getByRole("tooltip")).toHaveTextContent("2026-02値なし売上2件数");
    fireEvent.mouseLeave(canvas);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("選んだ軸を、同じ列の表なら覚えている。違う列の表では選び直す", () => {
    const { rerender } = render(<ChartView chartKey="t" table={sales} fileName="売上" />);
    fireEvent.click(screen.getByRole("button", { name: "棒" }));
    fireEvent.click(screen.getByLabelText("売上"));
    expect(screen.getByText("縦軸の列を選んでください")).toBeInTheDocument();
    rerender(<ChartView chartKey="t" table={{ ...sales, rows: sales.rows.slice(1) }} fileName="売上" />);
    expect(screen.getByRole("button", { name: "棒" })).toHaveAttribute("aria-pressed", "true");
    rerender(<ChartView chartKey="t" table={table(["店", "人"], ["a", "1"])} fileName="売上" />);
    expect(screen.getByRole("img", { name: /横軸は店、縦軸は人/ })).toBeInTheDocument();
  });

  it("画像をコピーし、ファイルに保存する", async () => {
    render(<ChartView chartKey="t" table={sales} fileName="売上" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "画像をコピー" })); });
    expect(mockInvoke).toHaveBeenCalledWith("copy_png", { data: "AAAA" });
    vi.mocked(save).mockResolvedValue("/r/x.png");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "PNG で保存" })); });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "売上.png" }));
    expect(mockInvoke).toHaveBeenCalledWith("save_png", { path: "/r/x.png", data: "AAAA" });
  });

  it("配色が切り替わった後の色で描き直す", async () => {
    render(<ChartView chartKey="t" table={sales} fileName="売上" />);
    const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
    const before = getContext.mock.calls.length;
    document.documentElement.setAttribute("data-theme", "dark");
    await waitFor(() => expect(getContext.mock.calls.length).toBeGreaterThan(before));
    document.documentElement.removeAttribute("data-theme");
  });

  it("数値の列が無ければ、理由を出す", () => {
    render(<ChartView chartKey="t" table={table(["a"], ["x"])} fileName="a" />);
    expect(screen.getByText("数値の列がないため、グラフにできません")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "画像をコピー" })).toBeDisabled();
  });
});

describe("useChartRows", () => {
  const Probe = ({ data, ordered }: { data: CsvData; ordered: string[][] | null }) => {
    const { table, partial } = useChartRows({ path: "/a.csv", delimiter: null }, data, ordered, true);
    return <output>{`${table?.rows.length ?? "-"}/${partial ?? ""}`}</output>;
  };
  const csv = (rows: number, total: number, meta = { total_rows: total }): CsvData =>
    ({ headers: ["a"], rows: Array.from({ length: rows }, () => ["1"]), meta }) as unknown as CsvData;

  it("読み込んでいない行はファイルから読み、上限を超えたら知らせる", async () => {
    mockInvoke.mockReset().mockImplementation(async (_, args) => ({ rows: Array.from({ length: (args as { limit: number }).limit }, () => ["1"]) }));
    const first = csv(100, 80_000);
    const { rerender } = render(<Probe data={first} ordered={null} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain(`${MAX_CHART_ROWS}/先頭の`));
    expect(mockInvoke).toHaveBeenCalledWith("read_csv_chunk", { path: "/a.csv", delimiter: null, offset: 0, limit: MAX_CHART_ROWS });
    rerender(<Probe data={first} ordered={[["5"]]} />);
    expect(screen.getByRole("status").textContent).toBe("1/");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

it("fileStem は拡張子だけを除く", () => {
  expect(["/a/b.c.csv", "/a/.env", "x"].map(fileStem)).toEqual(["b.c", ".env", "x"]);
});
