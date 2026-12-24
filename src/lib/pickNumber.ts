/** 画面の文章から選び取った数字と、その前後の文 */
export interface PickedNumber {
  text: string;
  before: string;
  after: string;
}

const BEFORE_CHARS = 120;
const AFTER_CHARS = 60;
const BLOCK = ".line, p, li, td, th, h1, h2, h3, h4, h5, h6, dt, dd, pre, blockquote";
const HEADING = "h1, h2, h3, h4, h5, h6";

// 1,284 万円 / 1億2,345万 / ▲500 / $3.4M / 12.3% など、符号と単位まで含めた数字
const NUMBER =
  /(?:(?:約|およそ)\s*)?[-−▲△]?\s?[¥￥$€£]?[-−]?[\d０-９][\d０-９,，.．]*(?:\s?[十百千]?[千万億兆]+(?:[\d０-９][\d０-９,，.．]*[千万億兆]*)*)?(?:\s?(?:円|ドル|ユーロ|件|人|名|個|社|回|行|本|台|店|点|枚|冊|割|[%％]|パーセント|(?:thousand|million|billion|[kmb]n?|yen|usd|jpy|eur|dollars|rows|records|people|orders|items)(?![a-z])))?/giu;

interface FlatText {
  text: string;
  nodes: { node: Text; start: number }[];
}

/** 要素の中の文字を 1 本につなぐ。改行をまたぐ英単語だけは、空白で分ける */
function flatten(root: Node): FlatText {
  let text = "";
  let broken = false;
  const nodes: FlatText["nodes"] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      if (broken && /[\w,.]$/.test(text) && /^\w/.test(node.data)) text += " ";
      broken = false;
      nodes.push({ node, start: text.length });
      // PDF には、「人」や「行」が見た目の同じ部首の文字 (U+2F08 など) になっているものがある
      text += node.data.replace(/[\u2f00-\u2fd5]/g, (c) => c.normalize("NFKC"));
    } else if (node.nodeName === "BR") {
      broken = true;
    }
  }
  return { text, nodes };
}

function offsetIn(flat: FlatText, node: Node, offset: number): number | null {
  if (node instanceof Text) {
    const found = flat.nodes.find((n) => n.node === node);
    return found ? found.start + offset : null;
  }
  // 要素を指しているときは、その子の境目にある文字の位置にする
  const next = node.childNodes[offset];
  const at = flat.nodes.find((n) =>
    next
      ? next.contains(n.node) || Boolean(next.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING)
      : Boolean(node.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING) && !node.contains(n.node)
  );
  return at ? at.start : flat.text.length;
}

const element = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);
const textOf = (el: Element | null | undefined) => (el?.textContent ?? "").trim();

/** 数字の置かれた場所を説明する言葉。直前の見出しと、表なら列と行の見出し */
function surroundings(block: Element): string {
  const parts: string[] = [];
  const headings = Array.from(block.closest(".markdown-body")?.querySelectorAll(HEADING) ?? []);
  const heading = headings.filter(
    (h) => h !== block && h.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING
  );
  parts.push(textOf(heading[heading.length - 1]));
  const cell = block.closest("td, th");
  const row = cell?.closest("tr");
  if (cell && row) {
    const column = Array.from(row.children).indexOf(cell);
    const head = row.closest("table")?.querySelector("tr");
    if (head !== row) parts.push(textOf(head?.children[column]));
    if (column > 0) parts.push(textOf(row.children[0]));
  }
  return parts.filter(Boolean).join("、");
}

/** start〜end に掛かる数字を、符号と単位まで広げて取り出す */
export function numberIn(text: string, start: number, end: number): { start: number; end: number } | null {
  const hits = [...text.matchAll(NUMBER)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .filter((m) => (start === end ? m.start <= start && start <= m.end : m.start < end && start < m.end));
  if (hits.length !== 1) return null;
  // 「11月」「2026年」のような日付は、集計した数字ではない
  return /^\s?[年月日時分秒]/.test(text.slice(hits[0].end)) ? null : hits[0];
}

/** 選択範囲やクリックした位置の数字を、前後の文と一緒に取り出す。無ければ null */
export function pickNumber(range: Range): PickedNumber | null {
  const from = element(range.startContainer);
  const block =
    from?.closest(".textLayer") ?? from?.closest(BLOCK) ?? from?.closest(".markdown-body, .text-viewer");
  if (!block) return null;
  const flat = flatten(block);
  const start = offsetIn(flat, range.startContainer, range.startOffset);
  if (start === null) return null;
  const end = block.contains(range.endContainer)
    ? offsetIn(flat, range.endContainer, range.endOffset)
    : flat.text.length;
  const found = numberIn(flat.text, start, end ?? start);
  if (!found) return null;
  const before = flat.text.slice(Math.max(0, found.start - BEFORE_CHARS), found.start);
  return {
    text: flat.text.slice(found.start, found.end).trim(),
    before: [surroundings(block), before].filter(Boolean).join("\n"),
    after: flat.text.slice(found.end, found.end + AFTER_CHARS),
  };
}

/** いま選択している範囲の数字 */
export function pickSelectedNumber(): PickedNumber | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  return pickNumber(selection.getRangeAt(0));
}

/** 画面上の位置にある数字 */
export function pickNumberAt(x: number, y: number): PickedNumber | null {
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? pickNumber(range) : null;
}
