import React, { useLayoutEffect, useMemo, useRef } from "react";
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

export function SourceEditor({
  tabId,
  content,
  onChange,
  containerRef,
  onScroll,
  matches,
  currentMatch = 0,
}: SourceEditorProps) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const textRef = containerRef ?? ownRef;
  const layerRef = useRef<HTMLDivElement>(null);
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
    for (const layer of [layerRef.current, traceLayerRef.current]) {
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
      {traces.length > 0 && (
        <MatchLayer content={content} matches={traces} current={currentTrace} layerRef={traceLayerRef} kind="trace" />
      )}
      {shown.length > 0 && (
        <MatchLayer content={content} matches={shown} current={currentMatch} layerRef={layerRef} kind="search" />
      )}
      <textarea
        ref={textRef}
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
