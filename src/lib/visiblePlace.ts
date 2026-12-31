import { linesOf } from "./unreadBlocks";

/** 1 始まりで、両端を含む */
export interface Span {
  from: number;
  to: number;
}

/** .text-viewer で、画面に出ている行の番号 (0 始まり)。行は上から順に並んでいるので、二分探索で両端を探す */
export function linesOnScreen(body: HTMLElement): number[] {
  const all = [...body.querySelectorAll(".line")];
  const indexes = all.flatMap((el, i) => (el.hasAttribute("data-filtered") ? [] : [i]));
  const lineEls = indexes.map((i) => all[i]);
  const view = body.getBoundingClientRect();
  const firstBelow = (y: number) => {
    let low = 0;
    let high = lineEls.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (lineEls[mid].getBoundingClientRect().bottom > y) high = mid;
      else low = mid + 1;
    }
    return low;
  };
  const from = firstBelow(view.top);
  const to = Math.min(firstBelow(view.bottom), lineEls.length);
  return Array.from({ length: Math.max(to - from, 0) }, (_, i) => indexes[from + i]);
}

const rectOf = (el: Element) => el.getBoundingClientRect();

/** 画面に出ている要素。header があれば、それに隠れた所は数えない */
function onScreen(scroller: Element, selector: string, header?: Element | null): HTMLElement[] {
  const view = rectOf(scroller);
  const top = header ? rectOf(header).bottom : view.top;
  return [...scroller.querySelectorAll<HTMLElement>(selector)].filter((el) => {
    const { top: above, bottom } = rectOf(el);
    return bottom > top && above < view.bottom;
  });
}

/** 折り返しのある入力欄で、見えている行。同じ幅の写しを作って、行の高さを測る */
function linesOfInput(input: HTMLTextAreaElement): Span | null {
  const lines = input.value.split("\n");
  const copy = document.createElement("div");
  copy.className = input.className;
  Object.assign(copy.style, {
    position: "absolute", top: "0", left: "0", height: "auto", visibility: "hidden", width: `${input.clientWidth}px`,
    whiteSpace: "pre-wrap", overflowWrap: "break-word",
  });
  // 空行の高さも測れるよう、行の頭に幅の無い文字を足す
  const text = document.createTextNode(lines.map((line) => `\u200b${line}`).join("\n"));
  copy.append(text);
  input.parentElement?.append(copy);
  try {
    const starts: number[] = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 2;
    }
    const top = rectOf(copy).top;
    const range = document.createRange();
    const topOf = (line: number) => {
      range.setStart(text, starts[line]);
      range.setEnd(text, starts[line] + 1);
      return range.getBoundingClientRect().top - top;
    };
    /** y より上から始まる行の数 */
    const startedBy = (y: number) => {
      let low = 0;
      let high = lines.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (topOf(mid) < y) low = mid + 1;
        else high = mid;
      }
      return low;
    };
    // 上端の行は、上に少し隠れていても数える
    const from = Math.max(startedBy(input.scrollTop + 1), 1);
    return { from, to: Math.max(startedBy(input.scrollTop + input.clientHeight), from) };
  } finally {
    copy.remove();
  }
}

/** 文章のうち、画面に見えている元のファイルの行。行が分からない表示では null */
export function visibleLines(view: Element): Span | null {
  const span = (lines: number[]) => (lines.length > 0 ? { from: Math.min(...lines), to: Math.max(...lines) } : null);
  const text = view.querySelector<HTMLElement>(".text-viewer");
  if (text) return text.hasAttribute("data-trace-lines") ? span(linesOnScreen(text).map((i) => i + 1)) : null;
  const input = view.querySelector<HTMLTextAreaElement>("textarea[data-place-scroll]");
  if (input) return linesOfInput(input);
  const preview = view.querySelector(".markdown-body");
  const scroller = preview?.closest("[data-place-scroll]");
  if (!scroller) return null;
  return span(onScreen(scroller, ".markdown-body [data-lines]").flatMap((block) => {
    const lines = linesOf(block);
    // 大きな一覧は、画面の外まで続いている。中の項目が見えていれば、そちらで数える
    const nested = lines && block.querySelector("[data-lines]");
    return lines ? (nested ? [lines[0] + 1] : [lines[0] + 1, lines[1]]) : [];
  }));
}

/** 並べた差分で、画面に見えている右側の行 */
export function visibleDiffLines(diff: Element): Span | null {
  const lines = onScreen(diff, '[data-side="right"][data-line]').map((el) => Number(el.dataset.line));
  return lines.length > 0 ? { from: lines[0], to: lines[lines.length - 1] } : null;
}

/** 表で、画面に見えている行の、表示順での位置 (0 始まり) */
export function visibleTableRows(view: Element): number[] {
  const first = view.querySelector("[data-row-index]");
  const scroller = first?.closest(".overflow-auto");
  return scroller ? onScreen(scroller, "[data-row-index]", scroller.querySelector(".sticky")).map((el) => Number(el.dataset.rowIndex)) : [];
}
