import { useMemo, useState } from "react";
import { useFolderStore, visibleRows } from "../stores/folderStore";
import { useTabStore } from "../stores/tabStore";
import { FileTypeIcon } from "./FileTypeIcon";
import { FolderSearchPanel, type OpenHit } from "./FolderSearchPanel";

export type SidebarMode = "files" | "search";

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
  const [focused, setFocused] = useState<string | null>(null);

  const rows = useMemo(() => visibleRows(root, listings, expanded), [root, listings, expanded]);

  if (!isOpen) return null;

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
      className={`${mode === "search" ? "w-80" : "w-60"} shrink-0 flex flex-col border-r overflow-hidden`}
      style={{ backgroundColor: "var(--sidebar-bg)", borderColor: "var(--border-color)" }}
    >
      <div className="flex items-center gap-2 px-3 h-9 shrink-0" style={{ color: "var(--text-secondary)" }}>
        <span className="text-xs font-semibold truncate flex-1" title={root ?? undefined}>
          {root ? baseName(root) : "ファイル"}
        </span>
        <button
          aria-pressed={mode === "search"}
          onClick={() => onModeChange?.(mode === "search" ? "files" : "search")}
          className="text-xs px-1.5 h-5 rounded shrink-0"
          style={
            mode === "search"
              ? { border: "1px solid var(--accent)", color: "var(--accent)" }
              : { border: "1px solid var(--border)", color: "var(--text-secondary)" }
          }
          title="フォルダ内を検索 (⇧⌘F)"
        >
          検索
        </button>
        <button
          onClick={onPickFolder}
          className="text-xs px-1.5 h-5 rounded shrink-0"
          style={{ border: "1px solid var(--border)", color: "var(--text-secondary)" }}
          title="フォルダを開く (⇧⌘O)"
        >
          フォルダ…
        </button>
      </div>
      {mode === "search" && (
        <FolderSearchPanel root={root} focusSeq={searchFocusSeq} onOpenHit={(...args) => onOpenHit?.(...args)} />
      )}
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
        {rootListing?.status === "error" && <div role="alert" className="px-3 py-2 text-xs" style={{ color: "#f87171" }}>{rootListing.message}</div>}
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
              {sub?.status === "error" && <div className="text-xs" style={{ paddingLeft: 30 + depth * 14, color: "#f87171" }}>{sub.message}</div>}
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
    </aside>
  );
}
