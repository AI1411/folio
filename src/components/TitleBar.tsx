import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirmCloseDirtyTabs } from "../lib/confirmUnsaved";
import { flushSession } from "../lib/session";
import { useTabStore } from "../stores";

interface Props {
  onRecentClick?: () => void;
  onSqlClick?: () => void;
  children?: React.ReactNode;
}

export function TitleBar({ onRecentClick, onSqlClick, children }: Props) {
  const appWindow = getCurrentWindow();
  const allowCloseRef = useRef(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    appWindow
      .onCloseRequested(async (event) => {
        if (allowCloseRef.current) return;
        // 確認で待つ間に閉じられないよう、止めるのは await より先に済ませる
        const dirty = useTabStore.getState().tabs.some((t) => t.isDirty);
        if (dirty) event.preventDefault();
        await flushSession();

        const dirtyTitles = useTabStore
          .getState()
          .tabs.filter((t) => t.isDirty)
          .map((t) => t.title);

        if (dirtyTitles.length === 0) return;

        const ok = await confirmCloseDirtyTabs(dirtyTitles);
        if (ok) {
          allowCloseRef.current = true;
          await appWindow.close();
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [appWindow]);

  return (
    <div
      data-tauri-drag-region
      className="flex items-center h-11 shrink-0 select-none pr-3 gap-2 border-b"
      style={{
        backgroundColor: "var(--titlebar-bg)",
        borderColor: "var(--border-color)",
        paddingLeft: 84,
      }}
    >
      {onRecentClick && (
        <button
          title="最近開いたファイル"
          onClick={onRecentClick}
          className="h-7 px-2.5 text-xs rounded-lg cursor-pointer shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          最近
        </button>
      )}
      {children}
      {onSqlClick && (
        <button
          title="開いている表に SQL を実行 (⇧⌘E)"
          onClick={onSqlClick}
          className="h-7 px-2.5 text-xs rounded-lg cursor-pointer shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          SQL
        </button>
      )}
    </div>
  );
}
