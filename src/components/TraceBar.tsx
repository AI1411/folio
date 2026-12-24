import { useEffect } from "react";
import { isImeKey } from "../lib/keyboard";
import { forgetClosedPdfs, isTraceable, traceTabs } from "../lib/traceSearch";
import { useTabStore } from "../stores/tabStore";
import { traceSpots, useTraceStore } from "../stores/traceStore";
import { FileTypeIcon } from "./FileTypeIcon";

/** 追っている値と、それが見つかったファイル */
export function TraceBar() {
  const value = useTraceStore((s) => s.value);
  const files = useTraceStore((s) => s.files);
  const current = useTraceStore((s) => s.current);
  const tabs = useTabStore((s) => s.tabs);
  const { step, goTo, close } = useTraceStore.getState();

  // 途中でタブを開いたり、ファイルが読み直されたりしたら、その分だけ調べる
  const tabsKey = tabs.map((t) => `${t.id}:${t.reloadCount}`).join("\n");
  useEffect(() => {
    if (value === null) return;
    const open = useTabStore.getState().tabs;
    forgetClosedPdfs(open.map((t) => t.id));
    const { files: known, setFile } = useTraceStore.getState();
    const stale = open.filter((t) => isTraceable(t) && known[t.id]?.reloadCount !== t.reloadCount);
    const controller = new AbortController();
    void traceTabs(stale, value, controller.signal, setFile);
    return () => controller.abort();
  }, [value, tabsKey]);

  useEffect(() => {
    if (value === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isImeKey(e)) return;
      // 入力欄やダイアログ、メニューを閉じるための Esc では消さない
      if ((e.target as Element | null)?.matches?.("input, textarea")) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [value, close]);

  if (value === null) return null;

  const spots = traceSpots(files, tabs.map((t) => t.id));
  // 数字だけの値は、金額や件数のこともある。ほかに同じ値が無ければ、読む邪魔にならないよう何も出さない
  if (/^\d+$/.test(value) && spots.length < 2) return null;
  const at = spots.findIndex((s) => s.tabId === current?.tabId && s.index === current.index);
  const targets = tabs.filter(isTraceable);
  const searching = targets.some((t) => files[t.id]?.reloadCount !== t.reloadCount);
  const found = targets.filter((t) => files[t.id]?.places.length);
  const failed = targets.filter((t) => files[t.id]?.error);
  const truncated = found.some((t) => files[t.id].truncated);
  const muted = { color: "var(--text-secondary)" };

  return (
    <div
      role="region"
      aria-label="同じ値"
      className="flex items-center gap-2 px-3 h-9 shrink-0 text-xs"
      style={{ backgroundColor: "var(--toolbar-bg)", borderTop: "1px solid var(--border)" }}
    >
      <span className="trace-value truncate max-w-[16rem] shrink-0" title={value}>
        {value}
      </span>
      <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
        {found.map((tab) => {
          const { places, truncated: more } = files[tab.id];
          const active = current?.tabId === tab.id;
          return (
            <button
              key={tab.id}
              aria-pressed={active}
              title={tab.filePath}
              onClick={() => goTo({ tabId: tab.id, index: active ? current.index : 0 })}
              className="flex items-center gap-1.5 px-2 h-6 shrink-0 rounded hover:bg-[var(--bg-hover)]"
              style={{ border: `1px solid ${active ? "var(--trace)" : "var(--border)"}` }}
            >
              <FileTypeIcon filePath={tab.filePath} />
              <span className="truncate max-w-[12rem]">{tab.title}</span>
              <span style={muted}>
                {places.length}
                {more && "+"}
              </span>
            </button>
          );
        })}
        <span role="status" className="shrink-0 px-1" style={muted}>
          {searching
            ? "探しています…"
            : found.length === 0
              ? "見つかりませんでした"
              : found.length === 1 && targets.length > 1 && "ほかのファイルにはありません"}
        </span>
        {failed.length > 0 && (
          <span
            className="shrink-0 px-1 cursor-help"
            style={{ color: "var(--warn)" }}
            title={failed.map((t) => `${t.title}: ${files[t.id].error}`).join("\n")}
          >
            探せなかったファイル {failed.length} 件
          </span>
        )}
      </div>
      <span className="shrink-0 tabular-nums" style={muted}>
        {spots.length > 0 && `${at < 0 ? "–" : at + 1} / ${spots.length}${truncated ? "+" : ""}`}
      </span>
      {(
        [
          ["前の箇所 (⇧⌘G)", "↑", () => step(-1), spots.length < 2],
          ["次の箇所 (⌘G)", "↓", () => step(1), spots.length < 2],
          ["閉じる (Esc)", "✕", close, false],
        ] as const
      ).map(([label, icon, onClick, disabled]) => (
        <button
          key={label}
          title={label}
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="w-6 h-6 shrink-0 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
          style={muted}
        >
          {icon}
        </button>
      ))}
    </div>
  );
}
