import { usePdfStore } from "../stores/pdfStore";
import { useMarkdownStore } from "../stores/markdownStore";
import type { Tab } from "../stores/tabStore";
import type { ReviewScope } from "../types";
import { useDiffStore } from "../stores/diffStore";
import { useReviewStore } from "../stores/reviewStore";
import { isCsvTab, pickCells, type CellsPlace } from "./cellPassage";
import { linesOf } from "./unreadBlocks";

/**
 * コメントを付ける場所。行は 1 始まりで、to の行も含む。old_lines は、差分で見た、今のファイルではない版の行。
 * none は、整形した JSON など元の行が分からないとき
 */
export type PassagePlace =
  | { kind: "lines"; from: number; to: number }
  | {
      kind: "old_lines";
      from: number;
      to: number;
      /** どの版の行か。「前回のコミット (abc1234)」など */
      base: string;
      /** 名前が変わったファイルの、変わる前のパス */
      path: string | null;
      /** 変わる前ではなく、base のコミットで変わった後の行 */
      after?: true;
      /** 変更のレビューで見ていた範囲。省いてあれば、まだコミットしていない変更 */
      scope?: ReviewScope;
    }
  | { kind: "page"; page: number }
  | CellsPlace
  | { kind: "none" };

export interface Passage {
  filePath: string;
  place: PassagePlace;
  quote: string;
  /** 編集中の入力欄から選んだときの、本文全体。ディスクの内容とは違うことがある */
  source: string | null;
  /** 表の行を探し直すために控えたもの。文章では、source から作るので省く */
  anchor?: string;
}

const newlines = (s: string) => s.split("\n").length - 1;

/** 前後の空行を除いた選択範囲が、何行目から何行目までか */
function lineSpan(before: string, selected: string): PassagePlace {
  const lead = /^\s*\n/.exec(selected)?.[0] ?? "";
  const from = newlines(before) + newlines(lead) + 1;
  return { kind: "lines", from, to: from + newlines(selected.slice(lead.length).trimEnd()) };
}

/** プレビューの選択範囲に文字が掛かっている段落の、元のファイルでの行 */
function previewPlace(root: Element, range: Range): PassagePlace {
  let from = Infinity;
  let to = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    const block = node.data.slice(start, end).trim() && node.parentElement?.closest("[data-lines]");
    const lines = block ? linesOf(block) : null;
    if (!lines) continue;
    // 箇条書きの項目の範囲には、入れ子の項目も入っている。項目自身の文なら、その手前までにする
    const nested = block && block.querySelector("[data-lines]");
    const inner = nested && node.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_FOLLOWING ? linesOf(nested) : null;
    from = Math.min(from, lines[0] + 1);
    to = Math.max(to, inner ? inner[0] : lines[1]);
  }
  return to > 0 ? { kind: "lines", from, to: Math.max(from, to) } : { kind: "none" };
}

/** 差分のどちら側のどのファイルを見せているか。DiffLines が data 属性に書き、pickDiffPassage が読む */
export interface DiffPlaces {
  /** 右側のファイル */
  path: string;
  /** 右側が今のファイルではなく過去のコミットなら、その名前 */
  after?: string;
  scope?: ReviewScope;
  /** 左側が別のファイルなら、そのパス。前回のコミットなら null */
  otherPath: string | null;
  /** 左側の名前 */
  base: string;
  /** 名前が変わったファイルの、変わる前のパス */
  oldPath: string | null;
}

/** 並べた差分で選択している行。片側だけを対象にする */
function pickDiffPassage(range: Range): Passage | null {
  const start = range.startContainer;
  const from = start instanceof Element ? start : start.parentElement;
  const view = from?.closest<HTMLElement>(".diff-lines[data-places]");
  if (!view || view.closest('[aria-hidden="true"]')) return null;
  const side = from!.closest<HTMLElement>("[data-side]")?.dataset.side ?? view.dataset.selecting;
  if (!side) return null;
  const rows = [...view.querySelectorAll<HTMLElement>(`[data-side="${side}"][data-line]`)].flatMap((row) => {
    const text = row.querySelector("[data-line-text]");
    if (!text || !range.intersectsNode(text)) return [];
    const part = document.createRange();
    part.selectNodeContents(text);
    if (part.comparePoint(range.startContainer, range.startOffset) === 0) part.setStart(range.startContainer, range.startOffset);
    if (part.comparePoint(range.endContainer, range.endOffset) === 0) part.setEnd(range.endContainer, range.endOffset);
    return [{ line: Number(row.dataset.line), text: part.toString() }];
  });
  while (rows.length > 0 && !rows[0].text.trim()) rows.shift();
  while (rows.length > 0 && !rows[rows.length - 1].text.trim()) rows.pop();
  if (rows.length === 0) return null;
  // 畳んである行は、選択した範囲に入っていても引用には出ない
  const quote = rows
    .flatMap(({ line, text }, i) => (i > 0 && line !== rows[i - 1].line + 1 ? ["…", text] : [text]))
    .join("\n");
  const span = { from: rows[0].line, to: rows[rows.length - 1].line };
  const { path, otherPath, base, oldPath, after, scope } = JSON.parse(view.dataset.places!) as DiffPlaces;
  const seen = scope && scope.kind !== "working" ? { scope } : {};
  if (side === "right" && after) {
    return { filePath: path, quote, source: null, place: { kind: "old_lines", ...span, base: after, path: null, after: true, ...seen } };
  }
  if (side === "right") return { filePath: path, quote, source: null, place: { kind: "lines", ...span } };
  if (otherPath !== null) return { filePath: otherPath, quote, source: null, place: { kind: "lines", ...span } };
  return { filePath: path, quote, source: null, place: { kind: "old_lines", ...span, base, path: oldPath, ...seen } };
}

/** 表示中のタブで選択している文章。コメントを付けられる形式でないか、何も選んでいなければ null */
export function pickPassage(tab: Tab | undefined): Passage | null {
  const chosen = window.getSelection();
  if (chosen && !chosen.isCollapsed && chosen.rangeCount > 0) {
    const inDiff = pickDiffPassage(chosen.getRangeAt(0));
    if (inDiff) return inDiff;
  }
  if (!tab) return null;
  if (isCsvTab(tab) || tab.format === "xlsx") {
    // 差分が上に重なっているときは、後ろの表で選んだままのセルには付けない
    return useReviewStore.getState().shown || useDiffStore.getState().bases[tab.id] ? null : pickCells(tab);
  }
  const view = document.querySelector(`[data-tab-view="${CSS.escape(tab.id)}"]`);
  if (!view) return null;

  const input = document.activeElement;
  if (input instanceof HTMLTextAreaElement && view.contains(input)) {
    const selected = input.value.slice(input.selectionStart, input.selectionEnd);
    if (!selected.trim()) return null;
    const place = lineSpan(input.value.slice(0, input.selectionStart), selected);
    return { filePath: tab.filePath, place, quote: selected.trim(), source: input.value };
  }

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const from = start instanceof Element ? start : start.parentElement;
  if (!from || !view.contains(from)) return null;
  const selected = selection.toString() || range.toString();
  if (!selected.trim()) return null;
  // コードは 1 行目の字下げにも意味があるので、空行だけを除く
  const quote = selected.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  const base = { filePath: tab.filePath, quote, source: null };

  const text = from.closest(".text-viewer");
  if (text) {
    if (!text.hasAttribute("data-trace-lines")) return { ...base, place: { kind: "none" } };
    const before = document.createRange();
    before.selectNodeContents(text);
    before.setEnd(range.startContainer, range.startOffset);
    return { ...base, place: lineSpan(before.toString(), range.toString()) };
  }
  const preview = from.closest(".markdown-body");
  if (preview) {
    // 分割表示のプレビューは、保存前の編集内容から作られている
    const { isDirty, editContent } = useMarkdownStore.getState().tabs[tab.id] ?? {};
    return { ...base, source: (isDirty && editContent) || null, place: previewPlace(preview, range) };
  }
  if (from.closest(".textLayer")) {
    const shown = from.closest("[data-pdf-page]")?.getAttribute("data-pdf-page");
    const page = shown ? Number(shown) + 1 : (usePdfStore.getState().tabs[tab.id]?.currentPage ?? 1);
    // PDF には、「人」や「行」が見た目の同じ部首の文字 (U+2F08 など) になっているものがある
    const normal = quote.replace(/[\u2f00-\u2fd5]/g, (c) => c.normalize("NFKC"));
    return { ...base, quote: normal, place: { kind: "page", page } };
  }
  return null;
}
