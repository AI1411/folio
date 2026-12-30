import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { copyText } from "../../lib/clipboard";
import { flattenTree, jqPath, parseTree, searchTree, type DataRoot, type TreeRow } from "../../lib/dataTree";
import { errorMessage } from "../../lib/errorUtils";
import { buildRegex } from "../../lib/searchHighlight";
import { useSearchStore } from "../../stores/searchStore";
import { useZoomScale } from "../../stores/settingsStore";
import { showError, showInfo } from "../../stores/toastStore";
import { defaultTreeTab, useTreeStore } from "../../stores/treeStore";
import { valueItems } from "../../lib/valueItems";
import { ContextMenu } from "../ContextMenu";

interface Props {
  tabId: string;
  filePath: string;
  text: string;
  isActive: boolean;
}

const BASE_ROW_HEIGHT = 22;
const INDENT = 16;
/** 1 行に出す値の長さ。これより長い値はコピーして読んでもらう */
const MAX_VALUE_CHARS = 500;

async function copy(text: string) {
  try {
    await copyText(text);
    showInfo("コピーしました");
  } catch (e) {
    showError(`コピーできませんでした: ${errorMessage(e)}`);
  }
}

/** 検索に当てはまる部分を mark で囲む */
function Marked({ text, regex, current }: { text: string; regex: RegExp | null; current: boolean }) {
  if (!regex) return text;
  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const found of text.matchAll(regex)) {
    if (found[0] === "") continue;
    parts.push(text.slice(end, found.index));
    parts.push(
      <mark key={found.index} data-search-match="true" data-current={current || undefined}>
        {found[0]}
      </mark>,
    );
    end = found.index + found[0].length;
  }
  parts.push(text.slice(end));
  return parts;
}

export function TreeViewer({ tabId, filePath, text, isActive }: Props) {
  const parsed = useMemo((): { roots: DataRoot[] } | { error: string } => {
    try {
      return { roots: parseTree(filePath, text) };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [filePath, text]);

  if ("error" in parsed) {
    return (
      <div role="alert" className="flex-1 flex items-center justify-center text-sm" style={{ color: "var(--text-secondary)" }}>
        {parsed.error}
      </div>
    );
  }
  return <Tree tabId={tabId} roots={parsed.roots} isActive={isActive} />;
}

function Tree({ tabId, roots, isActive }: { tabId: string; roots: DataRoot[]; isActive: boolean }) {
  const { view, selectedId } = useTreeStore((s) => s.tabs[tabId] ?? defaultTreeTab);
  const { toggle, select, reveal, keepScroll } = useTreeStore.getState();
  const [menu, setMenu] = useState<{ x: number; y: number; row: TreeRow } | null>(null);

  const rows = useMemo(() => flattenTree(roots, view), [roots, view]);
  const selectedIndex = useMemo(() => rows.findIndex((r) => r.id === selectedId), [rows, selectedId]);
  const selected = rows[selectedIndex] ?? null;

  const rowHeight = Math.round(BASE_ROW_HEIGHT * useZoomScale());
  const scrollRef = useRef<HTMLDivElement>(null);
  const [initialOffset] = useState(() => useTreeStore.getState().tabs[tabId]?.scrollTop ?? 0);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 20,
    initialOffset,
  });
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);

  // 再読み込みやテキスト表示から戻ったときに、同じ場所から見せる
  useLayoutEffect(() => {
    const el = scrollRef.current;
    return () => {
      // タブを閉じたときは状態がもう片付いているので、作り直さない
      if (el && useTreeStore.getState().tabs[tabId]) keepScroll(tabId, el.scrollTop);
    };
  }, [tabId, keepScroll]);

  // ── 検索 ──
  const query = useSearchStore((s) => (s.isOpen && isActive ? s.query : ""));
  const options = useSearchStore((s) => s.options);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const regex = useMemo(() => buildRegex(query, options), [query, options]);
  const matches = useMemo(() => searchTree(roots, query, options), [roots, query, options]);
  const current = matches[currentMatchIndex] ?? null;

  useEffect(() => {
    if (isActive) useSearchStore.getState().setMatchCount(matches.length);
  }, [isActive, matches]);

  /** 次に描画した行の中から、画面の中央に出す行 */
  const scrollTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!current) return;
    scrollTargetRef.current = current.id;
    reveal(tabId, current.id, current.ancestors);
  }, [current, tabId, reveal]);
  useEffect(() => {
    if (scrollTargetRef.current === null) return;
    const index = rows.findIndex((r) => r.id === scrollTargetRef.current);
    if (index < 0) return; // 上の階層を開いた後の描画を待つ
    scrollTargetRef.current = null;
    virtualizer.scrollToIndex(index, { align: "center" });
  }, [rows, current, virtualizer]);

  // ── 操作 ──
  const moveTo = (index: number) => {
    const next = Math.min(Math.max(index, 0), rows.length - 1);
    select(tabId, rows[next].id);
    virtualizer.scrollToIndex(next);
  };
  const toggleRow = (row: TreeRow) => {
    if (row.expandable) toggle(tabId, row.id, !row.open);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const page = Math.max(Math.floor((scrollRef.current?.clientHeight ?? 0) / rowHeight) - 1, 1);
    const actions: Record<string, () => void> = {
      ArrowDown: () => moveTo(selectedIndex + 1),
      ArrowUp: () => moveTo(selectedIndex - 1),
      PageDown: () => moveTo(selectedIndex + page),
      PageUp: () => moveTo(selectedIndex - page),
      Home: () => moveTo(0),
      End: () => moveTo(rows.length - 1),
      ArrowRight: () => {
        if (!selected?.expandable) return;
        if (selected.open) moveTo(selectedIndex + 1);
        else toggleRow(selected);
      },
      ArrowLeft: () => {
        if (selected?.open) toggleRow(selected);
        else if (selected?.parent) moveTo(rows.indexOf(selected.parent));
      },
      Enter: () => selected && toggleRow(selected),
      " ": () => selected && toggleRow(selected),
    };
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  };

  const rowDomId = (id: string) => `tree-${tabId}-${id}`;
  const path = selected ? jqPath(selected) : null;

  return (
    <>
      <div
        ref={scrollRef}
        role="tree"
        aria-label="ツリー"
        tabIndex={0}
        aria-activedescendant={selected ? rowDomId(selected.id) : undefined}
        onKeyDown={onKeyDown}
        className="tree-viewer flex-1 overflow-auto outline-none select-none"
      >
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            const isCurrent = current?.id === row.id;
            const isContainer = row.node.kind === "object" || row.node.kind === "array";
            const { display } = row.node;
            const value = display.length > MAX_VALUE_CHARS ? `${display.slice(0, MAX_VALUE_CHARS)}…` : display;
            // 配列の番号と、最上位の見出しは、ファイルに書かれた文字ではないので検索の対象にしない
            const isKey = typeof row.step === "string" || (row.parent !== null && row.step === null);
            return (
              <div
                key={row.id}
                id={rowDomId(row.id)}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-expanded={row.expandable ? row.open : undefined}
                aria-selected={row === selected}
                className="tree-row"
                style={{ height: rowHeight, top: item.start, paddingLeft: 8 + row.depth * INDENT }}
                onClick={() => select(tabId, row.id)}
                onDoubleClick={() => toggleRow(row)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  select(tabId, row.id);
                  setMenu({ x: e.clientX, y: e.clientY, row });
                }}
              >
                {row.expandable ? (
                  <button
                    tabIndex={-1}
                    aria-label={row.open ? "閉じる" : "開く"}
                    className="tree-chevron"
                    data-open={row.open || undefined}
                    onClick={() => toggleRow(row)}
                    // 素早く 2 回押したときに、行のダブルクリックとしても開閉しない
                    onDoubleClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="tree-chevron-space" />
                )}
                {row.label !== "" && (
                  <span className={isKey ? "tree-key" : "tree-index"} data-trace={isKey ? "cell" : undefined}>
                    {isKey ? <Marked text={row.label} regex={regex} current={isCurrent} /> : row.label}
                  </span>
                )}
                <span data-kind={row.node.kind} data-trace={isContainer ? undefined : "cell"}>
                  {isContainer ? value : <Marked text={value} regex={regex} current={isCurrent} />}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div
        className="flex items-center gap-2 px-3 h-8 shrink-0 text-xs"
        style={{ backgroundColor: "var(--toolbar-bg)", borderTop: "1px solid var(--border)", color: "var(--text-secondary)" }}
      >
        {path === null ? (
          <span>行を選ぶと、値の場所を jq の書き方で表示します</span>
        ) : (
          <>
            <code data-testid="tree-path" className="truncate select-text" style={{ color: "var(--text-primary)" }} title={path}>
              {path}
            </code>
            <button
              onClick={() => void copy(path)}
              // 右端には「コピーしました」の通知が重なるので、パスのすぐ横に置く
              className="shrink-0 px-2.5 h-6 rounded"
              style={{ border: "1px solid var(--border)" }}
            >
              パスをコピー
            </button>
          </>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "パスをコピー", onClick: () => void copy(jqPath(menu.row)) },
            {
              label: "キーをコピー",
              disabled: typeof menu.row.step !== "string",
              onClick: () => void copy(menu.row.label),
            },
            {
              label: "値をコピー",
              disabled: menu.row.node.scalar === null,
              onClick: () => void copy(menu.row.node.scalar ?? ""),
            },
            ...valueItems(menu.row.node.scalar ?? ""),
          ]}
        />
      )}
    </>
  );
}
