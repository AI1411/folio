import { useEffect, useLayoutEffect, useRef } from "react";
import { hasCommandKey } from "../lib/keyboard";
import { claimShortcut, MENU_SHORTCUT_EVENT } from "../lib/menuShortcuts";

/**
 * キーコンボの文字列形式: "cmd+key" | "cmd+shift+key" | "cmd+alt+key"
 * 例: "cmd+o", "cmd+w", "cmd+tab", "cmd+shift+tab", "cmd+1"
 *
 * "cmd" は metaKey (Mac) または ctrlKey (Windows/Linux) に、"ctrl" はどの OS でも ctrlKey に対応する。
 * "+" のキー自体は "cmd++" と書く。
 */
export type ShortcutKey = string;
export type ShortcutMap = Record<ShortcutKey, (e?: KeyboardEvent) => void>;

/** メニューの項目とは別の打ち方。どちらの経路で届いても同じ操作とみなす */
const MENU_COMBO: Record<string, ShortcutKey> = { "cmd+=": "cmd++" };

interface ParsedCombo {
  cmd: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

function parseCombo(combo: string): ParsedCombo {
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).toLowerCase().split("+");
  const cmd = parts.includes("cmd");
  const ctrl = parts.includes("ctrl");
  const shift = parts.includes("shift");
  const alt = parts.includes("alt");
  const key = plus ? "+" : parts[parts.length - 1];
  return { cmd, ctrl, shift, alt, key };
}

function matchesEvent(combo: ParsedCombo, e: KeyboardEvent): boolean {
  if (combo.ctrl ? !e.ctrlKey || e.metaKey : combo.cmd !== hasCommandKey(e)) return false;
  if (combo.shift !== e.shiftKey) return false;
  if (combo.alt !== e.altKey) return false;
  return e.key.toLowerCase() === combo.key;
}

/**
 * キーボードショートカットを登録する汎用フック。
 *
 * @param shortcuts キーコンボ文字列 → ハンドラ関数のマップ
 * @param enabled false のときはリスナーを登録しない（非アクティブタブ用）
 */
export function useShortcuts(shortcuts: ShortcutMap, enabled = true): void {
  const shortcutsRef = useRef(shortcuts);
  useLayoutEffect(() => {
    shortcutsRef.current = shortcuts;
  });

  useEffect(() => {
    if (!enabled) return;

    // 押されたときの最新のハンドラを使う (初回描画時のハンドラに固定しない)
    function handleKeyDown(e: KeyboardEvent) {
      for (const [combo, handler] of Object.entries(shortcutsRef.current)) {
        if (matchesEvent(parseCombo(combo), e)) {
          e.preventDefault();
          if (claimShortcut(MENU_COMBO[combo] ?? combo, "key")) handler(e);
          return;
        }
      }
    }
    function handleMenu(e: Event) {
      const combo = (e as CustomEvent<string>).detail;
      const handler = shortcutsRef.current[combo];
      if (handler && claimShortcut(combo, "menu")) handler();
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener(MENU_SHORTCUT_EVENT, handleMenu);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(MENU_SHORTCUT_EVENT, handleMenu);
    };
  }, [enabled]);
}
