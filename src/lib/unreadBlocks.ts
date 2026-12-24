/**
 * Markdown のプレビューの要素と、元のファイルの行の対応。Rust が段落などの始まりに挟んだ
 * `<span data-lines="3-5">` (0 始まり、終わりは含まない) を、その段落の属性に移して使う。
 */

const HOSTS = "p, li, h1, h2, h3, h4, h5, h6, th, td";

export function linesOf(el: Element): [number, number] | null {
  const found = /^(\d+)-(\d+)$/.exec(el.getAttribute("data-lines") ?? "");
  return found ? [Number(found[1]), Number(found[2])] : null;
}

/** 目印の span を取り除き、行の範囲を段落や表の行などの属性にする */
export function adoptLineMarkers(root: HTMLElement): void {
  const outside: HTMLElement[] = [];
  for (const span of root.querySelectorAll<HTMLElement>("span[data-lines]")) {
    const parent = span.parentElement;
    const host = parent?.matches(HOSTS) && parent.firstChild === span ? (parent.closest("tr") ?? parent) : null;
    if (!host || host.hasAttribute("data-lines")) {
      outside.push(span);
      continue;
    }
    host.setAttribute("data-lines", span.dataset.lines ?? "");
    span.remove();
  }
  // コードブロックなどの目印は、要素の前に置いてある
  for (const span of outside) {
    const next = span.nextElementSibling;
    if (next && !next.hasAttribute("data-lines")) next.setAttribute("data-lines", span.dataset.lines ?? "");
    span.remove();
  }
}

/**
 * 各行を表示している要素を返す。入れ子の箇条書きなどでは一番内側の要素にする。
 * プレビューに出ない行 (frontmatter、リンクの定義など) は、次の要素に割り当てる。
 */
export function blocksByLine(root: HTMLElement, lineCount: number): HTMLElement[] {
  const owners = new Array<HTMLElement | undefined>(lineCount);
  let last: HTMLElement | undefined;
  for (const el of root.querySelectorAll<HTMLElement>("[data-lines]")) {
    const range = linesOf(el);
    if (!range) continue;
    // 親は子より先に並ぶので、内側の要素が残る
    owners.fill(el, range[0], range[1]);
    last = el;
  }
  if (!last) return [];
  let next = last;
  for (let line = lineCount - 1; line >= 0; line--) {
    next = owners[line] ?? next;
    owners[line] = next;
  }
  return owners as HTMLElement[];
}

/** 要素の中の line 行目が、画面に出ているか。長いコードブロックでは、行の数から高さを見積もる */
export function isLineOnScreen(el: HTMLElement, line: number, viewport: DOMRect): boolean {
  const [from, to] = linesOf(el) ?? [line, line + 1];
  const rect = el.getBoundingClientRect();
  const inside = Math.min(Math.max(line, from), to - 1) - from + 0.5;
  const y = rect.top + (inside / Math.max(to - from, 1)) * rect.height;
  return y >= viewport.top && y <= viewport.bottom;
}
