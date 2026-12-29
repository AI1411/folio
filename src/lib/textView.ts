import type { MinLevel } from "./logLines";

/** テキストの表示のしかた */
export interface TextView {
  wrap: boolean;
  pretty: boolean;
  minLevel: MinLevel;
}

/** 次に開いたときに戻すための控え。表示中の値はビューアが持つので、再描画を起こすストアには置かない */
const views = new Map<string, TextView>();
const listeners = new Set<() => void>();

export function keepTextView(tabId: string, view: TextView): void {
  views.set(tabId, view);
  listeners.forEach((f) => f());
}

export const keptTextView = (tabId: string): TextView | undefined => views.get(tabId);

export function forgetTextView(tabId: string): void {
  views.delete(tabId);
}

export function onTextViewKept(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
