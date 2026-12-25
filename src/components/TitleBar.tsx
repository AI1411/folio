import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirmCloseDirtyTabs } from "../lib/confirmUnsaved";
import { flushSession } from "../lib/session";
import { useTabStore } from "../stores";

interface Props {
  onSidebarClick?: () => void;
  sidebarOpen?: boolean;
  onSettingsClick?: () => void;
  onRecentClick?: () => void;
  onSqlClick?: () => void;
  /** 渡すと「差分」ボタンを出す。引数はメニューを出す位置 */
  onDiffClick?: (x: number, y: number) => void;
  /** 渡すと「コメント」ボタンを出す */
  onCommentsClick?: () => void;
  commentCount?: number;
  children?: React.ReactNode;
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;
const iconButton =
  "h-7 w-7 flex items-center justify-center rounded-lg cursor-pointer shrink-0 transition-colors hover:bg-[var(--bg-hover)]";

export function TitleBar({ onSidebarClick, sidebarOpen, onSettingsClick, onRecentClick, onSqlClick, onDiffClick, onCommentsClick, commentCount = 0, children }: Props) {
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
      {onSidebarClick && (
        <button
          title="サイドバー (⌘B)"
          aria-label="サイドバー"
          aria-pressed={sidebarOpen}
          onClick={onSidebarClick}
          className={iconButton}
          style={{ color: sidebarOpen ? "var(--accent)" : "var(--text-secondary)" }}
        >
          <svg {...iconProps}>
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="M9 4v16" />
          </svg>
        </button>
      )}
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
      {onDiffClick && (
        <button
          title="前回のコミットやほかのファイルと比べる (⇧⌘D)"
          onClick={(e) => {
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            onDiffClick(left, bottom + 4);
          }}
          className="h-7 px-2.5 text-xs rounded-lg cursor-pointer shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          差分
        </button>
      )}
      {onCommentsClick && (
        <button
          title="コメントの一覧 (⇧⌘M)"
          onClick={onCommentsClick}
          className="h-7 px-2.5 text-xs rounded-lg cursor-pointer shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          コメント{commentCount > 0 && ` ${commentCount}`}
        </button>
      )}
      {onSettingsClick && (
        <button
          title="設定 (⌘,)"
          aria-label="設定"
          onClick={onSettingsClick}
          className={`${iconButton} ml-auto`}
          style={{ color: "var(--text-secondary)" }}
        >
          <svg {...iconProps}>
            <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
            <circle cx="16" cy="7" r="2.5" />
            <circle cx="8" cy="17" r="2.5" />
          </svg>
        </button>
      )}
    </div>
  );
}
