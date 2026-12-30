import { useState } from "react";
import { valueItems } from "../../lib/valueItems";
import { decodableAt } from "../../lib/decodeValue";
import { copyRedacted } from "../../lib/copyRedacted";
import { copyText } from "../../lib/clipboard";
import { pickPassage, type Passage } from "../../lib/passage";
import { linkAtPoint, type PathLink } from "../../lib/pathLinks";
import { pickNumberAt, pickSelectedNumber, type PickedNumber } from "../../lib/pickNumber";
import { isTableTab } from "../../stores/sqlStore";
import { useTabStore } from "../../stores/tabStore";
import { showError, showInfo } from "../../stores/toastStore";
import { useCommentStore } from "../../stores/commentStore";
import { useNumberTraceStore } from "../../stores/numberTraceStore";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";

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

const linkLabel = ({ text }: PathLink) => (text.length > 48 ? `…${text.slice(-48)}` : text);

/** 文書の中の数字や、選んだ文章を右クリックしたときのメニュー */
export function useNumberMenu(openLink: (link: PathLink) => void) {
  const [menu, setMenu] = useState<{ x: number; y: number; picked: PickedNumber | null; passage: Passage | null; link: PathLink | null; copy: string; selected: string; values: ContextMenuItem[] } | null>(null);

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
    const link = selected ? null : linkAtPoint(e.target as Element, e.clientX, e.clientY);
    const value = selected || (link ? "" : (decodableAt(e.clientX, e.clientY) ?? ""));
    const values = valueItems(value);
    if (!picked && !passage && !link && values.length === 0 && !selected.trim()) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, picked, passage, link, copy: selected || link?.text || picked?.text || value, selected, values });
  };

  const numberMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      onClose={() => setMenu(null)}
      items={[
        ...(menu.link
          ? [{ label: `「${linkLabel(menu.link)}」を開く`, onClick: () => openLink(menu.link!) }]
          : []),
        ...(menu.passage
          ? [{ label: "コメントを付ける", onClick: () => useCommentStore.getState().startDraft(menu.passage!) }]
          : []),
        ...menu.values,
        ...(menu.picked
          ? [{ label: `「${menu.picked.text}」の出どころを探す`, onClick: () => traceFrom(menu.picked) }]
          : []),
        {
          label: "コピー",
          onClick: () => {
            copyText(menu.copy).catch((err) => showError(`コピーできませんでした: ${String(err)}`));
          },
        },
        ...(menu.selected.trim()
          ? [{ label: "伏せてコピー", onClick: () => void copyRedacted((r) => r.text(menu.selected)) }]
          : []),
      ]}
    />
  );
  return { onContextMenu, numberMenu };
}
