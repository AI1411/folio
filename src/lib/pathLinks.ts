import { flowRange, readTextFlow } from "./textFlow";

/** 本文に書かれた、ファイルのパスか URL */
export interface PathLink {
  /** 書かれているままの文字 */
  text: string;
  start: number;
  end: number;
  target: { kind: "url"; url: string } | { kind: "file"; path: string; /** 0 始まり */ line: number | null };
}

const URL_PATTERN = String.raw`(?<url>https?:\/\/[^\s"'<>\x60、。「」（）]+)`;
// Next.js の [id] や (group) のようなフォルダ名も、パスの一部として読む
const PART = String.raw`(?:[\p{L}\p{N}_.~@+$%-]|\[[\w.-]+\](?=[/\\.])|\([\w.-]+\)(?=[/\\]))`;
const LINE = String.raw`(?::(?<colon>\d+)(?::\d+)?|\((?<paren>\d+)(?:,\s?\d+)?\)|#L(?<hash>\d+))?`;
const BARE = String.raw`(?:file:\/\/|webpack(?:-internal)?:\/{2,3})?(?<path>(?:[A-Za-z]:[/\\])?(?:${PART}|[/\\])*${PART}\.[A-Za-z][A-Za-z0-9]{0,9})(?![\p{L}\p{N}_]|\.[A-Za-z])${LINE}`;
// Python のスタックトレース。引用符の中なら、空白を含むパスも読める
const QUOTED = String.raw`File "(?<quoted>[^"\n]+)", line (?<quotedLine>\d+)`;
const PATTERN = `${URL_PATTERN}|${QUOTED}|${BARE}`;

/** フォルダも行番号も無い名前は、ふつうの文にも出てくるので、コードやデータの拡張子のときだけ拾う */
const COMMON_EXT =
  /\.(?:txt|log|jsonc?|jsonl|ya?ml|toml|ini|conf|xml|html?|s?css|[mc]?[jt]sx?|py|rb|rs|go|java|kt|swift|[ch](?:pp)?|cs|php|sh|sql|diff|patch|lock|md|markdown|csv|tsv|xlsx|pdf|png|jpe?g|gif|webp)$/i;

/** 文中の URL の後ろに付いた句読点や、囲んでいた括弧を外す */
function trimUrl(url: string): string {
  let out = url.replace(/[.,;:!?]+$/, "");
  while (/[)\]}]$/.test(out)) {
    const close = out[out.length - 1];
    const open = { ")": "(", "]": "[", "}": "{" }[close]!;
    if (out.split(open).length >= out.split(close).length) break;
    out = out.slice(0, -1).replace(/[.,;:!?]+$/, "");
  }
  return out;
}

export function findPathLinks(text: string): PathLink[] {
  const found: PathLink[] = [];
  for (const m of text.matchAll(new RegExp(PATTERN, "gu"))) {
    const g = m.groups!;
    if (g.url) {
      const url = trimUrl(g.url);
      found.push({ text: url, start: m.index, end: m.index + url.length, target: { kind: "url", url } });
      continue;
    }
    const path = g.quoted ?? g.path;
    const digits = g.quotedLine ?? g.colon ?? g.paren ?? g.hash;
    if (!/[/\\]/.test(path) && !digits && !COMMON_EXT.test(path)) continue;
    const line = digits ? Math.max(Number(digits) - 1, 0) : null;
    found.push({ text: m[0], start: m.index, end: m.index + m[0].length, target: { kind: "file", path, line } });
  }
  return found;
}

const NEARBY_CHARS = 1_000;

/** 画面上の位置に書かれたパスか URL と、その範囲 */
export function linkRangeAtPoint(target: Element, x: number, y: number): { link: PathLink; range: Range } | null {
  if (target.closest("a, button, input, textarea")) return null;
  const root = target.closest('[data-trace="text"]');
  const caret = root && document.caretRangeFromPoint?.(x, y);
  if (!caret || !root.contains(caret.startContainer)) return null;
  const parent = caret.startContainer.parentElement;
  const scope = parent?.closest(".line, p, li, td, th, pre, h1, h2, h3, h4, h5, h6") ?? root;
  const flow = readTextFlow(root.contains(scope) ? scope : root);
  const at = flow.nodes.find(({ node }) => node === caret.startContainer);
  if (!at) return null;
  const pos = at.start + caret.startOffset;
  // とても長い行でも、近くだけを調べる。区切りの途中から読み始めて、パスの頭が欠けないようにする
  let from = Math.max(pos - NEARBY_CHARS, 0);
  if (from > 0) from += flow.text.slice(from, pos).search(/\s/) + 1;
  const link = findPathLinks(flow.text.slice(from, pos + NEARBY_CHARS)).find(
    (l) => from + l.start <= pos && pos <= from + l.end
  );
  if (!link) return null;
  const range = flowRange(flow, from + link.start, from + link.end);
  // 行の右の余白を指しても、一番近い文字の位置が返ってくる
  const hit = Array.from(range.getClientRects()).some(
    (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 2 && y <= r.bottom + 2
  );
  return hit ? { link, range } : null;
}

export function linkAtPoint(target: Element, x: number, y: number): PathLink | null {
  return linkRangeAtPoint(target, x, y)?.link ?? null;
}
