/** これより長い文字は、探す言葉ではなく文章として選んだものとみなす */
const MAX_CHARS = 200;

/** 検索欄に入れる、選択中の文字。1 行に収まらないものや、入力欄の中で選んだものは使わない */
export function selectedText(): string | null {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement) return null;
  const text =
    el instanceof HTMLTextAreaElement
      ? el.value.slice(el.selectionStart, el.selectionEnd)
      : (window.getSelection()?.toString() ?? "");
  const word = text.trim();
  return word !== "" && word.length <= MAX_CHARS && !/[\r\n]/.test(word) ? word : null;
}

/** 正規表現で検索しているときも、選んだとおりの文字を探すようにする */
export const asQuery = (text: string, useRegex: boolean) =>
  useRegex ? text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : text;
