import { pickBaseFile } from "../../lib/diffCommands";
import { isComparable, useDiffStore } from "../../stores/diffStore";
import { useTabStore } from "../../stores/tabStore";
import { showError } from "../../stores/toastStore";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";

/** 表示中のファイルを何と比べるかを選ぶメニュー */
export function DiffMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const tabs = useTabStore((s) => s.tabs);
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const shown = useDiffStore((s) => (tab ? s.bases[tab.id] !== undefined : false));
  if (!isComparable(tab)) return null;
  const { show, close } = useDiffStore.getState();

  const pick = async () => {
    try {
      const path = await pickBaseFile();
      if (path) show(tab.id, { kind: "file", path });
    } catch (e) {
      showError(`ファイルを選べませんでした: ${String(e)}`);
    }
  };
  const others = tabs.filter((t) => t.id !== tab.id && isComparable(t));
  const items: ContextMenuItem[] = [
    { label: "前回のコミットと比べる (⇧⌘D)", onClick: () => show(tab.id, { kind: "commit" }) },
    ...others.map((t) => ({
      label: `「${t.title}」と比べる`,
      onClick: () => show(tab.id, { kind: "file", path: t.filePath }),
    })),
    { label: "ファイルを選んで比べる…", onClick: () => void pick() },
    ...(shown
      ? [{ label: "", onClick: () => {}, separator: true }, { label: "差分を閉じる", onClick: () => close(tab.id) }]
      : []),
  ];
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />;
}
