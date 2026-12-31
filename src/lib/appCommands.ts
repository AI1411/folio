/** 名前で呼び出せる機能 */
export interface AppCommand {
  label: string;
  /** 名前のほかに、これらの言葉でも見つかる */
  words?: string;
  /** useShortcuts に登録したキー。run が無ければ、このキーと同じ動きをする */
  combo?: string;
  run?: () => void;
}

export const SHORTCUT_COMMANDS: AppCommand[] = [
  { label: "ファイルを開く", words: "open file", combo: "cmd+o" },
  { label: "フォルダを開く", words: "open folder", combo: "cmd+shift+o" },
  { label: "名前でファイルを開く", words: "quick open", combo: "cmd+p" },
  { label: "タブを閉じる", words: "close tab", combo: "cmd+w" },
  { label: "閉じたタブを開き直す", words: "reopen tab 復元", combo: "cmd+shift+t" },
  { label: "前の場所へ戻る", words: "back", combo: "cmd+[" },
  { label: "次の場所へ進む", words: "forward", combo: "cmd+]" },
  { label: "検索", words: "find search", combo: "cmd+f" },
  { label: "フォルダ内を検索", words: "find search grep", combo: "cmd+shift+f" },
  { label: "前回のコミットとの差分", words: "diff git 比較", combo: "cmd+shift+d" },
  { label: "変更の一覧", words: "review git changes レビュー コミット branch ブランチ", combo: "cmd+shift+r" },
  { label: "次の変更ファイル", words: "review next レビュー", combo: "cmd+alt+arrowdown" },
  { label: "前の変更ファイル", words: "review previous レビュー", combo: "cmd+alt+arrowup" },
  { label: "変更ファイルを確認済みにして次へ", words: "review done レビュー", combo: "cmd+alt+enter" },
  { label: "表への SQL", words: "query クエリ 集計", combo: "cmd+shift+e" },
  { label: "選んだ数字の出どころを探す", words: "trace 逆引き 集計", combo: "cmd+shift+l" },
  { label: "選んだ文章にコメントを付ける", words: "comment 一覧", combo: "cmd+shift+m" },
  { label: "サイドバーを開閉", words: "sidebar", combo: "cmd+b" },
  { label: "拡大", words: "zoom in", combo: "cmd++" },
  { label: "縮小", words: "zoom out", combo: "cmd+-" },
  { label: "元の大きさ", words: "zoom reset 100%", combo: "cmd+0" },
  { label: "設定", words: "settings preferences", combo: "cmd+," },
];

const SYMBOLS: Record<string, string> = { cmd: "⌘", shift: "⇧", ctrl: "⌃", alt: "⌥" };

/** "cmd+shift+d" を "⇧⌘D" にする */
export function comboLabel(combo: string): string {
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).split("+");
  const name = plus ? "+" : parts.pop()!;
  const key = { arrowup: "↑", arrowdown: "↓", enter: "↩" }[name] ?? name;
  const modifiers = ["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map((m) => SYMBOLS[m]);
  return `${modifiers.join("")}${key.toUpperCase()}`;
}

/** 入力が機能の呼び出し (先頭が >) なら、その後ろの文字。違えば null。日本語入力の ＞ も受ける */
export function commandQuery(input: string): string | null {
  return /^\s*[>＞](.*)$/.exec(input)?.[1].trim() ?? null;
}

/** 空白で区切った語をすべて含む機能を返す。名前に含むものを先に並べる */
export function findCommands(commands: AppCommand[], query: string): AppCommand[] {
  const words = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const inName = (c: AppCommand) => words.every((w) => c.label.toLowerCase().includes(w));
  const found = commands.filter((c) => {
    const text = `${c.label} ${c.words ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return [...found.filter(inName), ...found.filter((c) => !inName(c))];
}
