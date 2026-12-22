import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { TextResult } from "../../types";
import { readText } from "../../lib/textCommands";
import { errorMessage } from "../../lib/errorUtils";
import { rainbowTransformer } from "../../lib/rainbowJson";
import { getHighlighter } from "../../lib/highlighter";
import { jumpPlace, notifyJumpMissed } from "../../lib/searchJump";
import { markTextMatches, type TextMatch } from "../../lib/textSearch";
import { clearSearchMarks } from "../../lib/searchHighlight";
import { useSearchStore } from "../../stores/searchStore";
import { isTreePath } from "../../lib/dataTree";
import { useTreeStore } from "../../stores/treeStore";
import { TreeViewer } from "./TreeViewer";
import { isJsonPath, isLogPath, languageFor, parseLogLine, prettyJson, type LogLevel } from "../../lib/textFormats";

interface Props {
  /** ツリー表示の開閉などを、再読み込みの後も引き継ぐための目印 */
  tabId?: string;
  filePath: string;
  isActive?: boolean;
}

/** これを超えると色付けをやめて素のテキストで出す (描画が重くなるため) */
const HIGHLIGHT_MAX_CHARS = 300_000;

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; result: TextResult };

const LEVEL_COLOR: Record<LogLevel, string> = {
  error: "#f87171",
  warn: "#fbbf24",
  info: "#60a5fa",
  debug: "var(--text-secondary)",
};

function LogLineView({ line }: { line: string }) {
  const { level, timestamp, rest } = parseLogLine(line);
  return (
    <span className="line" data-level={level ?? undefined}>
      <span style={{ color: "var(--text-secondary)", opacity: 0.8 }}>{timestamp}</span>
      <span style={level ? { color: LEVEL_COLOR[level], fontWeight: level === "error" ? 600 : undefined } : undefined}>
        {rest}
      </span>
    </span>
  );
}

function isDark(): boolean {
  const theme = document.documentElement.getAttribute("data-theme");
  if (theme) return theme === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function ToggleButton({
  active,
  onClick,
  children,
}: {
  /** 省略すると、切り替えではなく 1 回だけの操作になる */
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-pressed={active}
      onClick={onClick}
      className="px-2.5 h-6 rounded text-xs"
      style={{
        color: active ? "var(--accent-fg)" : "var(--text-secondary)",
        backgroundColor: active ? "var(--accent)" : "transparent",
        border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
      }}
    >
      {children}
    </button>
  );
}

export function TextViewer({ filePath, tabId = filePath, isActive = true }: Props) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [wrap, setWrap] = useState(false);
  const [pretty, setPretty] = useState(false);
  const [highlighted, setHighlighted] = useState<{ src: string; lang: string; html: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    readText(filePath)
      .then((result) => !cancelled && setState({ status: "ready", result }))
      .catch((e) => !cancelled && setState({ status: "error", message: errorMessage(e) }));
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  const raw = state.status === "ready" ? state.result.text : "";
  const truncated = state.status === "ready" && state.result.truncated;
  const prettyText = useMemo(
    () => (isJsonPath(filePath) && !truncated ? prettyJson(raw) : null),
    [filePath, raw, truncated],
  );
  const shown = pretty && prettyText !== null ? prettyText : raw;
  const lang = languageFor(filePath);
  const logMode = isLogPath(filePath);

  useEffect(() => {
    let cancelled = false;
    if (!lang || !shown || shown.length > HIGHLIGHT_MAX_CHARS) return;
    (async () => {
      const hl = await getHighlighter();
      if (!hl.getLoadedLanguages().includes(lang)) await hl.loadLanguage(lang as never);
      const dark = isDark();
      const out = hl.codeToHtml(shown, {
        lang,
        theme: dark ? "folio-dark" : "folio-light",
        transformers: lang === "json" || lang === "jsonc" ? [rainbowTransformer(dark)] : [],
      });
      if (!cancelled) setHighlighted({ src: shown, lang, html: out });
    })().catch(() => {}); // 色付けできなくても素のテキストで読める
    return () => {
      cancelled = true;
    };
  }, [shown, lang]);

  // 表示中の内容と一致する色付け結果だけを使う (整形の切替直後に古い結果を出さない)
  const html = highlighted && highlighted.src === shown && highlighted.lang === lang ? highlighted.html : null;
  const lines = useMemo(() => (html ? null : shown.split("\n")), [html, shown]);
  // React は渡すオブジェクトが変わるたびに innerHTML を入れ直し、検索の目印を消してしまう
  const content = useMemo(() => (html ? { __html: html } : null), [html]);

  // ── 検索 ──
  const bodyRef = useRef<HTMLDivElement>(null);
  const matchesRef = useRef<TextMatch[]>([]);
  const searchQuery = useSearchStore((s) => (s.isOpen ? s.query : ""));
  const searchUseRegex = useSearchStore((s) => s.options.useRegex);
  const searchCaseSensitive = useSearchStore((s) => s.options.caseSensitive);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const jumpSeq = useSearchStore((s) => s.jumpSeq);
  const ready = state.status === "ready";

  // 検索結果の行番号は元の内容で数えているので、整形した表示のままでは合わない
  const [handledJumpSeq, setHandledJumpSeq] = useState(0);
  if (isActive && handledJumpSeq !== jumpSeq) {
    setHandledJumpSeq(jumpSeq);
    if (pretty && jumpPlace(filePath, "line")) setPretty(false);
  }

  // ツリーでは行を指せないので、テキスト表示に戻す
  const canShowTree = ready && !truncated && isTreePath(filePath);
  const showTree = useTreeStore((s) => s.tabs[tabId]?.shown ?? false) && canShowTree;
  useEffect(() => {
    if (!isActive) return;
    const tree = useTreeStore.getState().tabs[tabId];
    if (tree?.shown && jumpSeq > tree.shownAtJump && jumpPlace(filePath, "line")) {
      useTreeStore.getState().setShown(tabId, false);
    }
  }, [isActive, tabId, filePath, jumpSeq]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !isActive || !ready) return;
    clearSearchMarks(el);
    const matches = markTextMatches(el, searchQuery, {
      useRegex: searchUseRegex,
      caseSensitive: searchCaseSensitive,
    });
    matchesRef.current = matches;

    let index = 0;
    const place = pretty ? null : jumpPlace(filePath, "line");
    if (place && searchQuery) {
      const found = matches.findIndex((m) => m.line === place.line);
      index = Math.max(found, 0);
      if (found < 0) {
        notifyJumpMissed(
          truncated
            ? "この箇所は先頭 5 MB より後ろにあるため表示できません"
            : "この箇所を表示できません。一致が多すぎるか、検索した後にファイルが変わっています"
        );
      }
    }
    useSearchStore.getState().setMatchCount(matches.length, index);
  }, [
    isActive, ready, showTree, content, lines, pretty, truncated, filePath,
    searchQuery, searchUseRegex, searchCaseSensitive, jumpSeq,
  ]);

  // 上の効果が目印を作り直した後にも走るよう、依存をそろえている
  useEffect(() => {
    if (!isActive) return;
    const current = matchesRef.current[useSearchStore.getState().currentMatchIndex];
    if (!current) return;
    current.marks.forEach((m) => m.setAttribute("data-current", "true"));
    current.marks[0]?.scrollIntoView({ block: "center", inline: "nearest" });
    return () => current.marks.forEach((m) => m.removeAttribute("data-current"));
  }, [
    isActive, ready, showTree, content, lines, searchQuery, searchUseRegex, searchCaseSensitive, jumpSeq,
    currentMatchIndex,
  ]);

  // ── 行番号の指定 (main.rs:120) ──
  const scrolledRef = useRef<{ seq: number; el: HTMLElement } | null>(null);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !isActive || !ready) return;
    el.querySelector("[data-target-line]")?.removeAttribute("data-target-line");
    const place = pretty || searchQuery ? null : jumpPlace(filePath, "line");
    if (!place) return;
    const lineEls = el.querySelectorAll(".line");
    const target = lineEls[Math.min(place.line, lineEls.length - 1)];
    target?.setAttribute("data-target-line", "true");
    if (place.line >= lineEls.length) {
      notifyJumpMissed(
        truncated
          ? "この行は先頭 5 MB より後ろにあるため表示できません"
          : `このファイルは ${lineEls.length.toLocaleString()} 行までです`
      );
    }
    // タブを戻したときなどに、読んでいた位置から引き戻さない
    if (scrolledRef.current?.seq === jumpSeq && scrolledRef.current.el === el) return;
    scrolledRef.current = { seq: jumpSeq, el };
    target?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [isActive, ready, showTree, content, lines, pretty, truncated, filePath, searchQuery, jumpSeq]);

  if (state.status === "loading") {
    return (
      <div className="flex-1 flex items-center justify-center text-sm" style={{ color: "var(--text-secondary)", backgroundColor: "var(--viewer-bg)" }}>
        読み込み中…
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div role="alert" className="flex-1 flex items-center justify-center text-sm" style={{ color: "var(--text-secondary)", backgroundColor: "var(--viewer-bg)" }}>
        {state.message}
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: "var(--viewer-bg)" }}>
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 text-xs"
        style={{ backgroundColor: "var(--toolbar-bg)", borderBottom: "1px solid var(--border)", color: "var(--text-secondary)" }}
      >
        {canShowTree && (
          <ToggleButton active={showTree} onClick={() => useTreeStore.getState().setShown(tabId, !showTree, jumpSeq)}>
            ツリー
          </ToggleButton>
        )}
        {showTree ? (
          <>
            <ToggleButton onClick={() => useTreeStore.getState().openAll(tabId)}>すべて開く</ToggleButton>
            <ToggleButton onClick={() => useTreeStore.getState().closeAll(tabId)}>すべて閉じる</ToggleButton>
          </>
        ) : (
          <>
            <ToggleButton active={wrap} onClick={() => setWrap((v) => !v)}>折り返し</ToggleButton>
            {prettyText !== null && (
              <ToggleButton active={pretty} onClick={() => setPretty((v) => !v)}>JSON を整形</ToggleButton>
            )}
          </>
        )}
        <span className="ml-auto">
          {state.result.encoding} · {shown.split("\n").length.toLocaleString()} 行
        </span>
      </div>
      {truncated && (
        <div className="px-3 py-1.5 text-xs shrink-0" style={{ color: "var(--accent)", borderBottom: "1px solid var(--border)" }}>
          ファイルが大きいため、先頭 5 MB だけを表示しています
        </div>
      )}
      {showTree ? (
        <TreeViewer tabId={tabId} filePath={filePath} text={raw} isActive={isActive} />
      ) : (
        <div
          ref={bodyRef}
          // 検索の目印で書き換えた本文を React に差分更新させないよう、内容が変わったら作り直す
          key={`${html ? "html" : "plain"}-${pretty}`}
          className={`text-viewer flex-1 overflow-auto${wrap ? " text-viewer-wrap" : ""}`}
          data-testid="text-viewer-body"
        >
          {content ? (
            <div dangerouslySetInnerHTML={content} />
          ) : (
            <pre>
              <code>
                {lines!.map((line, i) => (
                  // 改行は行の外に置く。中に入れると、全部の行が横に並んだ幅になってしまう
                  <Fragment key={i}>
                    {logMode ? <LogLineView line={line} /> : <span className="line">{line}</span>}
                    {"\n"}
                  </Fragment>
                ))}
              </code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
