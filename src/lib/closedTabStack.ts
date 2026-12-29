import type { Tab } from "../stores/tabStore";
import { saveTab, type SavedTab } from "./tabSnapshot";

const MAX_CLOSED = 30;

interface ClosedTab {
  saved: SavedTab;
  /** 閉じる前に、左から何番目にあったか */
  index: number;
}

const stack: ClosedTab[] = [];

/** 閉じるタブを控える。ビューアの状態を片付ける前に呼ぶ */
export function rememberClosed(tabs: Tab[], closing: Tab[]): void {
  // 後から控えたものほど先に開き直す。左のタブから戻すと、元の番号がそのまま使える
  for (const tab of [...closing].reverse()) {
    // 標準入力を保存したファイルは、次に開くときには消えていることがある
    if (tab.temporary) continue;
    stack.push({ saved: saveTab(tab), index: tabs.indexOf(tab) });
  }
  stack.splice(0, stack.length - MAX_CLOSED);
}

/** 最後に閉じたものを取り出す。もう開いているファイルは飛ばす */
export function takeClosed(isOpen: (path: string) => boolean): ClosedTab | null {
  for (let closed = stack.pop(); closed; closed = stack.pop()) {
    if (!isOpen(closed.saved.path)) return closed;
  }
  return null;
}
