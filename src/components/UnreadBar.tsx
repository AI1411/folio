import { useEffect, useMemo, useRef } from "react";
import { changedPlaces, viewportOf } from "../lib/readMarks";
import { useReadMarksStore } from "../stores/readMarksStore";

const TICK_MS = 500;
/** この間操作が無ければ、席を外しているとみなして読んだことにしない */
const AWAY_MS = 30_000;

/** 画面に出ている変化を読み終えるまでの時間。変化が多いほど長くとる */
export const readingTime = (lines: number) => Math.min(3000 + 300 * (lines - 1), 10_000);

let lastInputAt = Date.now();
for (const type of ["pointermove", "pointerdown", "wheel", "keydown"]) {
  window.addEventListener(type, () => (lastInputAt = Date.now()), { capture: true, passive: true });
}

const isReading = () =>
  document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastInputAt < AWAY_MS;

/** 画面に出したまま読む時間がたった変化を、読み終えたことにする */
function useReadByLooking(tabId: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const seen = new Map<number, { id: unknown; ms: number }>();
    const timer = setInterval(() => {
      const viewport = viewportOf(tabId);
      if (!viewport || !isReading()) return;
      const visible = viewport.visible();
      const onScreen = new Set(visible);
      for (const position of seen.keys()) if (!onScreen.has(position)) seen.delete(position);
      const enough = readingTime(visible.length);
      const done: number[] = [];
      for (const position of visible) {
        const id = viewport.idOf(position);
        const before = seen.get(position);
        const ms = (before && before.id === id ? before.ms : 0) + TICK_MS;
        seen.set(position, { id, ms });
        if (ms >= enough) done.push(position);
      }
      void useReadMarksStore.getState().read(tabId, done);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [tabId, enabled]);
}

/** 前回読んだ後に変わった場所の数と、そこへの移動。変化が無ければ何も出さない */
export function UnreadBar({ tabId, isActive }: { tabId: string; isActive: boolean }) {
  const marks = useReadMarksStore((s) => s.tabs[tabId]);
  const places = useMemo(() => (marks ? changedPlaces(marks) : []), [marks]);
  const lastRef = useRef(-1);
  useReadByLooking(tabId, isActive && places.length > 0);

  if (places.length === 0) return null;

  const go = (step: 1 | -1) => {
    const next =
      step === 1
        ? (places.find((p) => p > lastRef.current) ?? places[0])
        : (places.filter((p) => p < lastRef.current).pop() ?? places[places.length - 1]);
    lastRef.current = next;
    viewportOf(tabId)?.reveal(next);
  };

  const button = "h-6 px-1.5 rounded hover:bg-[var(--bg-hover)]";
  return (
    <div
      role="status"
      className="absolute right-5 bottom-16 z-20 flex items-center gap-1 pl-3 pr-1.5 h-8 rounded-full text-xs shadow-lg"
      style={{ backgroundColor: "var(--menu-bg)", color: "var(--text-primary)", border: "1px solid var(--border)" }}
    >
      <span className="mr-1">
        <span aria-hidden className="inline-block w-2 h-2 mr-1.5 rounded-full" style={{ backgroundColor: "var(--unread)" }} />
        前回から {places.length.toLocaleString()} か所変更
      </span>
      <button className={button} aria-label="前の変更へ" title="前の変更へ" onClick={() => go(-1)}>↑</button>
      <button className={button} aria-label="次の変更へ" title="次の変更へ" onClick={() => go(1)}>↓</button>
      <button className={button} onClick={() => void useReadMarksStore.getState().readAll(tabId)}>すべて既読</button>
    </div>
  );
}
