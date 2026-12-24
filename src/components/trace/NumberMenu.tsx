import { useState } from "react";
import { copyText } from "../../lib/clipboard";
import { pickNumberAt, pickSelectedNumber, type PickedNumber } from "../../lib/pickNumber";
import { isTableTab } from "../../stores/sqlStore";
import { useTabStore } from "../../stores/tabStore";
import { showError, showInfo } from "../../stores/toastStore";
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

/** 文書の中の数字を右クリックしたときのメニュー */
export function useNumberMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; picked: PickedNumber; copy: string } | null>(null);

  const onContextMenu = (e: React.MouseEvent) => {
    if (e.defaultPrevented) return;
    const { tabs, activeTabId } = useTabStore.getState();
    const format = tabs.find((t) => t.id === activeTabId)?.format;
    if (format !== "pdf" && format !== "markdown" && format !== "text") return;
    // 数字でなければ、いつものメニューをそのまま出す
    const selected = window.getSelection()?.toString() ?? "";
    const picked = selected ? pickSelectedNumber() : pickNumberAt(e.clientX, e.clientY);
    if (!picked) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, picked, copy: selected || picked.text });
  };

  const numberMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      onClose={() => setMenu(null)}
      items={[
        { label: `「${menu.picked.text}」の出どころを探す`, onClick: () => traceFrom(menu.picked) },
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
