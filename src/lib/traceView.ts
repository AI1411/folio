import { useMarkdownStore } from "../stores/markdownStore";
import { usePdfStore } from "../stores/pdfStore";
import type { Tab } from "../stores/tabStore";
import type { TraceOrigin } from "../stores/traceStore";
import { useXlsxStore } from "../stores/xlsxStore";
import type { HitPlace } from "../types";
import { findMarkForLine } from "./searchJump";
import { flowRange, readTextFlow } from "./textFlow";
import { idValues, valueRegex, type FoundValue } from "./traceValue";

// 光らせる文字は、ビューアが data-trace を付けた要素から読む。
//   data-trace="text"  本文 (テキスト、Markdown、PDF の文字の層)
//   data-trace="cell"  1 つの値 (表のセル、ツリーの値)
// 表のセルには data-trace-pos="行:列" (元のファイルでの 0 始まりの行。見出しは h) も付ける。
// 行番号がファイルと一致するテキストの本文には data-trace-lines も付ける。

/** 一度に光らせる数の上限 */
const MAX_RANGES = 5_000;
/** これより候補が多い行では、押した位置の近くだけを調べる */
const MAX_CANDIDATES = 300;
const NEARBY_CHARS = 300;

export function rangesIn(el: Element, value: string, limit = MAX_RANGES): Range[] {
  if (!el.textContent?.includes(value)) return [];
  const flow = readTextFlow(el);
  const ranges: Range[] = [];
  for (const m of flow.text.matchAll(valueRegex(value))) {
    if (ranges.length >= limit) break;
    ranges.push(flowRange(flow, m.index, m.index + value.length));
  }
  return ranges;
}

/** 光らせるもの。本文は文字の範囲で、表のセルとツリーの値は要素ごと光らせる */
export interface TraceMarks {
  ranges: Range[];
  cells: Element[];
}

export function allMarks(root: Element, value: string): TraceMarks {
  const ranges: Range[] = [];
  for (const el of root.querySelectorAll('[data-trace="text"]')) {
    if (ranges.length >= MAX_RANGES) break;
    ranges.push(...rangesIn(el, value, MAX_RANGES - ranges.length));
  }
  const cells = Array.from(root.querySelectorAll('[data-trace="cell"]')).filter((el) =>
    valueRegex(value).test(el.textContent ?? "")
  );
  return { ranges, cells };
}

type CellPlace = Extract<HitPlace, { kind: "cell" }>;
type TextPlace = Exclude<HitPlace, CellPlace>;

/** 今指しているセル。まだ画面に無ければ null */
export function placeCell(root: Element, tab: Tab, place: CellPlace): Element | null {
  // Excel で別のシートを見ているときは、同じ番地のセルを指さない
  if (place.sheet !== null && useXlsxStore.getState().tabs[tab.id]?.activeSheetName !== place.sheet) return null;
  return root.querySelector(`[data-trace-pos="${place.row ?? "h"}:${place.col}"]`);
}

/** 本文の中で、今指している場所の範囲。まだ画面に無ければ空 */
export function placeRanges(root: Element, tab: Tab, place: TextPlace, value: string): Range[] {
  if (place.kind === "page") {
    const layer = root.querySelector(`[data-pdf-page="${place.pageIndex}"] [data-trace]`);
    return layer ? rangesIn(layer, value).slice(place.matchIndexOnPage, place.matchIndexOnPage + 1) : [];
  }
  if (tab.format === "markdown") {
    const body = root.querySelector("[data-trace]");
    const source = useMarkdownStore.getState().tabs[tab.id]?.data?.raw;
    if (!body || source === undefined) return [];
    const ranges = rangesIn(body, value);
    const index = findMarkForLine(ranges, body, source, place.line, valueRegex(value));
    return index < 0 ? [] : [ranges[index]];
  }
  const line = root.querySelectorAll("[data-trace-lines] .line")[place.line];
  return line ? rangesIn(line, value) : [];
}

// ── 選んだ値を読み取る ──

function contains(range: Range, x: number, y: number): boolean {
  return Array.from(range.getClientRects?.() ?? []).some(
    (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1
  );
}

function originOf(root: Element, scope: Element, found: Range, value: string, tab: Tab): TraceOrigin["place"] {
  const pos = root.getAttribute("data-trace-pos");
  if (pos) {
    const [row, col] = pos.split(":");
    const sheet = tab.format === "xlsx" ? (useXlsxStore.getState().tabs[tab.id]?.activeSheetName ?? null) : null;
    return { kind: "cell", row: row === "h" ? null : Number(row), col: Number(col), column: "", sheet };
  }
  if (root.hasAttribute("data-trace-lines") && scope !== root) {
    return { kind: "line", line: Array.from(root.querySelectorAll(".line")).indexOf(scope) };
  }
  const nth = rangesIn(root, value).findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, found) >= 0);
  const index = Math.max(nth, 0);
  const page = root.closest("[data-pdf-page]")?.getAttribute("data-pdf-page");
  return page ? { kind: "page", pageIndex: Number(page), matchIndexOnPage: index } : { kind: "nth", index };
}

/** 押した位置にある ID などの値を返す */
export function valueAtPoint(
  target: Element,
  x: number,
  y: number,
  tab: Tab
): { value: string; place: TraceOrigin["place"] } | null {
  const root = target.closest("[data-trace]");
  if (!root) return null;
  const scope = target.closest(".line") ?? root;
  const flow = readTextFlow(scope);
  // 押した要素の文字に重なる値だけを調べる
  const inside = flow.nodes.filter(({ node }) => target.contains(node));
  if (inside.length === 0) return null;
  const last = inside[inside.length - 1];
  let from = inside[0].start;
  let to = last.start + last.node.length;
  if (to - from > NEARBY_CHARS * 10) {
    const caret = document.caretRangeFromPoint?.(x, y);
    const at = flow.nodes.find(({ node }) => node === caret?.startContainer);
    if (caret && at) {
      from = Math.max(from, at.start + caret.startOffset - NEARBY_CHARS);
      to = Math.min(to, at.start + caret.startOffset + NEARBY_CHARS);
    }
  }
  const values = idValues(flow.text)
    .filter((v) => v.end > from && v.start < to)
    .slice(0, MAX_CANDIDATES);
  const rangeOf = (v: FoundValue) => flowRange(flow, v.start, v.end);
  let found = values.find((v) => contains(rangeOf(v), x, y));
  // 値が 1 つだけのセルは、余白を押しても選べる
  if (!found && root.getAttribute("data-trace") === "cell" && values.length === 1) found = values[0];
  if (!found) return null;
  return { value: found.value, place: originOf(root, scope, rangeOf(found), found.value, tab) };
}

// ── 移動 ──

/** 範囲が見える位置まで、外側の要素も含めて動かす。縦は中央に置き、横は隠れているときだけ動かす */
function scrollToRange(range: Range): void {
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    const view = el.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    if (/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) {
      el.scrollTop += (rect.top + rect.bottom) / 2 - (view.top + el.clientHeight / 2);
    }
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth) {
      if (rect.left < view.left || rect.right > view.left + el.clientWidth) {
        el.scrollLeft += rect.left - view.left - el.clientWidth / 3;
      }
    }
  }
}

/** PdfViewer が currentPage の変更に合わせてページの先頭へ動かし終えるまでの時間 (ミリ秒) */
const PAGE_SCROLL_MS = 450;
/** プレビューの数式や図の描画を待つ時間 (ミリ秒) */
const PREVIEW_MS = 2_000;

export interface Reveal {
  startedAt: number;
  /** PDF のページを切り替えた時刻 */
  pagedAt: number | null;
}

export type RevealResult = { done: boolean; message?: string };

/** 移った先を見える位置へ動かす。読み込みや描画がまだなら done を false にして返すので、後でまた呼ぶ */
export function revealPlace(
  root: Element,
  tab: Tab,
  place: TextPlace,
  ranges: Range[],
  reveal: Reveal
): RevealResult {
  const now = performance.now();

  if (place.kind === "page") {
    const pdf = usePdfStore.getState();
    const state = pdf.tabs[tab.id];
    if (!state) return { done: false };
    if (reveal.pagedAt === null) {
      const same = state.currentPage === place.pageIndex + 1 && state.pdfDocument !== null;
      reveal.pagedAt = same ? -Infinity : now;
      if (!same) pdf.setCurrentPage(tab.id, place.pageIndex + 1);
    }
    if (!state.pdfDocument) {
      reveal.pagedAt = now;
      return { done: false };
    }
    if (now - reveal.pagedAt < PAGE_SCROLL_MS) return { done: false };
    if (ranges.length === 0) {
      const page = root.querySelector(`[data-pdf-page="${place.pageIndex}"]`);
      if (page && !page.querySelector("[data-trace]")) page.scrollIntoView?.({ block: "start" });
      return { done: false };
    }
  } else if (tab.format === "markdown") {
    const state = useMarkdownStore.getState().tabs[tab.id];
    if (!state?.data) return { done: false };
    // ソース表示では、入力欄が自分で動かす
    if (state.viewMode === "source") return { done: true };
    if (ranges.length === 0) {
      if (now - reveal.startedAt < PREVIEW_MS) return { done: false };
      return { done: true, message: "プレビューには出ない箇所です。「ソース」に切り替えると確認できます" };
    }
  } else if (ranges.length === 0) {
    const lines = root.querySelectorAll("[data-trace-lines] .line").length;
    if (lines === 0) return { done: false };
    return {
      done: true,
      message:
        lines <= place.line
          ? "この箇所は先頭 5 MB より後ろにあるため表示できません"
          : "この箇所が見つかりません。ファイルが変わった可能性があります",
    };
  }
  scrollToRange(ranges[0]);
  return { done: true };
}
