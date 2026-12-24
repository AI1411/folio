import { useSearchStore } from "../stores/searchStore";
import { showInfo } from "../stores/toastStore";
import type { HitPlace } from "../types";

/** フォルダ内検索の結果や、行番号の指定で開いた場所。このファイル宛てで、種類が合うときだけ返す */
export function jumpPlace<K extends HitPlace["kind"]>(
  filePath: string,
  kind: K
): Extract<HitPlace, { kind: K }> | null {
  const jump = useSearchStore.getState().jump;
  if (jump?.filePath !== filePath || jump.place.kind !== kind) return null;
  return jump.place as Extract<HitPlace, { kind: K }>;
}

let notifiedSeq = 0;

/** 移動先を表示できない理由を知らせる。ビューアは描画のたびに探し直すので、1 回の移動につき 1 度だけ出す */
export function notifyJumpMissed(message: string): void {
  const { jumpSeq } = useSearchStore.getState();
  if (notifiedSeq === jumpSeq) return;
  notifiedSeq = jumpSeq;
  showInfo(message);
}

// Markdown の記号や空白、改行は、ソースと表示で違うので比べない
const strip = (s: string) => s.replace(/[\s*_`~#>|\\[\]()!-]/g, "");
const CONTEXT_CHARS = 40;

function commonPrefix(a: string, b: string): number {
  const max = Math.min(a.length, b.length, CONTEXT_CHARS);
  let n = 0;
  while (n < max && a[n] === b[n]) n++;
  return n;
}

const reverse = (s: string) => Array.from(s).reverse().join("");

/** 一致した箇所の前後の文字 (前は、近い順になるよう逆向き) */
function markContext(mark: HTMLElement | Range, root: Element): { before: string; after: string } {
  const found = mark instanceof Range ? mark : document.createRange();
  if (mark instanceof HTMLElement) found.selectNode(mark);
  const inner = mark instanceof Range ? mark.startContainer.parentElement : mark;
  const block =
    inner?.closest(".line, p, li, tr, h1, h2, h3, h4, h5, h6, dt, dd, pre, blockquote") ?? root;
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(found.startContainer, found.startOffset);
  const before = range.toString();
  range.selectNodeContents(block);
  range.setStart(found.endContainer, found.endOffset);
  return { before: reverse(strip(before)), after: strip(range.toString()) };
}

/**
 * Markdown のソースの行に当たる、プレビュー上の一致箇所の番号を返す。
 * 描画後の HTML には行番号が残らないので、前後の文字が最も長く揃うものを選ぶ。
 * リンク先の URL のようにプレビューに出ない箇所なら -1。
 */
export function findMarkForLine(
  marks: (HTMLElement | Range)[],
  root: Element,
  source: string,
  line: number,
  regex: RegExp | null
): number {
  const lines = source.split("\n");
  const text = lines[line] ?? "";
  const found = regex?.exec(text);
  if (!found || marks.length === 0) return -1;
  const before = reverse(strip(text.slice(0, found.index)));
  const after = strip(text.slice(found.index + found[0].length));

  let best = -1;
  let tied: number[] = [];
  marks.forEach((mark, i) => {
    const context = markContext(mark, root);
    const score = commonPrefix(before, context.before) + commonPrefix(after, context.after);
    if (score > best) {
      best = score;
      tied = [i];
    } else if (score === best) {
      tied.push(i);
    }
  });
  if (best === 0 && before + after !== "") return -1;
  // 同じ内容の行が複数あるときは、上から何番目の行かで選ぶ
  const nth = lines.slice(0, line).filter((l) => strip(l) === strip(text)).length;
  return tied[Math.min(nth, tied.length - 1)];
}
