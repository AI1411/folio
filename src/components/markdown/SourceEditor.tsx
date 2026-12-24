import React, { useLayoutEffect, useMemo, useRef } from "react";

export interface TextRange {
  start: number;
  end: number;
}

interface SourceEditorProps {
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
}: {
  content: string;
  matches: TextRange[];
  current: number;
  layerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const parts: React.ReactNode[] = [];
  let end = 0;
  matches.forEach((m, i) => {
    parts.push(content.slice(end, m.start));
    parts.push(
      <mark
        key={m.start}
        data-search-match="true"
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
      data-testid="source-matches"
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

  const syncLayer = () => {
    const el = textRef.current;
    const layer = layerRef.current;
    if (!el || !layer) return;
    // スクロールバーの分だけ狭くなる幅も合わせないと、折り返しの位置がずれる
    layer.style.width = `${el.clientWidth}px`;
    layer.scrollTop = el.scrollTop;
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

  return (
    <div className="relative w-full h-full" style={{ backgroundColor: "var(--viewer-bg)" }}>
      {shown.length > 0 && (
        <MatchLayer content={content} matches={shown} current={currentMatch} layerRef={layerRef} />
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
