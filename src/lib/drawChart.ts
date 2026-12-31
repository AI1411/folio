import { dateTicks, niceTicks, type Chart } from "./chart";

/** 線、棒、凡例の色。隣どうしを、色の見え方が違う人にも見分けられる順に並べてある */
const LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
export const seriesColors = (dark: boolean) => (dark ? DARK : LIGHT);

export interface ChartTheme {
  dark: boolean;
  background: string;
  text: string;
  muted: string;
  grid: string;
  font: string;
}

export interface ChartLayout {
  /** 描く場所 */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** 各点の横の位置 */
  xs: number[];
  /** 棒 1 組の幅。折れ線では 0 */
  band: number;
  yOf: (n: number) => number;
  yTicks: { y: number; label: string }[];
  xTicks: { x: number; label: string }[];
  legend: { x: number; y: number; name: string; index: number }[];
  /** 棒が細くなり過ぎるため、後ろを描かなかった */
  cut: boolean;
}

const LINE_HEIGHT = 18;
const FONT_SIZE = 12;
/** 棒 1 本の、すき間を含めた最小の幅 */
const MIN_BAR = 4;
const MAX_BAR = 24;
const MAX_LABEL = 120;

function clip(text: string, width: number, measure: (t: string) => number): string {
  const line = text.replace(/\s+/g, " ");
  if (measure(line) <= width) return line;
  const chars = [...line];
  let low = 0, high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(chars.slice(0, mid).join("") + "…") <= width) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("") + "…";
}

export function layoutChart(chart: Chart, width: number, height: number, measure: (text: string) => number): ChartLayout {
  const { series, points, kind, xKind } = chart;
  // 凡例。1 つだけのときも、何の値かが分かるように名前を出す
  const legend: ChartLayout["legend"] = [];
  let lx = 12, ly = 18;
  series.forEach(({ name }, index) => {
    const label = clip(name, 220, measure);
    const w = measure(label) + (series.length > 1 ? 34 : 16);
    if (lx > 12 && lx + w > width - 12) {
      lx = 12;
      ly += LINE_HEIGHT;
    }
    legend.push({ x: lx, y: ly, name: label, index });
    lx += w;
  });
  const top = ly + 16;
  const bottom = height - 28;

  let min = Infinity, max = -Infinity;
  for (const { values } of series) {
    for (const n of values) {
      if (n === null) continue;
      if (n < min) min = n;
      if (n > max) max = n;
    }
  }
  if (min > max) [min, max] = [0, 1];
  // 棒は長さで比べるので 0 から描く。折れ線も、0 が近ければ含める
  if (kind === "bar" || (min > 0 && min < max * 0.5)) min = Math.min(min, 0);
  if (kind === "bar" || (max < 0 && max > min * 0.5)) max = Math.max(max, 0);
  if (min === 0 && max === 0) max = 1;
  const ticks = niceTicks(min, max, Math.max(2, Math.floor((bottom - top) / 40)));
  const labels = ticks.map((n) => n.toLocaleString(undefined, { maximumFractionDigits: 20 }));
  const low = ticks[0], high = ticks[ticks.length - 1];
  const left = Math.min(Math.ceil(Math.max(...labels.map(measure))) + 20, width / 2);
  const right = width - 16;
  const yOf = (n: number) => bottom - ((n - low) / (high - low)) * (bottom - top);

  const plot = Math.max(right - left, 1);
  let shown = points.length;
  let xs: number[];
  let band = 0;
  let xTicks: ChartLayout["xTicks"];
  if (xKind === "text") {
    if (kind === "bar") shown = Math.min(shown, Math.max(1, Math.floor(plot / (MIN_BAR * series.length + 4))));
    const slot = plot / Math.max(shown, 1);
    band = kind === "bar" ? slot : 0;
    xs = Array.from({ length: shown }, (_, i) => left + slot * (i + 0.5));
    const widest = Math.min(MAX_LABEL, points.slice(0, Math.min(shown, 300)).reduce((w, p) => Math.max(w, measure(p.label)), 0)) + 12;
    // 重ならないように、名前を等間隔に省く
    const every = Math.max(1, Math.ceil(widest / slot));
    xTicks = xs.flatMap((x, i) => (i % every === 0 ? [{ x, label: clip(points[i].label, MAX_LABEL, measure) }] : []));
  } else {
    const first = points[0]?.at ?? 0, last = points[points.length - 1]?.at ?? 1;
    const span = last - first;
    const xOf = (at: number) => (span === 0 ? left + plot / 2 : left + 8 + ((at - first) / span) * (plot - 16));
    xs = points.map((p) => xOf(p.at));
    const most = Math.max(2, Math.floor(plot / 100));
    // 点が少なければ、その点の値を目盛りにする
    const own = points.filter((p, i) => i === 0 || p.at !== points[i - 1].at);
    const at =
      own.length <= most
        ? own
        : xKind === "date"
          ? dateTicks(first, last, most)
          : niceTicks(first, last, most).filter((n) => n >= first && n <= last).map((n) => ({ at: n, label: String(n) }));
    xTicks = at.map((t) => ({ x: xOf(t.at), label: clip(t.label, MAX_LABEL, measure) }));
  }
  return {
    left, right, top, bottom, xs, band, yOf, xTicks, legend,
    yTicks: ticks.map((n, i) => ({ y: yOf(n), label: labels[i] })),
    cut: shown < points.length,
  };
}

/** 端の角だけを丸めた棒 */
function bar(ctx: CanvasRenderingContext2D, x: number, width: number, base: number, end: number) {
  const r = Math.min(4, width / 2, Math.abs(end - base));
  const toBase = end < base ? r : -r;
  ctx.beginPath();
  ctx.moveTo(x, base);
  ctx.lineTo(x, end + toBase);
  ctx.quadraticCurveTo(x, end, x + r, end);
  ctx.lineTo(x + width - r, end);
  ctx.quadraticCurveTo(x + width, end, x + width, end + toBase);
  ctx.lineTo(x + width, base);
  ctx.fill();
}

/** 画面にも画像にも、同じものを描く */
export function drawChart(ctx: CanvasRenderingContext2D, chart: Chart, width: number, height: number, theme: ChartTheme): ChartLayout {
  ctx.font = `${FONT_SIZE}px ${theme.font}`;
  const layout = layoutChart(chart, width, height, (text) => ctx.measureText(text).width);
  const { left, right, bottom, xs, band, yOf } = layout;
  const colors = seriesColors(theme.dark);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "middle";

  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  ctx.textAlign = "right";
  for (const { y, label } of layout.yTicks) {
    // 下に続く値があるときは、0 の線を目立たせる
    ctx.strokeStyle = label === "0" && y < bottom - 1 ? theme.muted : theme.grid;
    ctx.beginPath();
    ctx.moveTo(left, Math.round(y) + 0.5);
    ctx.lineTo(right, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.fillText(label, left - 8, y);
  }
  ctx.textAlign = "center";
  for (const { x, label } of layout.xTicks) {
    const half = ctx.measureText(label).width / 2;
    ctx.fillText(label, Math.min(Math.max(x, half + 4), width - half - 4), bottom + 15);
  }

  const missing: number[] = [];
  chart.series.forEach(({ values }, s) => {
    ctx.fillStyle = ctx.strokeStyle = colors[s % colors.length];
    if (chart.kind === "bar") {
      const barWidth = Math.min(MAX_BAR, (band * 0.8) / chart.series.length);
      const gap = barWidth > 6 ? 2 : barWidth > 3 ? 1 : 0;
      const base = yOf(0);
      xs.forEach((x, i) => {
        const at = x + (s - chart.series.length / 2) * barWidth;
        if (values[i] === null) missing.push(at + barWidth / 2);
        else if (values[i] !== 0) bar(ctx, at + gap / 2, barWidth - gap, base, yOf(values[i]!));
      });
      return;
    }
    ctx.lineWidth = 2;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.beginPath();
    xs.forEach((x, i) => {
      if (values[i] === null) missing.push(x);
      else if (i === 0 || values[i - 1] === null) ctx.moveTo(x, yOf(values[i]!));
      else ctx.lineTo(x, yOf(values[i]!));
    });
    ctx.stroke();
    // 点は、少ないときと、両隣が欠けていて線にならないときに描く
    const dense = xs.length > 60;
    xs.forEach((x, i) => {
      if (values[i] === null) return;
      if (dense && ((values[i - 1] ?? null) !== null || (values[i + 1] ?? null) !== null)) return;
      dot(ctx, x, yOf(values[i]!), colors[s % colors.length], theme.background);
    });
  });

  // 値が無い所は 0 と見分けられるように、下端に × を付ける
  if (missing.length > 0) {
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let last = -Infinity;
    for (const x of missing.sort((a, b) => a - b)) {
      if (x - last < 7) continue;
      cross(ctx, (last = x), bottom - 6);
    }
    const end = layout.legend[layout.legend.length - 1];
    const text = "値なし";
    const w = ctx.measureText(text).width;
    // 凡例の行に収まらなければ省く。同じことは画面の下にも書く
    const used = end.x + ctx.measureText(end.name).width + 30;
    if (used + w + 24 < width) {
      cross(ctx, width - w - 26, end.y);
      ctx.fillStyle = theme.muted;
      ctx.textAlign = "left";
      ctx.fillText(text, width - w - 16, end.y);
    }
    ctx.stroke();
  }

  ctx.textAlign = "left";
  for (const { x, y, name, index } of layout.legend) {
    const many = layout.legend.length > 1;
    if (many) {
      ctx.fillStyle = colors[index % colors.length];
      ctx.fillRect(x, chart.kind === "bar" ? y - 5 : y - 1.5, 12, chart.kind === "bar" ? 10 : 3);
    }
    ctx.fillStyle = theme.text;
    ctx.fillText(name, many ? x + 18 : x, y);
  }
  return layout;
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.moveTo(x - 3, y - 3);
  ctx.lineTo(x + 3, y + 3);
  ctx.moveTo(x + 3, y - 3);
  ctx.lineTo(x - 3, y + 3);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, ring: string) {
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.fillStyle = ring;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

/** x に一番近い点の番号。xs は左から並んでいる */
export function nearestPoint(xs: number[], x: number): number | null {
  if (xs.length === 0) return null;
  let low = 0, high = xs.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (xs[mid] < x) low = mid + 1;
    else high = mid;
  }
  return low > 0 && x - xs[low - 1] <= xs[low] - x ? low - 1 : low;
}
