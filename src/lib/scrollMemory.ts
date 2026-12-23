import type { ScrollPosition } from "../types";

/**
 * テキストと Markdown の読んでいた位置。スクロールのたびに変わり、表示には使わないので、
 * 再描画を起こすストアには置かない。
 */
const positions = new Map<string, ScrollPosition>();
const listeners = new Set<() => void>();

export function keepScroll(tabId: string, position: ScrollPosition): void {
  positions.set(tabId, position);
  listeners.forEach((f) => f());
}

export const keptScroll = (tabId: string): ScrollPosition | undefined => positions.get(tabId);

export function forgetScroll(tabId: string): void {
  positions.delete(tabId);
}

export function onScrollKept(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
