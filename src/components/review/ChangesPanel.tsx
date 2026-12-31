import { useEffect, useMemo, useState } from "react";
import { pathMenuItems } from "../../lib/pathMenu";
import { shownIndex, useReviewStore } from "../../stores/reviewStore";
import { useReviewedStore } from "../../stores/reviewedStore";
import type { ChangedFile } from "../../types";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu";
import { ChangeBadge, LineCounts } from "./changeLabel";
import { CommitPicker, ScopeBar } from "./ScopeBar";

const muted = { color: "var(--text-secondary)" };

function splitPath(path: string): [folder: string, name: string] {
  const at = path.lastIndexOf("/") + 1;
  return [path.slice(0, at), path.slice(at)];
}

const EMPTY = {
  working: "コミットしていない変更はありません。",
  branch: "元のブランチから分かれた後の変更はありません。",
  commit: "このコミットに、開いているフォルダの中の変更はありません。",
};

/** 開いているフォルダの変更の一覧。サイドバーに出る */
export function ChangesPanel({ root, onOpenFile }: { root: string | null; onOpenFile: (path: string) => void }) {
  const { list, error, shown, scope, picking } = useReviewStore();
  const marks = useReviewedStore((s) => s.marks);
  const { isReviewed, set: setReviewed } = useReviewedStore.getState();
  const { show, step } = useReviewStore.getState();
  const current = useReviewStore(shownIndex);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  useEffect(() => {
    if (current >= 0) document.getElementById(`change-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  // marks が変わったときに数え直す
  const left = useMemo(
    () => (root && list && marks ? list.files.filter((f) => !isReviewed(root, f)).length : 0),
    [root, list, marks, isReviewed]
  );

  if (root && picking) {
    return (
      <>
        <ScopeBar />
        <CommitPicker />
      </>
    );
  }
  const message = !root
    ? "フォルダを開くと、まだコミットしていない変更がここに並びます。"
    : error
      ? error
      : !list
        ? "調べています…"
        : list.files.length === 0
          ? EMPTY[scope.kind]
          : null;
  if (message || !list || !root) {
    return (
      <>
        {root && <ScopeBar />}
        <div role={error ? "alert" : "status"} className="px-3 py-3 text-xs leading-relaxed break-words" style={muted}>
          {message}
        </div>
      </>
    );
  }

  const compared = !list.commit
    ? "比べる相手のコミットがありません"
    : scope.kind === "branch"
      ? `${list.branch} から分かれた所 (${list.commit}) と、今のファイルを比べています`
      : scope.kind === "commit"
        ? `1 つ前のコミット (${list.commit}) と比べています`
        : `前回のコミット (${list.commit}) と比べています`;
  const total = (of: "added" | "removed") => list.files.reduce((sum, f) => sum + (f[of] ?? 0), 0);
  const openMenu = (e: React.MouseEvent, file: ChangedFile) => {
    e.preventDefault();
    const path = `${root}/${file.path}`;
    const open = { label: "ファイルを開く", onClick: () => onOpenFile(path) };
    setMenu({ x: e.clientX, y: e.clientY, items: [...(file.change === "deleted" || scope.kind === "commit" ? [] : [open]), ...pathMenuItems(path, root)] });
  };

  return (
    <>
      <ScopeBar />
      <div className="flex items-center gap-2 px-3 pb-1.5 text-xs shrink-0" style={muted}>
        <span title={compared}>{list.files.length.toLocaleString()} ファイル</span>
        <span className="flex-1 truncate">
          {left === 0 ? "すべて確認済み" : left < list.files.length ? `残り ${left.toLocaleString()}` : ""}
        </span>
        <LineCounts added={total("added")} removed={total("removed")} />
      </div>
      <div
        role="listbox"
        aria-label="変更したファイル"
        aria-activedescendant={current >= 0 ? `change-${current}` : undefined}
        tabIndex={0}
        className="flex-1 overflow-y-auto outline-none text-[0.929rem] pb-2"
        onKeyDown={(e) => {
          if (e.key === " " && e.target === e.currentTarget && list.files[current]) {
            e.preventDefault();
            const file = list.files[current];
            setReviewed(root, file, !isReviewed(root, file));
            return;
          }
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          e.preventDefault();
          step(e.key === "ArrowDown" ? 1 : -1);
        }}
      >
        {list.files.map((file, i) => {
          const [folder, name] = splitPath(file.path);
          const selected = file.path === shown?.path;
          const reviewed = isReviewed(root, file);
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
              <span className="flex-1 min-w-0 flex items-baseline gap-1.5" style={{ opacity: reviewed ? 0.5 : 1 }}>
                <span className="truncate shrink-0 max-w-full">{name}</span>
                <span className="truncate text-xs" style={muted}>{folder.slice(0, -1)}</span>
              </span>
              <LineCounts added={file.added} removed={file.removed} />
              <input
                type="checkbox"
                tabIndex={-1}
                aria-label={`${file.path} を確認済みにする`}
                title="確認済み (スペースキー)"
                className="shrink-0"
                style={{ accentColor: "var(--accent)" }}
                checked={reviewed}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setReviewed(root, file, e.target.checked)}
              />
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
