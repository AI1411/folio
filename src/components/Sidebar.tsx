import { useEffect, useMemo, useState } from "react";
import { pathMenuItems } from "../lib/pathMenu";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { useFolderStore, visibleRows } from "../stores/folderStore";
import { useTabStore } from "../stores/tabStore";
import { SIDEBAR_MAX, SIDEBAR_MIN, useSettingsStore } from "../stores/settingsStore";
import { FileTypeIcon } from "./FileTypeIcon";
import { ChangesPanel } from "./review/ChangesPanel";
import { FolderSearchPanel, type OpenHit } from "./FolderSearchPanel";

/** フォルダの中身が変わっていないかを確かめる間隔 (ミリ秒) */
const REFRESH_MS = 1500;

export type SidebarMode = "files" | "search" | "changes";

const plainStyle = { border: "1px solid var(--border)", color: "var(--text-secondary)" };
const pressedStyle = { border: "1px solid var(--accent)", color: "var(--accent)" };

interface SidebarProps {
  isOpen: boolean;
  onOpenFile: (path: string) => void;
  onPickFolder: () => void;
  mode?: SidebarMode;
  onModeChange?: (mode: SidebarMode) => void;
  onOpenHit?: OpenHit;
  /** 変わるたびに検索の入力欄へフォーカスを移す */
  searchFocusSeq?: number;
}

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

export function Sidebar({
  isOpen,
  onOpenFile,
  onPickFolder,
  mode = "files",
  onModeChange,
  onOpenHit,
  searchFocusSeq = 0,
}: SidebarProps) {
  const root = useFolderStore((s) => s.root);
  const listings = useFolderStore((s) => s.listings);
  const expanded = useFolderStore((s) => s.expanded);
  const toggle = useFolderStore((s) => s.toggle);
  const activePath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath);
  const savedWidth = useSettingsStore((s) => s.sidebarWidth);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [focused, setFocused] = useState<string | null>(null);

  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  // ほかのアプリで増えたり消えたりしたファイルを、一覧に反映する
  const showsFiles = isOpen && mode === "files" && root !== null;
  useEffect(() => {
    if (!showsFiles) return;
    const refresh = () => {
      if (!document.hidden) void useFolderStore.getState().refresh();
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [showsFiles]);

  const rows = useMemo(() => visibleRows(root, listings, expanded), [root, listings, expanded]);

  if (!isOpen) return null;

  const startResize = (down: React.PointerEvent<HTMLElement>) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const startWidth = down.currentTarget.parentElement!.getBoundingClientRect().width;
    const widthAt = (e: PointerEvent) =>
      Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startWidth + e.clientX - down.clientX));
    const move = (e: PointerEvent) => setDragWidth(widthAt(e));
    const stop = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      setDragWidth(null);
      // 動かしていなければ、既定の幅のままにする
      if (e.type === "pointerup" && e.clientX !== down.clientX) setSidebarWidth(widthAt(e));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const rootListing = root ? listings[root] : undefined;
  const focusIndex = rows.findIndex((r) => r.entry.path === focused);

  const activate = (i: number) => {
    const row = rows[i];
    if (!row) return;
    setFocused(row.entry.path);
    if (row.entry.is_dir) void toggle(row.entry.path);
    else if (row.entry.supported) onOpenFile(row.entry.path);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return;
    const move = (to: number) => {
      const next = rows[Math.min(Math.max(to, 0), rows.length - 1)];
      setFocused(next.entry.path);
      document.getElementById(`tree-${next.entry.path}`)?.scrollIntoView?.({ block: "nearest" });
    };
    const cur = rows[focusIndex];
    if (e.key === "ArrowDown") { e.preventDefault(); move(focusIndex + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(focusIndex < 0 ? 0 : focusIndex - 1); }
    else if (e.key === "Enter" && focusIndex >= 0) { e.preventDefault(); activate(focusIndex); }
    else if (e.key === "ArrowRight" && cur?.entry.is_dir && !expanded[cur.entry.path]) { e.preventDefault(); void toggle(cur.entry.path); }
    else if (e.key === "ArrowLeft" && cur?.entry.is_dir && expanded[cur.entry.path]) { e.preventDefault(); void toggle(cur.entry.path); }
  };

  return (
    <aside
      className="relative shrink-0 flex flex-col border-r overflow-hidden"
      style={{
        backgroundColor: "var(--sidebar-bg)",
        borderColor: "var(--border-color)",
        width: dragWidth ?? savedWidth ?? (mode === "files" ? "15rem" : "20rem"),
        maxWidth: "60vw",
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="サイドバーの幅"
        title="ドラッグで幅を変更。ダブルクリックで元に戻す"
        className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-[var(--accent)] opacity-60"
        onPointerDown={startResize}
        onDoubleClick={() => setSidebarWidth(null)}
      />
      <div className="flex items-center gap-2 px-3 h-9 shrink-0" style={{ color: "var(--text-secondary)" }}>
        <span className="text-xs font-semibold truncate flex-1" title={root ?? undefined}>
          {root ? baseName(root) : "ファイル"}
        </span>
        <button
          aria-pressed={mode === "changes"}
          onClick={() => onModeChange?.(mode === "changes" ? "files" : "changes")}
          className="text-xs px-1.5 h-5 rounded shrink-0"
          style={mode === "changes" ? pressedStyle : plainStyle}
          title="コミットしていない変更の一覧 (⇧⌘R)"
        >
          変更
        </button>
        <button
          aria-pressed={mode === "search"}
          onClick={() => onModeChange?.(mode === "search" ? "files" : "search")}
          className="text-xs px-1.5 h-5 rounded shrink-0"
          style={mode === "search" ? pressedStyle : plainStyle}
          title="フォルダ内を検索 (⇧⌘F)"
        >
          検索
        </button>
        <button
          onClick={onPickFolder}
          className="text-xs px-1.5 h-5 rounded shrink-0"
          style={plainStyle}
          title="フォルダを開く (⇧⌘O)"
        >
          フォルダ…
        </button>
      </div>
      {mode === "search" && (
        <FolderSearchPanel root={root} focusSeq={searchFocusSeq} onOpenHit={(...args) => onOpenHit?.(...args)} />
      )}
      {mode === "changes" && <ChangesPanel root={root} onOpenFile={onOpenFile} />}
      {mode === "files" && <div
        role="tree"
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="flex-1 overflow-y-auto outline-none text-[0.929rem] pb-2"
      >
        {!root && (
          <div className="px-3 py-4 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            フォルダを開くと、中のファイルがここに並びます。
            <br />
            フォルダをウィンドウへドロップしても開けます。
          </div>
        )}
        {rootListing?.status === "loading" && <div className="px-3 py-2 text-xs" style={{ color: "var(--text-secondary)" }}>読み込み中…</div>}
        {rootListing?.status === "error" && <div role="alert" className="px-3 py-2 text-xs" style={{ color: "var(--danger)" }}>{rootListing.message}</div>}
        {rows.map(({ entry, depth }, i) => {
          const isActive = entry.path === activePath;
          const isFocused = entry.path === focused;
          const isOpen = !!expanded[entry.path];
          const sub = entry.is_dir && isOpen ? listings[entry.path] : undefined;
          return (
            <div key={entry.path}>
              <div
                id={`tree-${entry.path}`}
                role="treeitem"
                aria-selected={isActive}
                aria-expanded={entry.is_dir ? isOpen : undefined}
                onClick={() => activate(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setFocused(entry.path);
                  setMenu({ x: e.clientX, y: e.clientY, items: pathMenuItems(entry.path, root) });
                }}
                title={entry.name}
                className="flex items-center gap-1.5 h-6 pr-2 cursor-default select-none"
                style={{
                  paddingLeft: 8 + depth * 14,
                  color: entry.is_dir || entry.supported ? "var(--text-primary)" : "var(--text-secondary)",
                  opacity: entry.is_dir || entry.supported ? 1 : 0.5,
                  backgroundColor: isActive ? "var(--bg-hover)" : isFocused ? "color-mix(in srgb, var(--accent) 12%, transparent)" : "transparent",
                  boxShadow: isActive ? "inset 2px 0 0 var(--accent)" : undefined,
                }}
              >
                {entry.is_dir ? (
                  <span aria-hidden className="w-[22px] text-center text-[0.714rem]" style={{ color: "var(--text-secondary)" }}>{isOpen ? "▾" : "▸"}</span>
                ) : (
                  <FileTypeIcon filePath={entry.name} />
                )}
                <span className="truncate">{entry.name}</span>
              </div>
              {sub?.status === "loading" && <div className="text-xs h-5" style={{ paddingLeft: 30 + depth * 14, color: "var(--text-secondary)" }}>読み込み中…</div>}
              {sub?.status === "error" && <div className="text-xs" style={{ paddingLeft: 30 + depth * 14, color: "var(--danger)" }}>{sub.message}</div>}
            </div>
          );
        })}
        {rootListing?.status === "ready" && rootListing.entries.length === 0 && (
          <div className="px-3 py-2 text-xs" style={{ color: "var(--text-secondary)" }}>空のフォルダです</div>
        )}
        {rootListing?.status === "ready" && rootListing.truncated && (
          <div className="px-3 py-2 text-xs" style={{ color: "var(--accent)" }}>項目が多いため、先頭だけを表示しています</div>
        )}
      </div>}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </aside>
  );
}
