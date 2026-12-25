import type { DiffLine } from "../types";

/** 変わった行の前後に残す行数 */
const CONTEXT = 3;

export type DiffItem =
  | { kind: "line"; index: number }
  /** 変わっていないので畳んだ行。from から to の手前まで */
  | { kind: "gap"; from: number; to: number };

/** 変わっていない行が続く所を畳む。opened は開いた所の先頭の番号 */
export function foldLines(lines: DiffLine[], opened: ReadonlySet<number>): DiffItem[] {
  const items: DiffItem[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].same) {
      items.push({ kind: "line", index: i++ });
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end].same) end++;
    const from = i === 0 ? 0 : i + CONTEXT;
    const to = end === lines.length ? end : end - CONTEXT;
    // 1 行だけを畳んでも短くならない
    const folds = to - from > 1 && !opened.has(from);
    for (; i < end; i++) {
      if (folds && i === from) {
        items.push({ kind: "gap", from, to });
        i = to - 1;
      } else items.push({ kind: "line", index: i });
    }
  }
  return items;
}

/** 続けて変わっている所の、最初の行の番号 */
export function changeStarts(lines: DiffLine[]): number[] {
  return lines.flatMap((line, i) => (!line.same && (i === 0 || lines[i - 1].same) ? [i] : []));
}

export interface TextPart {
  text: string;
  changed: boolean;
}

/** これより語の多い行では、前後の同じ部分だけを除く */
const MAX_WORDS = 400;

const words = (text: string): string[] => text.match(/[A-Za-z0-9_]+|\s+|[\s\S]/gu) ?? [];

function merge(parts: TextPart[]): TextPart[] {
  const merged: TextPart[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (!part.text) continue;
    if (last?.changed === part.changed) last.text += part.text;
    else merged.push({ ...part });
  }
  return merged;
}

/** 変わった行の中で、違っている語に印を付ける */
export function diffWords(before: string, after: string): { before: TextPart[]; after: TextPart[] } {
  const a = words(before);
  const b = words(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  const keptA = new Set<number>();
  const keptB = new Set<number>();
  if (midA.length <= MAX_WORDS && midB.length <= MAX_WORDS) {
    // 最長共通部分列。table[i][j] は、midA の i 以降と midB の j 以降で共通する数
    const table = Array.from({ length: midA.length + 1 }, () => new Uint16Array(midB.length + 1));
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    for (let i = 0, j = 0; i < midA.length && j < midB.length; ) {
      if (midA[i] === midB[j]) {
        keptA.add(i++);
        keptB.add(j++);
      } else if (table[i + 1][j] >= table[i][j + 1]) i++;
      else j++;
    }
  }
  const parts = (all: string[], mid: string[], kept: Set<number>) => {
    const same = (list: string[]) => ({ text: list.join(""), changed: false });
    return merge([
      same(all.slice(0, head)),
      ...mid.map((text, i) => ({ text, changed: !kept.has(i) })),
      same(all.slice(all.length - tail)),
    ]);
  };
  return { before: parts(a, midA, keptA), after: parts(b, midB, keptB) };
}
