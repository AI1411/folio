import { useTabStore } from "../stores/tabStore";
import { showError, showInfo } from "../stores/toastStore";
import { errorMessage } from "./errorUtils";
import { openFile } from "./fileCommands";
import { takeClosed } from "./closedTabStack";
import { seedTab, type SavedTab } from "./tabSnapshot";

export const newTabId = () => `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** 保存した位置と見せ方でファイルを開き、そのタブを表示する。index を省くと右端に置く */
export async function openSavedTab(saved: SavedTab, index?: number): Promise<string> {
  const info = await openFile(saved.path);
  const { tabs, addTab, reorderTabs, setActiveTab } = useTabStore.getState();
  // 待つ間に開かれていたら、それを表示する
  const existing = tabs.find((t) => t.filePath === info.path);
  if (existing) {
    setActiveTab(existing.id);
    return existing.id;
  }
  const id = newTabId();
  seedTab(id, info.format, saved);
  addTab({ id, title: info.name, filePath: info.path, format: info.format, isDirty: false, reloadCount: 0 });
  if (index !== undefined) reorderTabs(id, index);
  setActiveTab(id);
  return id;
}

/** 最後に閉じたタブを、元の位置に開き直す */
export async function reopenClosedTab(): Promise<void> {
  const closed = takeClosed((path) => useTabStore.getState().tabs.some((t) => t.filePath === path));
  if (!closed) {
    showInfo("開き直せるタブはありません");
    return;
  }
  try {
    await openSavedTab(closed.saved, closed.index);
  } catch (e) {
    showError(`ファイルを開けませんでした: ${errorMessage(e)}`);
  }
}
