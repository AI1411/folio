import { TEXT_EXTENSIONS } from "./textFormats";

export interface Candidate {
  path: string;
  /** 照合と表示に使う名前。フォルダの中なら相対パス */
  label: string;
  lower: string;
  /** label の中で、ファイル名が始まる位置 */
  nameStart: number;
  /** 同じくらい一致したときに上へ出す */
  recent: boolean;
}

export interface QuickMatch {
  candidate: Candidate;
  /** 一致した文字の、label の中での位置 (昇順) */
  positions: number[];
}

export function makeCandidate(path: string, label: string, recent = false): Candidate {
  // macOS は濁点などを別の文字に分けて返すことがあり、そのままでは入力した文字と一致しない
  const normalized = label.normalize("NFC");
  const lower = normalized.toLowerCase();
  return {
    path,
    label: normalized,
    // 小文字にすると長さが変わる文字があると、位置がずれて強調する文字を誤る
    lower: lower.length === normalized.length ? lower : normalized,
    nameStart: normalized.lastIndexOf("/") + 1,
    recent,
  };
}

export interface QuickQuery {
  text: string;
  /** 0 始まり。指定がなければ null */
  line: number | null;
}

/** `src/main.rs:120` や、コンパイラの出力にある `src/main.rs:120:8` を、名前と行番号に分ける */
export function parseQuickQuery(input: string, root?: string | null): QuickQuery {
  const [, name, digits] = /^(.*?)(?::(\d*))?(?::\d*)?$/.exec(input.trim())!;
  let text = name.replace(/^\.\//, "");
  if (root && text.startsWith(`${root}/`)) text = text.slice(root.length + 1);
  const line = Number(digits ?? 0);
  return { text, line: line > 0 ? line - 1 : null };
}

const TABLE_WITH_ROWS = ["csv", "tsv", "parquet", "xlsx"];

/** 行番号を指定して移れる形式か。表では、左端に出ている行番号で数える */
export function canGoToLine(path: string): boolean {
  return supportsLine(path) || TABLE_WITH_ROWS.includes(path.split(".").pop()?.toLowerCase() ?? "");
}

/** 文章として行を数えられる形式か */
export function supportsLine(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext === "md" || ext === "markdown" || TEXT_EXTENSIONS.some((e) => e === ext);
}

const range = (start: number, length: number) => Array.from({ length }, (_, i) => start + i);

/** 単語の先頭か。`_` や `.` の後と、`fooBar` の B のような大文字を先頭とみなす */
function isWordStart(label: string, i: number): boolean {
  if (i === 0 || !/[\p{L}\p{N}]/u.test(label[i - 1])) return true;
  return /\p{Lu}/u.test(label[i]) && !/\p{Lu}/u.test(label[i - 1]);
}

/** 語の文字が、間を空けてもこの順に並んでいれば、その位置を返す */
function subsequence(text: string, word: string, from: number): number[] | null {
  let at = from;
  for (const ch of word) {
    const found = text.indexOf(ch, at);
    if (found < 0) return null;
    at = found + ch.length;
  }
  // 見つかった終わりから逆にたどると、最も詰まった並びになる
  const positions: number[] = [];
  let end = at;
  for (let i = word.length - 1; i >= 0; i--) {
    end = text.lastIndexOf(word[i], end - 1);
    positions.unshift(end);
  }
  return positions;
}

interface WordMatch {
  score: number;
  positions: number[];
}

/** 名前の先頭、名前の途中、フォルダ名、飛び飛びの順に高い点を付ける */
function matchWord({ label, lower, nameStart }: Candidate, word: string): WordMatch | null {
  if (!word.includes("/")) {
    let best: WordMatch | null = null;
    for (let i = lower.indexOf(word, nameStart); i >= 0; i = lower.indexOf(word, i + 1)) {
      const score = i === nameStart ? 900 : isWordStart(label, i) ? 800 : 700;
      if (!best || score > best.score) best = { score, positions: range(i, word.length) };
    }
    if (best) return best;
  }
  const inPath = lower.lastIndexOf(word);
  if (inPath >= 0) {
    return { score: isWordStart(label, inPath) ? 600 : 500, positions: range(inPath, word.length) };
  }
  const inName = subsequence(lower, word, nameStart);
  const positions = inName ?? subsequence(lower, word, 0);
  if (!positions) return null;
  const span = positions[positions.length - 1] - positions[0] + 1;
  const starts = positions.filter((i) => isWordStart(label, i)).length;
  return { score: (inName ? 300 : 100) + starts * 10 - Math.min(span, 90), positions };
}

/** 空白で区切った語をすべて含む候補を、よく一致する順に返す。入力がなければ元の順のまま返す */
export function rankCandidates(candidates: Candidate[], query: string, limit: number): QuickMatch[] {
  const words = query.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return candidates.slice(0, limit).map((candidate) => ({ candidate, positions: [] }));
  }
  const found: Array<QuickMatch & { score: number }> = [];
  for (const candidate of candidates) {
    let score = 0;
    const positions = new Set<number>();
    const matched = words.every((word) => {
      const match = matchWord(candidate, word);
      match?.positions.forEach((p) => positions.add(p));
      score += match?.score ?? 0;
      return match !== null;
    });
    if (matched) found.push({ candidate, score, positions: [...positions].sort((a, b) => a - b) });
  }
  found.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.candidate.recent) - Number(a.candidate.recent) ||
      a.candidate.label.length - b.candidate.label.length
  );
  return found.slice(0, limit);
}
