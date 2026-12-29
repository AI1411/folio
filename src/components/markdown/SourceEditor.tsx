import React, { useLayoutEffect, useMemo, useRef } from "react";
import { markOfRow, positionsOfRows, type MarkKind } from "../../lib/readMarks";
import { isLineOnScreen } from "../../lib/unreadBlocks";
import { useMarkViewport } from "../../hooks/useMarkViewport";
import type { MarkdownMarks } from "./markdownMarks";
import { valueRegex } from "../../lib/traceValue";
import { currentPlace, useTraceStore } from "../../stores/traceStore";

export interface TextRange {
  start: number;
  end: number;
}

interface SourceEditorProps {
  /** 同じ値を追って移ってきたときに、その行へ動かす。省略すると動かさない */
  tabId?: string;
  content: string;
  onChange: (content: string) => void;
  containerRef?: React.RefObject<HTMLTextAreaElement | null>;
  onScroll?: (e: React.UIEvent<HTMLTextAreaElement>) => void;
  /** 目印を付ける検索の一致 (前から順) */
  matches?: TextRange[];
  currentMatch?: number;
  /** 前回読んだ後の変化の印。content が比べた内容と違う間は渡さない */
  marks?: MarkdownMarks | null;
}

const TEXT_CLASS = "w-full h-full p-4 font-mono text-sm";

/**
 * 入力欄の中には目印を置けないので、同じ文字組みの層を後ろに重ねて、一致した箇所に色を付ける。
 * 文字は入力欄のものを見せるため、この層の文字は透明にする。
 */
function MatchLayer({
  content,
  matches,
  current,
  layerRef,
  kind,
}: {
  content: string;
  matches: TextRange[];
  current: number;
  layerRef: React.RefObject<HTMLDivElement | null>;
  kind: "search" | "trace";
}) {
  const parts: React.ReactNode[] = [];
  let end = 0;
  matches.forEach((m, i) => {
    parts.push(content.slice(end, m.start));
    parts.push(
      <mark
        key={m.start}
        data-search-match={kind === "search" || undefined}
        data-trace-match={kind === "trace" || undefined}
        data-current={i === current || undefined}
        style={{ color: "transparent", padding: 0 }}
      >
        {content.slice(m.start, m.end)}
      </mark>
    );
    end = m.end;
  });
  parts.push(content.slice(end));
  return (
    <div
      ref={layerRef}
      aria-hidden
      data-testid={`source-${kind === "search" ? "matches" : "traces"}`}
      className={`${TEXT_CLASS} absolute inset-0 overflow-hidden whitespace-pre-wrap break-words pointer-events-none`}
      style={{ color: "transparent" }}
    >
      {parts}
      {/* 末尾の改行の分の高さを、入力欄とそろえる */}
      {"\n"}
    </div>
  );
}

/** 前回読んだ後に変わった行の印。MatchLayer と同じく、入力欄の後ろに重ねる */
function UnreadLayer({
  content,
  marks,
  layerRef,
}: {
  content: string;
  marks: MarkdownMarks;
  layerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const parts = useMemo(() => {
    const kinds = new Map<number, MarkKind>();
    marks.lineOfUnit.forEach((line, unit) => {
      const kind = markOfRow(marks.unread, unit);
      if (kind) kinds.set(line, kind);
    });
    const lines = content.split("\n");
    const blocks: { from: number; to: number; kind?: MarkKind }[] = [];
    lines.forEach((_, i) => {
      const kind = kinds.get(i);
      const last = blocks[blocks.length - 1];
      // 印の無い行はまとめて 1 つにする
      if (last && !kind && !last.kind) last.to = i + 1;
      else blocks.push({ from: i, to: i + 1, kind });
    });
    return blocks.map(({ from, to, kind }) => (
      <div key={from} data-lines={`${from}-${to}`} data-unread={kind}>
        {/* 空行だけの部分も 1 行分の高さになるよう、幅の無い文字を足す */}
        {`${lines.slice(from, to).join("\n")}\u200b`}
      </div>
    ));
  }, [content, marks]);
  return (
    <div
      ref={layerRef}
      aria-hidden
      data-testid="source-unread"
      className={`source-unread ${TEXT_CLASS} absolute inset-0 overflow-hidden whitespace-pre-wrap break-words pointer-events-none`}
      style={{ color: "transparent" }}
    >
      {parts}
    </div>
  );
}

export function SourceEditor({
  tabId,
  content,
  onChange,
  containerRef,
  onScroll,
  matches,
  currentMatch = 0,
  marks = null,
}: SourceEditorProps) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const textRef = containerRef ?? ownRef;
  const layerRef = useRef<HTMLDivElement>(null);
  const unreadRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => matches ?? [], [matches]);

  const traceLayerRef = useRef<HTMLDivElement>(null);
  const scrolledTraceRef = useRef(0);
  const traceValue = useTraceStore((s) => s.value);
  const traceSeq = useTraceStore((s) => s.jumpSeq);
  const tracePlace = useTraceStore((s) => (tabId ? currentPlace(s, tabId) : null));
  const traces = useMemo((): TextRange[] => {
    if (traceValue === null) return [];
    return Array.from(content.matchAll(valueRegex(traceValue)), (m) => ({
      start: m.index,
      end: m.index + traceValue.length,
    }));
  }, [content, traceValue]);
  const currentTrace = useMemo(() => {
    if (tracePlace?.kind !== "line") return -1;
    return traces.findIndex((t) => content.slice(0, t.start).split("\n").length - 1 === tracePlace.line);
  }, [content, traces, tracePlace]);

  const syncLayer = () => {
    const el = textRef.current;
    if (!el) return;
    for (const layer of [layerRef.current, unreadRef.current, traceLayerRef.current]) {
      if (!layer) continue;
      // スクロールバーの分だけ狭くなる幅も合わせないと、折り返しの位置がずれる
      layer.style.width = `${el.clientWidth}px`;
      layer.scrollTop = el.scrollTop;
    }
  };

  useLayoutEffect(syncLayer);

  const position = shown[currentMatch]?.start;
  useLayoutEffect(() => {
    const el = textRef.current;
    const mark = layerRef.current?.querySelector<HTMLElement>("[data-current]");
    if (!el || !mark || position === undefined) return;
    const top = mark.offsetTop;
    if (top < el.scrollTop || top + mark.offsetHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = top - el.clientHeight / 2;
    }
  }, [position, textRef]);

  const blockAt = (line: number) => unreadRef.current?.querySelector<HTMLElement>(`[data-lines="${line}-${line + 1}"]`);
  useMarkViewport(
    marks?.tabId ?? "",
    marks
      ? {
          visible: () => {
            const view = textRef.current?.getBoundingClientRect();
            if (!view) return [];
            const units = marks.lineOfUnit.flatMap((line, unit) => {
              const block = markOfRow(marks.unread, unit) ? blockAt(line) : null;
              return block && isLineOnScreen(block, line, view) ? [unit] : [];
            });
            return positionsOfRows(marks.unread, units);
          },
          idOf: marks.idOf,
          reveal: (position) => {
            const el = textRef.current;
            const block = blockAt(marks.lineAt(position));
            if (el && block) el.scrollTop = block.offsetTop - el.clientHeight / 2;
          },
        }
      : null
  );

  useLayoutEffect(() => {
    const el = textRef.current;
    const mark = traceLayerRef.current?.querySelector<HTMLElement>("[data-current]");
    // 編集で一致の位置が変わっても、引き戻さない
    if (!el || !mark || scrolledTraceRef.current === traceSeq) return;
    scrolledTraceRef.current = traceSeq;
    el.scrollTop = mark.offsetTop - el.clientHeight / 2;
  }, [traceSeq, currentTrace, textRef]);

  return (
    <div className="relative w-full h-full" style={{ backgroundColor: "var(--viewer-bg)" }}>
      {marks && <UnreadLayer content={content} marks={marks} layerRef={unreadRef} />}
      {traces.length > 0 && (
        <MatchLayer content={content} matches={traces} current={currentTrace} layerRef={traceLayerRef} kind="trace" />
      )}
      {shown.length > 0 && (
        <MatchLayer content={content} matches={shown} current={currentMatch} layerRef={layerRef} kind="search" />
      )}
      <textarea
        ref={textRef}
        data-place-scroll
        value={content}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          syncLayer();
          onScroll?.(e);
        }}
        spellCheck={false}
        className={`${TEXT_CLASS} relative block resize-none outline-none`}
        style={{
          backgroundColor: "transparent",
          color: "var(--text-primary)",
        }}
      />
    </div>
  );
}
