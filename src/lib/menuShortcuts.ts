/** メニューで選ばれたキーの組み合わせを useShortcuts に伝えるイベント */
export const MENU_SHORTCUT_EVENT = "folio:menu-shortcut";

const DUPLICATE_MS = 300;
type Source = "key" | "menu";
let last: { combo: string; source: Source; at: number } | null = null;

/**
 * 1 回のキー操作が、画面への keydown とメニューのショートカットの両方で届くことがある。
 * 開閉を切り替える操作が打ち消し合わないよう、もう一方の経路で済んだものは実行しない。
 */
export function claimShortcut(combo: string, source: Source): boolean {
  const now = Date.now();
  if (last && last.combo === combo && last.source !== source && now - last.at < DUPLICATE_MS) return false;
  last = { combo, source, at: now };
  return true;
}

export function dispatchMenuShortcut(combo: string): void {
  window.dispatchEvent(new CustomEvent<string>(MENU_SHORTCUT_EVENT, { detail: combo }));
}
