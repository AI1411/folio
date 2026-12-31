import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { changeStarts, diffWords, foldLines, type TextPart } from "../../lib/diffView";
import { copyText } from "../../lib/clipboard";
import { pickPassage, type DiffPlaces, type Passage, type PassagePlace } from "../../lib/passage";
import { isUnresolved } from "../../lib/comments";
import { useCommentStore } from "../../stores/commentStore";
import { showError } from "../../stores/toastStore";
import type { DiffLine } from "../../types";
import { copyRedacted } from "../../lib/copyRedacted";
import { valueItems } from "../../lib/valueItems";
import { ContextMenu } from "../ContextMenu";

const BACKGROUND = {
  removed: "color-mix(in srgb, var(--danger) 14%, transparent)",
  added: "color-mix(in srgb, var(--unread) 16%, transparent)",
  none: "color-mix(in srgb, var(--text-secondary) 8%, transparent)",
};
const WORD = {
  removed: "color-mix(in srgb, var(--danger) 32%, transparent)",
  added: "color-mix(in srgb, var(--unread) 36%, transparent)",
};

type SideName = "left" | "right";

function Side({ side, number, parts, change, commented }: {
  side: SideName;
  number: number | null;
  parts: TextPart[] | null;
  /** 変わっていない行では null */
  change: "removed" | "added" | null;
  commented: boolean;
}) {
  return (
    <div
      data-side={side}
      data-line={number ?? undefined}
      data-commented={commented ? "" : undefined}
      className="flex-1 min-w-0 flex"
      style={{ backgroundColor: parts === null ? BACKGROUND.none : change ? BACKGROUND[change] : undefined }}
    >
      <span className="w-14 shrink-0 pr-3 text-right select-none" style={{ color: "var(--text-secondary)", opacity: 0.6 }}>
        {number}
      </span>
      <span data-line-text className="flex-1 min-w-0 pr-2 whitespace-pre-wrap" style={{ overflowWrap: "anywhere" }}>
        {parts?.map(({ text, changed }, i) =>
          changed && change ? (
            <span key={i} style={{ backgroundColor: WORD[change], borderRadius: 2 }}>{text}</span>
          ) : (
            text
          )
        )}
      </span>
    </div>
  );
}

/** コメントを付けた行の番号 */
type Commented = Record<SideName, ReadonlySet<number>>;

function LineRow({ line, only, commented }: { line: DiffLine; only: SideName | null; commented: Commented }) {
  const { before, after, same } = line;
  const sides = useMemo(() => {
    const plain = (text: string | null | undefined): TextPart[] | null =>
      text === null || text === undefined ? null : [{ text, changed: false }];
    if (same) return { before: plain(after), after: plain(after) };
    if (before !== undefined && after !== null) return diffWords(before, after);
    return { before: plain(before), after: plain(after) };
  }, [before, after, same]);
  return (
    <div className="flex">
      {only !== "right" && (
        <Side side="left" number={line.left} parts={sides.before} change={same ? null : "removed"} commented={line.left !== null && commented.left.has(line.left)} />
      )}
      {only === null && <div className="w-px shrink-0" style={{ backgroundColor: "var(--border-color)" }} />}
      {only !== "left" && (
        <Side side="right" number={line.right} parts={sides.after} change={same ? null : "added"} commented={line.right !== null && commented.right.has(line.right)} />
      )}
    </div>
  );
}

/** 表示中の差分にあるコメントの行 */
function useCommentedLines({ path, otherPath, base, after }: DiffPlaces): Commented {
  const comments = useCommentStore((s) => s.comments);
  return useMemo(() => {
    const numbers = (matches: (place: PassagePlace, filePath: string) => boolean) =>
      new Set(
        comments.filter(isUnresolved).flatMap(({ place, filePath, stale }) =>
          (place.kind === "lines" || place.kind === "old_lines") && !stale && matches(place, filePath)
            ? Array.from({ length: place.to - place.from + 1 }, (_, i) => place.from + i)
            : []
        )
      );
    return {
      left: numbers((place, filePath) =>
        place.kind === "old_lines"
          ? otherPath === null && !place.after && filePath === path && place.base === base
          : filePath === otherPath
      ),
      right: numbers(
        (place, filePath) =>
          filePath === path &&
          (after ? place.kind === "old_lines" && !!place.after && place.base === after : place.kind === "lines")
      ),
    };
  }, [comments, path, otherPath, base, after]);
}

/** 左に変わる前、右に今の内容を並べる。変わっていない所は畳む。増えただけ、消えただけのファイルは片側だけを出す */
export function DiffLines({ lines, places, rightName }: { lines: DiffLine[]; places: DiffPlaces; rightName: string }) {
  const only = useMemo((): SideName | null => {
    if (lines.every((l) => l.left === null)) return "right";
    return lines.every((l) => l.right === null) ? "left" : null;
  }, [lines]);
  const commented = useCommentedLines(places);
  const [menu, setMenu] = useState<{ x: number; y: number; passage: Passage } | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const items = useMemo(() => foldLines(lines, opened), [lines, opened]);
  const starts = useMemo(() => changeStarts(lines), [lines]);
  const [current, setCurrent] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- known TanStack Virtual limitation
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 20,
  });

  const goTo = (next: number) => {
    setCurrent(next);
    const target = items.findIndex((item) => item.kind === "line" && item.index === starts[next]);
    if (target >= 0) virtualizer.scrollToIndex(target, { align: "center" });
  };

  const heading = "flex-1 min-w-0 truncate px-3 py-1";
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex items-center shrink-0 text-xs border-b" style={{ borderColor: "var(--border-color)", color: "var(--text-secondary)" }}>
        {only !== "right" && <span className={heading}>{places.base}</span>}
        {only !== "left" && <span className={heading}>{rightName}</span>}
        {starts.length > 1 && (
          <span className="flex items-center gap-1 pr-2 shrink-0">
            {Math.min(current, starts.length - 1) + 1} / {starts.length} か所
            <button
              aria-label="前の変更"
              title="前の変更"
              className="px-1.5 rounded hover:bg-[var(--bg-hover)]"
              onClick={() => goTo((current - 1 + starts.length) % starts.length)}
            >
              ↑
            </button>
            <button
              aria-label="次の変更"
              title="次の変更"
              className="px-1.5 rounded hover:bg-[var(--bg-hover)]"
              onClick={() => goTo((current + 1) % starts.length)}
            >
              ↓
            </button>
          </span>
        )}
      </div>
      <div
        ref={scrollRef}
        data-places={JSON.stringify(places)}
        className="diff-lines flex-1 min-h-0 overflow-auto select-text"
        onMouseDown={(e) => {
          const side = (e.target as Element).closest<HTMLElement>("[data-side]")?.dataset.side;
          if (side && e.button === 0) e.currentTarget.dataset.selecting = side;
        }}
        onContextMenu={(e) => {
          const passage = pickPassage(undefined);
          if (!passage) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, passage });
        }}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, start }) => {
            const item = items[index];
            return (
              <div
                key={index}
                ref={virtualizer.measureElement}
                data-index={index}
                className="absolute left-0 top-0 w-full"
                style={{ transform: `translateY(${start}px)` }}
              >
                {item.kind === "line" ? (
                  <LineRow line={lines[item.index]} only={only} commented={commented} />
                ) : (
                  <button
                    onClick={() => setOpened(new Set([...opened, item.from]))}
                    className="block w-full py-0.5 text-center text-xs select-none hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--text-secondary)", backgroundColor: "var(--toolbar-bg)" }}
                  >
                    変わっていない {(item.to - item.from).toLocaleString()} 行を表示
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "コメントを付ける", onClick: () => useCommentStore.getState().startDraft(menu.passage) },
            ...valueItems(menu.passage.quote),
            {
              label: "コピー",
              onClick: () => {
                copyText(menu.passage.quote).catch((err) => showError(`コピーできませんでした: ${String(err)}`));
              },
            },
            { label: "伏せてコピー", onClick: () => void copyRedacted((r) => r.text(menu.passage.quote)) },
          ]}
        />
      )}
    </div>
  );
}
