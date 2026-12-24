/** ID に使われる文字。日本語の文に埋まった ID も切り出せるよう、英数字と _ だけにする */
const WORD = "[A-Za-z0-9_]";

const EMAIL = String.raw`[A-Za-z0-9_.+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+`;
const IPV4 = String.raw`\d{1,3}(?:\.\d{1,3}){3}(?![\d.])`;
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!${WORD})|\d+\.\d+(?!${WORD})`;
const TOKEN = `(?<email>${EMAIL})|(?<ip>${IPV4})|(?<number>${NUMBER})|(?<word>${WORD}+(?:-${WORD}+)*)`;

const DATE = /^(?:\d{4}-\d{2}(?:-\d{2}(?:T\d*)?)?|\d{1,2}-\d{1,2}(?:-\d{2,4})?)$/;
const WITH_UNIT = /^\d+(?:ms|us|ns|s|m|h|d|kb|mb|gb|tb|kib|mib|gib|b|k|px|pt|em|rem|x|th|st|nd|rd)$/i;
const YEAR = /^(?:19|20)\d{2}$/;

/** 注文番号や UUID のように、1 件を指していそうな文字か。日付、年、単位の付いた量は除く */
function isIdLike(word: string): boolean {
  if (DATE.test(word) || WITH_UNIT.test(word)) return false;
  if (/^\d+$/.test(word)) return word.length >= 4 && !YEAR.test(word);
  return word.length >= 3 && word.replace(/\D/g, "").length >= 2;
}

export interface FoundValue {
  value: string;
  start: number;
  end: number;
}

/** 文字の中から、ID、メールアドレス、IP アドレスを前から順に取り出す */
export function idValues(text: string): FoundValue[] {
  const found: FoundValue[] = [];
  for (const m of text.matchAll(new RegExp(TOKEN, "g"))) {
    const { email, ip, word } = m.groups ?? {};
    if (!email && !ip && !(word && isIdLike(word))) continue;
    // 1042.50.7 の 1042 のように、別の値の一部でしかないものは除く
    const regex = valueRegex(m[0]);
    regex.lastIndex = m.index;
    if (regex.exec(text)?.index !== m.index) continue;
    found.push({ value: m[0], start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/**
 * 値が、別の値の一部としてではなく、まるごと現れる箇所に当たる正規表現。
 * Rust の WholeValue (search_commands.rs) と同じ規則にする
 * (src-tauri/tests/fixtures/value-cases.json で両方を検査する)。
 */
export function valueRegex(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?<!${WORD}|${WORD}-|\\d\\.)${escaped}(?!${WORD}|-${WORD}|\\.\\d)`,
    "g"
  );
}
