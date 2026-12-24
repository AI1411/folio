import { invoke } from "@tauri-apps/api/core";

/**
 * 前回読んだ後に変わった場所。ファイルを行の並びとみなし、行の位置 (0 始まり) で表す。
 * 行が消えた所は、消えた後に来る行の位置で表す (末尾なら行数と同じ)。
 */
export interface UnreadMarks {
  version: number;
  /** 比べたときの行数 */
  total: number;
  /** 増えたか書き換わった行の範囲 (終わりは含まない)。前から順に並ぶ */
  changed: [number, number][];
  /** 行が消えた所。前から順に並ぶ */
  removed: number[];
}

export type MarkKind = "changed" | "removed" | "removed-after";

export interface MarkTarget {
  path: string;
  /** Excel のシート名。ほかの形式では空 */
  part: string;
}

/** 比べる内容。CSV は画面に全部の行が無いので、Rust 側でファイルから求める */
export type MarkSource = { units: number[] } | { delimiter: string | null };

export function diffSinceRead(target: MarkTarget, source: MarkSource, ownEdit: boolean): Promise<UnreadMarks | null> {
  return invoke<UnreadMarks | null>("diff_since_read", {
    path: target.path,
    part: target.part,
    units: "units" in source ? source.units : null,
    delimiter: "units" in source ? null : source.delimiter,
    ownEdit,
  });
}

export function markRead(target: MarkTarget, version: number, positions: number[]): Promise<UnreadMarks | null> {
  return invoke<UnreadMarks | null>("mark_read", {
    path: target.path,
    part: target.part,
    version,
    ranges: toRanges(positions),
  });
}

export const closeReadMarks = (path: string) => invoke<void>("close_read_marks", { path });
export const clearReadMarks = () => invoke<void>("clear_read_marks");

function toRanges(positions: number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const p of [...positions].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1];
    if (last && p <= last[1]) last[1] = p + 1;
    else ranges.push([p, p + 1]);
  }
  return ranges;
}

/**
 * 1 行分の文字列のハッシュ (cyrb53)。記録に残して次回と比べるので、計算のしかたを変えるときは
 * Rust 側の記録の形式も上げる。
 */
export function hashUnit(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** 最後の要素が target 以下になる位置。無ければ -1 */
function lastAtMost<T>(items: T[], target: number, value: (item: T) => number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (value(items[mid]) <= target) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** その位置に、増えたか書き換わった行、または消えた行があるか */
export function markAt(marks: UnreadMarks, position: number): "changed" | "removed" | null {
  const range = marks.changed[lastAtMost(marks.changed, position, (r) => r[0])];
  if (range && position < range[1]) return "changed";
  const removed = marks.removed[lastAtMost(marks.removed, position, (r) => r)];
  return removed === position ? "removed" : null;
}

/** 行に出す印。末尾で消えた行は、最後の行の下に出す */
export function markOfRow(marks: UnreadMarks, row: number): MarkKind | null {
  const mark = markAt(marks, row);
  if (mark) return mark;
  return row === marks.total - 1 && markAt(marks, marks.total) ? "removed-after" : null;
}

/** 印の付いた位置をすべて返す */
export function markedPositions(marks: UnreadMarks): number[] {
  const positions = marks.changed.flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => from + i));
  return positions.concat(marks.removed);
}

/** rows の行を見たときに、読んだことになる位置 */
export function positionsOfRows(marks: UnreadMarks, rows: number[]): number[] {
  const seen = rows.includes(marks.total - 1) ? [...rows, marks.total] : rows;
  return seen.filter((p) => markAt(marks, p) !== null);
}

/** 変化のある所の先頭の位置。続いた行は 1 か所と数える */
export function changedPlaces(marks: UnreadMarks): number[] {
  return [...marks.changed.map(([from]) => from), ...marks.removed].sort((a, b) => a - b);
}

/** ビューアの種類によらず、画面に出ている印を調べたり、そこへ移動したりするための窓口 */
export interface MarkViewport {
  /** 今画面に出ている、印の付いた位置 */
  visible(): number[];
  /** その位置の内容を表す値。読み直しで別の内容が同じ位置に来たことを見分ける */
  idOf(position: number): unknown;
  reveal(position: number): void;
}

const viewports = new Map<string, MarkViewport>();

export function registerViewport(tabId: string, viewport: MarkViewport): () => void {
  viewports.set(tabId, viewport);
  return () => {
    if (viewports.get(tabId) === viewport) viewports.delete(tabId);
  };
}

export const viewportOf = (tabId: string): MarkViewport | undefined => viewports.get(tabId);
