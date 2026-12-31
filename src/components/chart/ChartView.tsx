import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useIsDark } from "../../hooks/useIsDark";
import {
  MAX_SERIES, buildChart, columnKinds, naturalKind, suggestChart,
  type ChartKind, type ChartSettings, type ChartTable,
} from "../../lib/chart";
import { drawChart, nearestPoint, seriesColors, type ChartLayout } from "../../lib/drawChart";
import { keepChartSettings, toggleChart, useChartStore } from "../../stores/chartStore";
import { showError, showInfo } from "../../stores/toastStore";

const buttonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };
const muted = { color: "var(--text-secondary)" };
const KINDS: [ChartKind, string][] = [["line", "折れ線"], ["bar", "棒"]];
const count = (n: number) => n.toLocaleString();
const nameOf = (columns: string[], i: number) => columns[i].trim() || `${i + 1} 列目`;

/**
 * 表の行をグラフにする。集計はせず、1 行を 1 つの点か棒にする。
 * partial には、表の一部だけを渡しているときに、その説明を入れる
 */
export function ChartView({ chartKey, table, partial, fileName }: {
  chartKey: string;
  table: ChartTable;
  partial?: string | null;
  /** 画像を保存するときの、拡張子の無い名前 */
  fileName: string;
}) {
  const { columns } = table;
  const columnsKey = JSON.stringify(columns);
  const kept = useChartStore((s) => s.settings[chartKey]);
  const suggested = useMemo(() => suggestChart(table), [table]);
  const settings = kept?.columns === columnsKey ? kept.value : suggested;
  const kinds = useMemo(() => columnKinds(table), [table]);
  const chart = useMemo(() => buildChart(table, settings), [table, settings]);
  const change = (next: Partial<ChartSettings>) => keepChartSettings(chartKey, columnsKey, { ...settings, ...next });

  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [layout, setLayout] = useState<ChartLayout | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const dark = useIsDark();

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const read = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // 配色の変数は data-theme で切り替わる。属性は isDark より後に変わるので、変わってから描き直す
  const [themeChanges, setThemeChanges] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setThemeChanges((n) => n + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  /** scale 倍の細かさで描く */
  const paint = (canvas: HTMLCanvasElement, scale: number): ChartLayout | null => {
    const box = boxRef.current;
    const ctx = canvas.getContext("2d");
    if (!box || !ctx) return null;
    canvas.width = Math.round(size.width * scale);
    canvas.height = Math.round(size.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const style = getComputedStyle(box);
    const color = (name: string) => style.getPropertyValue(name).trim();
    return drawChart(ctx, chart, size.width, size.height, {
      dark,
      background: color("--viewer-bg"),
      text: color("--text-primary"),
      muted: color("--text-secondary"),
      grid: color("--border-color"),
      font: style.fontFamily,
    });
  };

  const drawable = chart.series.length > 0 && chart.points.length > 0;
  const roomy = size.width > 80 && size.height > 80;
  useEffect(() => {
    if (!drawable || !roomy || !canvasRef.current) return;
    // 位置は、文字の幅を測る描画の中で決まる
    setLayout(paint(canvasRef.current, window.devicePixelRatio || 1));
    setHovered(null);
    // paint は、ここに並べたものだけで決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, size, dark, themeChanges, drawable, roomy]);

  /** 画面と同じ形の PNG。資料に貼っても粗くならないように、2 倍以上の細かさにする */
  const png = (): string => {
    const canvas = document.createElement("canvas");
    paint(canvas, Math.max(2, window.devicePixelRatio || 1));
    return canvas.toDataURL("image/png").split(",")[1];
  };
  const copy = async () => {
    try {
      await invoke("copy_png", { data: png() });
      showInfo("グラフの画像をコピーしました");
    } catch (e) {
      showError(`画像をコピーできませんでした: ${String(e)}`);
    }
  };
  const saveFile = async () => {
    try {
      const path = await save({ filters: [{ name: "PNG", extensions: ["png"] }], defaultPath: `${fileName}.png` });
      if (!path) return;
      await invoke("save_png", { path, data: png() });
      showInfo("グラフの画像を保存しました");
    } catch (e) {
      showError(`画像を保存できませんでした: ${String(e)}`);
    }
  };

  const numbers = columns.map((_, i) => i).filter((i) => kinds[i] === "number" || settings.ys.includes(i));
  const { x, ys, kind, by } = settings;
  const groups = columns.map((_, i) => i).filter((i) => i !== x && (kinds[i] === "text" || i === by));
  const toggleY = (i: number) => change({ ys: ys.includes(i) ? ys.filter((y) => y !== i) : by === null ? [...ys, i] : [i] });
  const notes = [
    partial,
    layout?.cut && drawable ? `棒が細くなり過ぎるため、先頭の ${count(layout.xs.length)} 件だけを描いています（全 ${count(chart.points.length)} 件）` : null,
    chart.blank > 0 ? `値の無い所が ${count(chart.blank)} 件あります（× の所。0 ではありません）` : null,
    chart.odd > 0 ? `数値でない値 ${count(chart.odd)} 件は描いていません` : null,
    chart.dropped > 0 ? `「${x === null ? "" : nameOf(columns, x)}」が無いか読めない ${count(chart.dropped)} 行は描いていません` : null,
    chart.repeated && x !== null
      ? by === null
        ? `「${nameOf(columns, x)}」が同じ行があります。合計せずに 1 行ずつ描いています`
        : `「${nameOf(columns, x)}」と「${nameOf(columns, by)}」が同じ行があります。合計せずに、最初の行だけを描いています`
      : null,
    chart.hiddenSeries > 0 ? `先頭の ${MAX_SERIES} 種類だけを描いています（ほかに ${count(chart.hiddenSeries)} 種類）` : null,
  ].filter((note): note is string => Boolean(note));

  const point = hovered !== null && layout && hovered < layout.xs.length ? hovered : null;
  const colors = seriesColors(dark);
  const pointX = point === null ? 0 : layout!.xs[point];

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col" style={{ backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}>
      <div className="flex items-center gap-3 px-3 py-1.5 shrink-0 text-xs flex-wrap border-b" style={{ borderColor: "var(--border-color)" }}>
        <div role="group" aria-label="グラフの形" className="flex rounded border overflow-hidden" style={{ borderColor: "var(--border)" }}>
          {KINDS.map(([value, label]) => (
            <button
              key={value}
              aria-pressed={kind === value}
              onClick={() => change({ kind: value })}
              className="px-2 h-6"
              style={kind === value ? { backgroundColor: "var(--bg-hover)", color: "var(--accent)" } : muted}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5">
          <span style={muted}>横軸</span>
          <select
            value={x ?? ""}
            onChange={(e) => {
              const next = e.target.value === "" ? null : Number(e.target.value);
              change({ x: next, by: by === next ? null : by, ys: ys.filter((y) => y !== next), kind: naturalKind(next === null ? undefined : kinds[next]) });
            }}
            className="h-6 rounded border px-1 max-w-48"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)" }}
          >
            <option value="">行の順</option>
            {columns.map((_, i) => <option key={i} value={i}>{nameOf(columns, i)}</option>)}
          </select>
        </label>
        <div role="group" aria-label="縦軸" className="flex items-center gap-x-2.5 gap-y-1 flex-wrap min-w-0 max-h-14 overflow-y-auto">
          <span style={muted}>縦軸</span>
          {numbers.filter((i) => i !== x).map((i) => (
            <label key={i} className="flex items-center gap-1 max-w-48">
              <input
                type="checkbox"
                checked={ys.includes(i)}
                disabled={!ys.includes(i) && ys.length >= MAX_SERIES}
                onChange={() => toggleY(i)}
              />
              <span className="truncate">{nameOf(columns, i)}</span>
            </label>
          ))}
          {ys.length >= MAX_SERIES && <span style={muted}>{MAX_SERIES} 列まで選べます</span>}
        </div>
        {groups.length > 0 && (
          <label className="flex items-center gap-1.5">
            <span style={muted}>分ける列</span>
            <select
              value={by ?? ""}
              onChange={(e) => change(e.target.value === "" ? { by: null } : { by: Number(e.target.value), ys: ys.slice(0, 1) })}
              className="h-6 rounded border px-1 max-w-48"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)" }}
            >
              <option value="">なし</option>
              {groups.map((i) => <option key={i} value={i}>{nameOf(columns, i)}</option>)}
            </select>
          </label>
        )}
        <div className="flex gap-2 ml-auto">
          <button className={buttonClass} style={buttonStyle} disabled={!drawable} onClick={() => void copy()}>画像をコピー</button>
          <button className={buttonClass} style={buttonStyle} disabled={!drawable} onClick={() => void saveFile()}>PNG で保存</button>
          <button className={buttonClass} style={buttonStyle} onClick={() => toggleChart(chartKey)}>表に戻る</button>
        </div>
      </div>
      {notes.length > 0 && (
        <ul aria-label="グラフの注意" className="px-3 py-1 text-xs shrink-0 flex flex-wrap gap-x-4" style={{ color: "var(--warn)" }}>
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      <div ref={boxRef} className="relative flex-1 min-h-0 overflow-hidden">
        {!drawable ? (
          <div className="absolute inset-0 flex items-center justify-center text-sm px-6 text-center" style={muted}>
            {table.rows.length === 0
              ? "行がありません"
              : numbers.length === 0
                ? "数値の列がないため、グラフにできません"
                : chart.series.length === 0
                  ? "縦軸の列を選んでください"
                  : "横軸の値を読めないため、グラフにできません。横軸を変えてください"}
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={`${kind === "line" ? "折れ線" : "棒"}グラフ。横軸は${x === null ? "行の順" : nameOf(columns, x)}、縦軸は${ys.map((y) => nameOf(columns, y)).join("、")}${by === null ? "" : `、${nameOf(columns, by)}ごと`}。値は表で読めます`}
              className="block w-full h-full"
              onMouseMove={(e) => {
                if (!layout) return;
                const { left } = e.currentTarget.getBoundingClientRect();
                setHovered(nearestPoint(layout.xs, e.clientX - left));
              }}
              onMouseLeave={() => setHovered(null)}
            />
            {point !== null && (
              <>
                <div
                  aria-hidden
                  className="absolute pointer-events-none"
                  style={{
                    top: layout!.top,
                    height: layout!.bottom - layout!.top,
                    left: kind === "bar" ? pointX - layout!.band / 2 : pointX - 0.5,
                    width: kind === "bar" ? layout!.band : 1,
                    backgroundColor: kind === "bar" ? "color-mix(in srgb, var(--text-primary) 8%, transparent)" : "var(--text-secondary)",
                  }}
                />
                {kind === "line" && chart.series.map(({ values }, s) => {
                  const value = values[point];
                  return value === null ? null : (
                    <div
                      key={s}
                      aria-hidden
                      className="absolute w-2.5 h-2.5 rounded-full pointer-events-none"
                      style={{ left: pointX - 5, top: layout!.yOf(value) - 5, backgroundColor: colors[s], boxShadow: "0 0 0 2px var(--viewer-bg)" }}
                    />
                  );
                })}
                <div
                  role="tooltip"
                  className="absolute pointer-events-none rounded border px-2 py-1.5 text-xs max-w-72 shadow-lg"
                  style={{
                    top: layout!.top + 4,
                    ...(pointX > size.width / 2 ? { right: size.width - pointX + 12 } : { left: pointX + 12 }),
                    backgroundColor: "var(--menu-bg)", borderColor: "var(--border)",
                  }}
                >
                  <div className="truncate mb-0.5" style={muted}>
                    {x === null ? `${chart.points[point].label} 行目` : chart.points[point].label || "（空）"}
                  </div>
                  {chart.series.map(({ name, texts }, s) => (
                    <div key={s} className="flex items-center gap-2">
                      <span aria-hidden className="w-2.5 h-[3px] shrink-0" style={{ backgroundColor: colors[s] }} />
                      <span className="font-semibold tabular-nums">{texts[point].trim() || "値なし"}</span>
                      <span className="truncate" style={muted}>{name}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
