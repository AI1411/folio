import { useEffect, type RefObject } from "react";
import { isUnresolved } from "../lib/comments";
import { linesOf } from "../lib/unreadBlocks";
import { useCommentStore } from "../stores/commentStore";
import { useTabStore } from "../stores/tabStore";

const ATTR = "data-commented";

/** コメントを付けた行を示す要素 */
function commentedElements(root: Element, spans: { from: number; to: number }[]): Set<Element> {
  const found = new Set<Element>();
  const lines = root.querySelectorAll(".text-viewer[data-trace-lines] .line");
  for (const { from, to } of spans) {
    for (let i = from - 1; i < Math.min(to, lines.length); i++) found.add(lines[i]);
  }
  for (const block of root.querySelectorAll(".markdown-body [data-lines]")) {
    const range = linesOf(block);
    if (!range) continue;
    // 入れ子の項目に付けたコメントで、親の項目まで塗らない
    const nested = block.querySelector("[data-lines]");
    const end = (nested && linesOf(nested)?.[0]) || range[1];
    if (spans.some(({ from, to }) => range[0] < to && from <= end)) found.add(block);
  }
  return found;
}

/** 表示中のタブで、コメントを付けた行に色を付ける */
export function useCommentMarks(areaRef: RefObject<HTMLElement | null>): void {
  const comments = useCommentStore((s) => s.comments);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const reloads = useTabStore((s) => s.tabs.map((t) => `${t.id} ${t.reloadCount}`).join("\n"));

  useEffect(() => {
    void useCommentStore.getState().refresh();
  }, [reloads]);

  useEffect(() => {
    const root = areaRef.current?.querySelector(`[data-tab-view="${activeTabId}"]`);
    const path = useTabStore.getState().tabs.find((t) => t.id === activeTabId)?.filePath;
    if (!root) return;
    const spans = comments.filter(isUnresolved).flatMap(({ filePath, place, stale }) =>
      filePath === path && place.kind === "lines" && !stale ? [place] : []
    );
    if (spans.length === 0) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const wanted = commentedElements(root, spans);
      root.querySelectorAll(`[${ATTR}]`).forEach((el) => {
        if (!wanted.has(el)) el.removeAttribute(ATTR);
      });
      wanted.forEach((el) => el.setAttribute(ATTR, ""));
    };
    paint();
    // 色付けや読み直しで本文が作り直されたら、付け直す
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.querySelectorAll(`[${ATTR}]`).forEach((el) => el.removeAttribute(ATTR));
    };
  }, [areaRef, activeTabId, comments]);
}
