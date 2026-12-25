import type { CSSProperties } from "react";

/** 端末の色などを付ける命令 (ANSI エスケープシーケンス) の始まり */
export const ESC = "\x1b";

export interface AnsiSpan {
  text: string;
  style: CSSProperties | undefined;
}

export interface AnsiLine {
  spans: AnsiSpan[];
  /** 行の終わりで有効な書式。次の行へ渡す */
  close: string;
}

interface Format {
  fg?: string;
  bg?: string;
  flags: Set<number>;
}

// 色と書式 (SGR) は group 1。ほかの命令 (カーソルの移動、リンク、画面の消去など) は読み捨てる
const SEQUENCE =
  // eslint-disable-next-line no-control-regex
  /\x1b\[([\d;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]?|[\x07\x08]|\r(?=[\s\S])/g;

const FLAG_OFF: Record<number, number[]> = { 22: [1, 2], 23: [3], 24: [4], 27: [7], 29: [9] };
const FLAGS = [1, 2, 3, 4, 7, 9];

function indexedColor(n: number): string {
  if (n < 16) return `var(--ansi-${n})`;
  let rgb: number[];
  if (n < 232) {
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    const i = n - 16;
    rgb = [level(Math.floor(i / 36)), level(Math.floor(i / 6) % 6), level(i % 6)];
  } else {
    rgb = Array<number>(3).fill(8 + (n - 232) * 10);
  }
  return `rgb(${rgb.join(" ")})`;
}

/** 38;5;n と 38;2;r;g;b の色。next は読み終えた位置 */
function extendedColor(codes: number[], i: number): { color: string | undefined; next: number } {
  if (codes[i + 1] === 5) {
    const n = codes[i + 2];
    return { color: n >= 0 && n < 256 ? indexedColor(n) : undefined, next: i + 2 };
  }
  if (codes[i + 1] === 2) {
    const rgb = codes.slice(i + 2, i + 5);
    const valid = rgb.length === 3 && rgb.every((v) => v >= 0 && v < 256);
    return { color: valid ? `rgb(${rgb.join(" ")})` : undefined, next: i + 4 };
  }
  return { color: undefined, next: i };
}

function applyCodes(format: Format, params: string): void {
  // 38:2::r:g:b のように、色空間の欄が空のまま入ることがある
  const codes = params.replace(/([34]8:2):\d*:(?=\d+:\d+:\d)/g, "$1:").split(/[;:]/).map(Number);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 0) {
      format.fg = format.bg = undefined;
      format.flags.clear();
    } else if (FLAGS.includes(code)) format.flags.add(code);
    else if (FLAG_OFF[code]) FLAG_OFF[code].forEach((flag) => format.flags.delete(flag));
    else if (code >= 30 && code <= 37) format.fg = indexedColor(code - 30);
    else if (code >= 90 && code <= 97) format.fg = indexedColor(code - 82);
    else if (code >= 40 && code <= 47) format.bg = indexedColor(code - 40);
    else if (code >= 100 && code <= 107) format.bg = indexedColor(code - 92);
    else if (code === 39) format.fg = undefined;
    else if (code === 49) format.bg = undefined;
    else if (code === 38 || code === 48) {
      const { color, next } = extendedColor(codes, i);
      if (code === 38) format.fg = color;
      else format.bg = color;
      i = next;
    }
  }
}

function styleOf({ fg, bg, flags }: Format): CSSProperties | undefined {
  if (!fg && !bg && flags.size === 0) return undefined;
  const inverse = flags.has(7);
  // 暗い画面に合わせて選ばれた明るい色を、明るいテーマでは濃くして読めるようにする
  const ink = fg?.startsWith("rgb") && !bg ? `color-mix(in srgb, ${fg} var(--badge-ink), black)` : fg;
  const decoration = [flags.has(4) && "underline", flags.has(9) && "line-through"].filter(Boolean).join(" ");
  return {
    color: inverse ? (bg ?? "var(--viewer-bg)") : ink,
    backgroundColor: inverse ? (fg ?? "var(--text-primary)") : bg,
    fontWeight: flags.has(1) ? 600 : undefined,
    opacity: flags.has(2) ? 0.7 : undefined,
    fontStyle: flags.has(3) ? "italic" : undefined,
    textDecoration: decoration || undefined,
  };
}

const pack = ({ fg, bg, flags }: Format) => (fg || bg || flags.size > 0 ? JSON.stringify([fg, bg, [...flags]]) : "");

function unpack(open: string): Format {
  if (!open) return { flags: new Set() };
  const [fg, bg, flags] = JSON.parse(open) as [string | null, string | null, number[]];
  return { fg: fg ?? undefined, bg: bg ?? undefined, flags: new Set(flags) };
}

/** 1 行を、書式の付いた部分に分ける。open は前の行から続いている書式 */
export function parseAnsiLine(line: string, open = ""): AnsiLine {
  const format = unpack(open);
  let spans: AnsiSpan[] = [];
  let at = 0;
  const push = (end: number) => {
    if (end > at) spans.push({ text: line.slice(at, end), style: styleOf(format) });
  };
  for (const match of line.matchAll(SEQUENCE)) {
    push(match.index);
    at = match.index + match[0].length;
    if (match[1] !== undefined) applyCodes(format, match[1]);
    // 進み具合の表示のように行頭へ戻って上書きする出力は、最後に書いたものだけを残す
    else if (match[0] === "\r") spans = [];
  }
  push(line.length);
  return { spans, close: pack(format) };
}

export const stripAnsi = (line: string): string =>
  parseAnsiLine(line).spans.map((span) => span.text).join("");
