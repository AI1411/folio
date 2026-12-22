import { buildRegex } from "./searchHighlight";
import type { SearchOptions } from "../stores/searchStore";

/** 目印を付ける数の上限。1 文字の検索で数十万の要素を作ると固まるため */
export const MAX_TEXT_MATCHES = 5_000;

export interface TextMatch {
  /** 0 始まりの行番号 */
  line: number;
  /** 色付けで分かれた文字にまたがる一致は、複数の mark になる */
  marks: HTMLElement[];
}

/** 行の中の [start, end) を mark で囲む。色付けの span をまたいでもよい */
function wrapRange(lineEl: Element, start: number, end: number): HTMLElement[] {
  const marks: HTMLElement[] = [];
  const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
  const targets: Array<{ node: Text; from: number; to: number }> = [];
  let offset = 0;
  while (walker.nextNode() && offset < end) {
    const node = walker.currentNode as Text;
    const from = Math.max(start - offset, 0);
    const to = Math.min(end - offset, node.length);
    if (from < to) targets.push({ node, from, to });
    offset += node.length;
  }
  for (const { node, from, to } of targets) {
    const middle = from > 0 ? node.splitText(from) : node;
    if (to - from < middle.length) middle.splitText(to - from);
    const mark = document.createElement("mark");
    mark.setAttribute("data-search-match", "true");
    middle.replaceWith(mark);
    mark.appendChild(middle);
    marks.push(mark);
  }
  return marks;
}

/** 行 (.line) ごとに探して目印を付け、一致を上から順に返す */
export function markTextMatches(root: HTMLElement, query: string, options: SearchOptions): TextMatch[] {
  const regex = buildRegex(query, options);
  if (!regex) return [];
  const matches: TextMatch[] = [];
  const lines = root.querySelectorAll(".line");
  for (let line = 0; line < lines.length; line++) {
    const text = (lines[line].textContent ?? "").replace(/\r?\n$/, "");
    regex.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = regex.exec(text)) !== null) {
      if (found[0].length === 0) {
        regex.lastIndex++;
        continue;
      }
      matches.push({ line, marks: wrapRange(lines[line], found.index, regex.lastIndex) });
      if (matches.length >= MAX_TEXT_MATCHES) return matches;
    }
  }
  return matches;
}
