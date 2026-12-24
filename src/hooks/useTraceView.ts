import { useCallback, useEffect, type RefObject } from "react";
import {
  allMarks,
  placeCell,
  placeRanges,
  revealPlace,
  valueAtPoint,
  type Reveal,
  type TraceMarks,
} from "../lib/traceView";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore } from "../stores/tabStore";
import { showInfo } from "../stores/toastStore";
import { currentPlace, useTraceStore } from "../stores/traceStore";

const MATCH = "folio-trace";
const CURRENT = "folio-trace-current";
/** 読み込みや描画を待ちながら、移動をやり直す間隔と期限 (ミリ秒) */
const RETRY_MS = 100;
const GIVE_UP_MS = 30_000;

const NOTHING: TraceMarks = { ranges: [], cells: [] };

function setHighlight(name: string, { ranges, cells }: TraceMarks, priority: number): void {
  // 表とツリーは文字を選択できない (user-select: none) ため、WebKit では文字の範囲を塗ると
  // 近くの別の文字が塗られる。セルには属性を付けて、要素ごと塗る
  document.querySelectorAll(`[data-${name}]`).forEach((el) => {
    if (!cells.includes(el)) el.removeAttribute(`data-${name}`);
  });
  cells.forEach((el) => el.setAttribute(`data-${name}`, ""));
  // 本文の目印は CSS Custom Highlight で付ける。要素を足さないので、検索の目印や React の描画とぶつからない
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  const highlight = new Highlight();
  ranges.forEach((r) => highlight.add(r));
  highlight.priority = priority;
  CSS.highlights.set(name, highlight);
}

/** 表示中のタブで、追っている値を光らせる。戻り値は、押された値を追い始めるハンドラ */
export function useTraceView(areaRef: RefObject<HTMLElement | null>): (e: React.MouseEvent) => void {
  const value = useTraceStore((s) => s.value);
  const jumpSeq = useTraceStore((s) => s.jumpSeq);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const place = useTraceStore((s) => (activeTabId ? currentPlace(s, activeTabId) : null));

  // ── すべての一致 ──
  useEffect(() => {
    const root = areaRef.current?.querySelector(`[data-tab-view="${activeTabId}"]`);
    if (!root || value === null) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      setHighlight(MATCH, allMarks(root, value), 0);
    };
    paint();
    // スクロールで入れ替わる行や、後から描かれるページも光らせる
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      setHighlight(MATCH, NOTHING, 0);
    };
  }, [areaRef, activeTabId, value]);

  // ── 今指している箇所 ──
  useEffect(() => {
    const root = areaRef.current?.querySelector(`[data-tab-view="${activeTabId}"]`);
    const tab = useTabStore.getState().tabs.find((t) => t.id === activeTabId);
    if (!root || !tab || value === null || !place) return;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reveal: Reveal = { startedAt: performance.now(), pagedAt: null };
    const paint = () => {
      frame = 0;
      clearTimeout(timer);
      if (place.kind === "cell") {
        // 移動は、行の読み込みや並べ替えを知っているビューアが自分で行う
        const cell = placeCell(root, tab, place);
        setHighlight(CURRENT, { ranges: [], cells: cell ? [cell] : [] }, 1);
        return;
      }
      const ranges = placeRanges(root, tab, place, value);
      setHighlight(CURRENT, { ranges, cells: [] }, 1);
      if (!useTraceStore.getState().jumping) return;
      const { done, message } = revealPlace(root, tab, place, ranges, reveal);
      if (done || performance.now() - reveal.startedAt > GIVE_UP_MS) {
        useTraceStore.getState().finishJump();
      } else timer = setTimeout(paint, RETRY_MS);
      if (message) showInfo(message);
    };
    paint();
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["data-trace-pos", "data-trace-lines"],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      setHighlight(CURRENT, NOTHING, 1);
    };
  }, [areaRef, activeTabId, value, place, jumpSeq]);

  return useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.detail > 1) return;
    if (!useSettingsStore.getState().traceOnClick) return;
    // 文字をドラッグで選んだときや、リンクを押したときは、そちらの操作を優先する
    if (window.getSelection()?.isCollapsed === false) return;
    const target = e.target as Element;
    if (target.closest("a, button, input, textarea")) return;
    const { tabs, activeTabId: tabId } = useTabStore.getState();
    const tab = tabs.find((t) => t.id === tabId);
    const found = tab && valueAtPoint(target, e.clientX, e.clientY, tab);
    if (found) useTraceStore.getState().start(found.value, { tabId: tab.id, place: found.place });
  }, []);
}
