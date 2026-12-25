import { useState } from "react";
import { copyText } from "../../lib/clipboard";
import { pickPassage, type Passage } from "../../lib/passage";
import { pickNumberAt, pickSelectedNumber, type PickedNumber } from "../../lib/pickNumber";
import { isTableTab } from "../../stores/sqlStore";
import { useTabStore } from "../../stores/tabStore";
import { showError, showInfo } from "../../stores/toastStore";
import { useCommentStore } from "../../stores/commentStore";
import { useNumberTraceStore } from "../../stores/numberTraceStore";
import { ContextMenu } from "../ContextMenu";

/** 数字の出どころを探す。表を開いていなければ、その旨を知らせる */
export function traceFrom(picked: PickedNumber | null): void {
  if (!picked) {
    showInfo("出どころを探す数字を 1 つ選んでください");
  } else if (!useTabStore.getState().tabs.some(isTableTab)) {
    showInfo("元のデータの CSV か Excel も開いてください。開いている表の中から探します");
  } else {
    void useNumberTraceStore.getState().start(picked);
  }
}

/** 文書の中の数字や、選んだ文章を右クリックしたときのメニュー */
export function useNumberMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; picked: PickedNumber | null; passage: Passage | null; copy: string } | null>(null);

  const onContextMenu = (e: React.MouseEvent) => {
    if (e.defaultPrevented) return;
    const { tabs, activeTabId } = useTabStore.getState();
    const tab = tabs.find((t) => t.id === activeTabId);
    const format = tab?.format;
    if (format !== "pdf" && format !== "markdown" && format !== "text") return;
    // 入力欄では、ペーストなどのあるいつものメニューをそのまま出す
    if ((e.target as Element).closest("textarea, input")) return;
    const selected = window.getSelection()?.toString() ?? "";
    const picked = selected ? pickSelectedNumber() : pickNumberAt(e.clientX, e.clientY);
    const passage = pickPassage(tab);
    if (!picked && !passage) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, picked, passage, copy: selected || picked?.text || "" });
  };

  const numberMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      onClose={() => setMenu(null)}
      items={[
        ...(menu.passage
          ? [{ label: "コメントを付ける", onClick: () => useCommentStore.getState().startDraft(menu.passage!) }]
          : []),
        ...(menu.picked
          ? [{ label: `「${menu.picked.text}」の出どころを探す`, onClick: () => traceFrom(menu.picked) }]
          : []),
        {
          label: "コピー",
          onClick: () => {
            copyText(menu.copy).catch((err) => showError(`コピーできませんでした: ${String(err)}`));
          },
        },
      ]}
    />
  );
  return { onContextMenu, numberMenu };
}
