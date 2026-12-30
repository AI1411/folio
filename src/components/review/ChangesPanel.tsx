import { useEffect, useState } from "react";
import { pathMenuItems } from "../../lib/pathMenu";
import { shownIndex, useReviewStore } from "../../stores/reviewStore";
import type { ChangedFile } from "../../types";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";
import { ChangeBadge, LineCounts } from "./changeLabel";

const muted = { color: "var(--text-secondary)" };

function splitPath(path: string): [folder: string, name: string] {
  const at = path.lastIndexOf("/") + 1;
  return [path.slice(0, at), path.slice(at)];
}

/** 開いているフォルダの、まだコミットしていない変更の一覧。サイドバーに出る */
export function ChangesPanel({ root, onOpenFile }: { root: string | null; onOpenFile: (path: string) => void }) {
  const { list, error, shown } = useReviewStore();
  const { show, step } = useReviewStore.getState();
  const current = useReviewStore(shownIndex);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  useEffect(() => {
    if (current >= 0) document.getElementById(`change-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const message = !root
    ? "フォルダを開くと、まだコミットしていない変更がここに並びます。"
    : error
      ? error
      : !list
        ? "調べています…"
        : list.files.length === 0
          ? "コミットしていない変更はありません。"
          : null;
  if (message || !list) {
    return (
      <div role={error ? "alert" : "status"} className="px-3 py-3 text-xs leading-relaxed break-words" style={muted}>
        {message}
      </div>
    );
  }

  const total = (of: "added" | "removed") => list.files.reduce((sum, f) => sum + (f[of] ?? 0), 0);
  const openMenu = (e: React.MouseEvent, file: ChangedFile) => {
    e.preventDefault();
    const path = `${root}/${file.path}`;
    const open = { label: "ファイルを開く", onClick: () => onOpenFile(path) };
    setMenu({ x: e.clientX, y: e.clientY, items: [...(file.change === "deleted" ? [] : [open]), ...pathMenuItems(path, root)] });
  };

  return (
    <>
      <div className="flex items-center gap-2 px-3 pb-1.5 text-xs shrink-0" style={muted}>
        <span className="flex-1 truncate" title={list.commit ? `前回のコミット (${list.commit}) と比べています` : "まだコミットがありません"}>
          {list.files.length.toLocaleString()} ファイル
        </span>
        <LineCounts added={total("added")} removed={total("removed")} />
      </div>
      <div
        role="listbox"
        aria-label="コミットしていない変更"
        aria-activedescendant={current >= 0 ? `change-${current}` : undefined}
        tabIndex={0}
        className="flex-1 overflow-y-auto outline-none text-[0.929rem] pb-2"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          e.preventDefault();
          step(e.key === "ArrowDown" ? 1 : -1);
        }}
      >
        {list.files.map((file, i) => {
          const [folder, name] = splitPath(file.path);
          const selected = file.path === shown?.path;
          return (
            <div
              key={file.path}
              id={`change-${i}`}
              role="option"
              aria-selected={selected}
              title={file.from ? `${file.from} → ${file.path}` : file.path}
              className="flex items-center gap-1.5 h-7 px-2 cursor-default select-none"
              style={{
                backgroundColor: selected ? "var(--bg-hover)" : undefined,
                boxShadow: selected ? "inset 2px 0 0 var(--accent)" : undefined,
              }}
              onClick={() => show(file)}
              onContextMenu={(e) => openMenu(e, file)}
            >
              <ChangeBadge change={file.change} />
              <span className="flex-1 min-w-0 flex items-baseline gap-1.5">
                <span className="truncate shrink-0 max-w-full">{name}</span>
                <span className="truncate text-xs" style={muted}>{folder.slice(0, -1)}</span>
              </span>
              <LineCounts added={file.added} removed={file.removed} />
            </div>
          );
        })}
        {list.truncated && (
          <div className="px-3 py-2 text-xs" style={{ color: "var(--accent)" }}>変更が多いため、先頭だけを表示しています</div>
        )}
      </div>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </>
  );
}
