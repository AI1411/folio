import { useEffect, useRef, useState } from "react";
import type { SearchHit } from "../types";
import type { SearchOptions } from "../stores/searchStore";
import { useFolderSearchStore } from "../stores/folderSearchStore";
import { MAX_TOTAL_HITS } from "../lib/folderSearch";
import { isImeKey } from "../lib/keyboard";
import { FileTypeIcon } from "./FileTypeIcon";

/** 入力が止まってから検索を始めるまでの時間 (ミリ秒)。1 文字ごとに全ファイルを読み直さないため */
const DEBOUNCE_MS = 400;

export type OpenHit = (path: string, hit: SearchHit, query: string, options: SearchOptions) => void;

interface Props {
  root: string | null;
  /** 変わるたびに入力欄へフォーカスを移す */
  focusSeq: number;
  onOpenHit: OpenHit;
}

function placeLabel({ place }: SearchHit): string {
  switch (place.kind) {
    case "page":
      return `p.${place.pageIndex + 1}`;
    case "line":
      return `${place.line + 1} 行`;
    case "cell": {
      if (place.sheet !== null) return `${place.sheet} ${place.column}${(place.row ?? 0) + 1}`;
      const row = place.row === null ? "見出し" : `${place.row + 1} 行`;
      return place.column && place.row !== null ? `${row}・${place.column}` : row;
    }
  }
}

function OptionButton(props: { active: boolean; title: string; onClick: () => void; children: string }) {
  return (
    <button
      aria-pressed={props.active}
      aria-label={props.title}
      title={props.title}
      onClick={props.onClick}
      className="text-xs px-1.5 h-6 rounded border shrink-0"
      style={{
        borderColor: props.active ? "var(--accent)" : "var(--border)",
        color: props.active ? "var(--accent)" : "var(--text-secondary)",
      }}
    >
      {props.children}
    </button>
  );
}

export function FolderSearchPanel({ root, focusSeq, onOpenHit }: Props) {
  const { query, options, status, error, progress, searched } = useFolderSearchStore();
  const { setQuery, setOptions, search, searchIfChanged, stop } = useFolderSearchStore.getState();
  // 変換中の読みで検索しない
  const [composing, setComposing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  useEffect(() => {
    if (!root || composing) return;
    const timer = setTimeout(() => searchIfChanged(root), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [root, query, options, composing, searchIfChanged]);

  const moveFocus = (e: React.KeyboardEvent, step: 1 | -1) => {
    // 畳んだファイルの結果は飛ばす
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("details[open] [data-hit]") ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const next = items.indexOf(document.activeElement as HTMLElement) + step;
    if (next < 0) inputRef.current?.focus();
    else items[Math.min(next, items.length - 1)].focus();
  };

  const hitCount = progress?.results.reduce((n, r) => n + r.hits.length, 0) ?? 0;
  const muted = { color: "var(--text-secondary)" };

  return (
    <div
      className="flex-1 flex flex-col min-h-0 text-[0.929rem]"
      onKeyDown={(e) => {
        if (isImeKey(e.nativeEvent)) return;
        if (e.key === "ArrowDown") moveFocus(e, 1);
        else if (e.key === "ArrowUp") moveFocus(e, -1);
      }}
    >
      <div className="flex items-center gap-1 px-3 pb-2 shrink-0">
        <input
          ref={inputRef}
          type="search"
          value={query}
          disabled={!root}
          onChange={(e) => setQuery(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !isImeKey(e.nativeEvent) && root) void search(root);
          }}
          placeholder="フォルダ内を検索"
          aria-label="フォルダ内を検索"
          className="flex-1 min-w-0 h-6 text-xs px-2 rounded border outline-none focus:border-[var(--accent)]"
          style={{
            backgroundColor: "var(--viewer-bg)",
            borderColor: "var(--border)",
            color: "var(--text-primary)",
          }}
        />
        <OptionButton
          active={options.caseSensitive}
          title="大文字と小文字を区別"
          onClick={() => setOptions({ ...options, caseSensitive: !options.caseSensitive })}
        >
          Aa
        </OptionButton>
        <OptionButton
          active={options.useRegex}
          title="正規表現"
          onClick={() => setOptions({ ...options, useRegex: !options.useRegex })}
        >
          .*
        </OptionButton>
      </div>

      {!root && (
        <div className="px-3 py-2 text-xs leading-relaxed" style={muted}>
          フォルダを開くと、中のファイルをまとめて検索できます。
        </div>
      )}

      {status !== "idle" && (
        <div className="flex items-center gap-2 px-3 pb-1.5 text-xs shrink-0" style={muted}>
          {error ? (
            <span role="alert" style={{ color: "var(--danger)" }}>{error}</span>
          ) : (
            <span role="status" className="flex-1">
              {[
                status === "running" && `検索中 ${progress?.searched ?? 0} / ${progress?.total ?? "…"}`,
                status === "stopped" && "中止しました",
                hitCount > 0 &&
                  `${progress!.results.length.toLocaleString()} ファイルに ${hitCount.toLocaleString()} 件`,
                hitCount === 0 && status === "done" && "見つかりませんでした",
              ]
                .filter(Boolean)
                .join("・")}
            </span>
          )}
          {status === "running" && (
            <button onClick={stop} className="shrink-0 underline">
              中止
            </button>
          )}
        </div>
      )}

      <div ref={listRef} className="flex-1 overflow-y-auto pb-2">
        {progress?.hitsTruncated && (
          <div className="px-3 py-1 text-xs" style={{ color: "var(--accent)" }}>
            {MAX_TOTAL_HITS.toLocaleString()} 件で打ち切りました。検索語を長くすると絞り込めます
          </div>
        )}
        {progress?.filesTruncated && (
          <div className="px-3 py-1 text-xs" style={{ color: "var(--accent)" }}>
            ファイルが多いため、先頭の {progress.total.toLocaleString()} 個だけを検索しています
          </div>
        )}
        {searched &&
          progress?.results.map(({ file, hits, truncated }) => {
            const slash = file.relative.lastIndexOf("/");
            return (
              <details key={file.path} open>
                <summary
                  className="flex items-center gap-1.5 h-6 px-2 cursor-default select-none sticky top-0"
                  style={{ backgroundColor: "var(--sidebar-bg)" }}
                  title={file.path}
                >
                  <FileTypeIcon filePath={file.relative} />
                  <span className="truncate shrink-0 max-w-[70%]">{file.relative.slice(slash + 1)}</span>
                  <span className="truncate flex-1 text-xs" style={muted}>
                    {slash >= 0 ? file.relative.slice(0, slash) : ""}
                  </span>
                  <span className="text-xs" style={muted}>
                    {hits.length}
                    {truncated && "+"}
                  </span>
                </summary>
                {hits.map((hit, i) => {
                  const id = `${file.path}\n${i}`;
                  return (
                    <button
                      key={i}
                      data-hit
                      onClick={() => {
                        setSelected(id);
                        onOpenHit(file.path, hit, searched.query, searched.options);
                      }}
                      className="block w-full text-left pl-9 pr-2 py-0.5 cursor-default outline-none hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
                      style={selected === id ? { boxShadow: "inset 2px 0 0 var(--accent)" } : undefined}
                    >
                      <span className="block truncate text-[0.786rem]" style={muted}>
                        {placeLabel(hit)}
                      </span>
                      <span className="block truncate">
                        {hit.before}
                        <mark data-search-match>{hit.matched}</mark>
                        {hit.after}
                      </span>
                    </button>
                  );
                })}
              </details>
            );
          })}
        {progress && progress.failed.length > 0 && (
          <details className="px-3 pt-2 text-xs" style={muted}>
            <summary>検索できなかったファイル {progress.failed.length} 件</summary>
            {progress.failed.map(({ file, message }) => (
              <div key={file.path} className="pt-1 break-words" title={file.path}>
                {file.relative}: {message}
              </div>
            ))}
          </details>
        )}
      </div>
    </div>
  );
}
