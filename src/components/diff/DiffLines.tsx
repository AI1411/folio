import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { changeStarts, diffWords, foldLines, type TextPart } from "../../lib/diffView";
import type { DiffLine } from "../../types";

const BACKGROUND = {
  removed: "color-mix(in srgb, var(--danger) 14%, transparent)",
  added: "color-mix(in srgb, var(--unread) 16%, transparent)",
  none: "color-mix(in srgb, var(--text-secondary) 8%, transparent)",
};
const WORD = {
  removed: "color-mix(in srgb, var(--danger) 32%, transparent)",
  added: "color-mix(in srgb, var(--unread) 36%, transparent)",
};

function Side({ number, parts, change }: {
  number: number | null;
  parts: TextPart[] | null;
  /** 変わっていない行では null */
  change: "removed" | "added" | null;
}) {
  return (
    <div
      className="flex-1 min-w-0 flex"
      style={{ backgroundColor: parts === null ? BACKGROUND.none : change ? BACKGROUND[change] : undefined }}
    >
      <span className="w-14 shrink-0 pr-3 text-right select-none" style={{ color: "var(--text-secondary)", opacity: 0.6 }}>
        {number}
      </span>
      <span className="flex-1 min-w-0 pr-2 whitespace-pre-wrap" style={{ overflowWrap: "anywhere" }}>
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

function LineRow({ line }: { line: DiffLine }) {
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
      <Side number={line.left} parts={sides.before} change={same ? null : "removed"} />
      <div className="w-px shrink-0" style={{ backgroundColor: "var(--border-color)" }} />
      <Side number={line.right} parts={sides.after} change={same ? null : "added"} />
    </div>
  );
}

/** 左に変わる前、右に今の内容を並べる。変わっていない所は畳む */
export function DiffLines({ lines, leftName, rightName }: { lines: DiffLine[]; leftName: string; rightName: string }) {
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
        <span className={heading}>{leftName}</span>
        <span className={heading}>{rightName}</span>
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
      <div ref={scrollRef} className="diff-lines flex-1 min-h-0 overflow-auto select-text">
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
                  <LineRow line={lines[item.index]} />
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
    </div>
  );
}
