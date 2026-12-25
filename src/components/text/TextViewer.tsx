import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TextResult } from "../../types";
import { readText } from "../../lib/textCommands";
import { errorMessage } from "../../lib/errorUtils";
import { rainbowTransformer } from "../../lib/rainbowJson";
import { getHighlighter } from "../../lib/highlighter";
import { jumpPlace, notifyJumpMissed } from "../../lib/searchJump";
import { markTextMatches, type TextMatch } from "../../lib/textSearch";
import { clearSearchMarks } from "../../lib/searchHighlight";
import { keepScroll, keptScroll } from "../../lib/scrollMemory";
import { hashUnit, markOfRow, positionsOfRows } from "../../lib/readMarks";
import { useReadMarksStore } from "../../stores/readMarksStore";
import { useSearchStore } from "../../stores/searchStore";
import { showWarning } from "../../stores/toastStore";
import { isTreePath } from "../../lib/dataTree";
import { useTraceStore } from "../../stores/traceStore";
import { useTreeStore } from "../../stores/treeStore";
import { useIsDark } from "../../hooks/useIsDark";
import { useMarkViewport } from "../../hooks/useMarkViewport";
import { TreeViewer } from "./TreeViewer";
import { isJsonPath, isLogPath, languageFor, parseLogLine, prettyJson, type LogLevel } from "../../lib/textFormats";

interface Props {
  /** ツリー表示の開閉などを、再読み込みの後も引き継ぐための目印 */
  tabId?: string;
  filePath: string;
  isActive?: boolean;
  /** 増えるたびに、ファイルを読み直す */
  reloadCount?: number;
}

/** これを超えると色付けをやめて素のテキストで出す (描画が重くなるため) */
const HIGHLIGHT_MAX_CHARS = 300_000;

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; result: TextResult };

const LEVEL_COLOR: Record<LogLevel, string> = {
  error: "var(--danger)",
  warn: "var(--warn)",
  info: "var(--info)",
  debug: "var(--text-secondary)",
};

/** 追記されたログを読み直したとき、変わっていない行の描き直しを省く */
const Line = memo(function Line({ line, log }: { line: string; log: boolean }) {
  // 改行は行の外に置く。中に入れると、全部の行が横に並んだ幅になってしまう
  return (
    <>
      {log ? <LogLineView line={line} /> : <span className="line">{line}</span>}
      {"\n"}
    </>
  );
});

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

/** 画面に出ている行の番号。行は上から順に並んでいるので、二分探索で両端を探す */
function linesOnScreen(body: HTMLElement): number[] {
  const lineEls = body.querySelectorAll(".line");
  const view = body.getBoundingClientRect();
  const firstBelow = (y: number) => {
    let low = 0;
    let high = lineEls.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (lineEls[mid].getBoundingClientRect().bottom > y) high = mid;
      else low = mid + 1;
    }
    return low;
  };
  const from = firstBelow(view.top);
  const to = Math.min(firstBelow(view.bottom), lineEls.length);
  return Array.from({ length: Math.max(to - from, 0) }, (_, i) => from + i);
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

export function TextViewer({ filePath, tabId = filePath, isActive = true, reloadCount = 0 }: Props) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [wrap, setWrap] = useState(false);
  const [pretty, setPretty] = useState(false);
  const [highlighted, setHighlighted] = useState<{
    src: string;
    lang: string;
    pretty: boolean;
    /** null なら色付けできなかった */
    html: string | null;
  } | null>(null);
  /** 検索の目印で書き換えた本文を React に差分更新させないよう、増やして作り直す */
  const [bodySeq, setBodySeq] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const markedBodyRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    readText(filePath)
      .then((result) => {
        if (cancelled) return;
        setState((prev) =>
          prev.status === "ready" && prev.result.text === result.text && prev.result.encoding === result.encoding
            ? prev
            : { status: "ready", result }
        );
        if (markedBodyRef.current) {
          markedBodyRef.current = null;
          setBodySeq((n) => n + 1);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        // 読み直せなかったら、読めていた内容を残す
        setState((prev) => (prev.status === "ready" ? prev : { status: "error", message: errorMessage(e) }));
        if (reloadCount > 0) showWarning(`最新の内容を読み込めませんでした: ${errorMessage(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath, reloadCount]);

  const raw = state.status === "ready" ? state.result.text : "";
  const truncated = state.status === "ready" && state.result.truncated;
  const prettyText = useMemo(
    () => (isJsonPath(filePath) && !truncated ? prettyJson(raw) : null),
    [filePath, raw, truncated],
  );
  const shown = pretty && prettyText !== null ? prettyText : raw;
  const lang = languageFor(filePath);
  const logMode = isLogPath(filePath);
  const dark = useIsDark();

  useEffect(() => {
    let cancelled = false;
    if (!lang || !shown || shown.length > HIGHLIGHT_MAX_CHARS) return;
    (async () => {
      const hl = await getHighlighter();
      if (!hl.getLoadedLanguages().includes(lang)) await hl.loadLanguage(lang as never);
      const out = hl.codeToHtml(shown, {
        lang,
        theme: dark ? "folio-dark" : "folio-light",
        transformers: lang === "json" || lang === "jsonc" ? [rainbowTransformer(dark)] : [],
      });
      if (!cancelled) setHighlighted({ src: shown, lang, pretty, html: out });
    })().catch(() => {
      // 色付けできなくても素のテキストで読める
      if (!cancelled) setHighlighted({ src: shown, lang, pretty, html: null });
    });
    return () => {
      cancelled = true;
    };
  }, [shown, lang, dark, pretty]);

  // 整形を切り替えた直後には古い結果を出さない。ファイルを読み直したときは、新しい色付けが
  // できるまで前の内容を出しておく (素のテキストを挟むと、更新のたびにちらつく)
  const usable =
    highlighted?.lang === lang && highlighted.pretty === pretty && shown.length <= HIGHLIGHT_MAX_CHARS
      ? highlighted
      : null;
  const html = usable && (usable.src === shown || usable.html) ? usable.html : null;
  /** 今の本文の元になった内容 */
  const bodySrc = html && usable ? usable.src : shown;
  const lines = useMemo(() => (html ? null : shown.split("\n")), [html, shown]);
  // React は渡すオブジェクトが変わるたびに innerHTML を入れ直し、検索の目印を消してしまう
  const content = useMemo(() => (html ? { __html: html } : null), [html]);

  const ready = state.status === "ready";
  const canShowTree = ready && !truncated && isTreePath(filePath);
  const showTree = useTreeStore((s) => s.tabs[tabId]?.shown ?? false) && canShowTree;

  // ── スクロール位置 ──
  const bodyKey = `${html ? "html" : "plain"}-${pretty}-${bodySeq}`;
  const atEndRef = useRef(false);
  const shownBodyRef = useRef<{ el: HTMLElement; pretty: boolean } | null>(null);
  const isAtEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop < 8;
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const prev = shownBodyRef.current;
    shownBodyRef.current = { el, pretty };
    if (prev?.el !== el && (!prev || prev.pretty === pretty)) {
      // 作り直した本文を、読んでいた位置から見せる
      const kept = keptScroll(tabId);
      el.scrollTop = kept?.top ?? 0;
      el.scrollLeft = kept?.left ?? 0;
    }
    // ログの末尾を見ているときは、追記された行を追いかける
    if (prev && atEndRef.current) el.scrollTop = el.scrollHeight;
    atEndRef.current = logMode && isAtEnd(el);
  }, [tabId, state.status, showTree, content, lines, bodyKey, pretty, logMode]);

  // ── 検索 ──
  /** 今の検索を始めたときの内容。ファイルの読み直しで変わったのかを見分ける */
  const searchedRef = useRef<{ key: string; src: string } | null>(null);
  const skipMatchScrollRef = useRef(false);
  const matchesRef = useRef<TextMatch[]>([]);
  const searchQuery = useSearchStore((s) => (s.isOpen ? s.query : ""));
  const searchUseRegex = useSearchStore((s) => s.options.useRegex);
  const searchCaseSensitive = useSearchStore((s) => s.options.caseSensitive);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const jumpSeq = useSearchStore((s) => s.jumpSeq);

  // 検索結果の行番号は元の内容で数えているので、整形した表示のままでは合わない
  const [handledJumpSeq, setHandledJumpSeq] = useState(0);
  if (isActive && handledJumpSeq !== jumpSeq) {
    setHandledJumpSeq(jumpSeq);
    if (pretty && jumpPlace(filePath, "line")) setPretty(false);
  }

  // ツリーでは行を指せないので、テキスト表示に戻す
  useEffect(() => {
    if (!isActive) return;
    const tree = useTreeStore.getState().tabs[tabId];
    if (tree?.shown && jumpSeq > tree.shownAtJump && jumpPlace(filePath, "line")) {
      useTreeStore.getState().setShown(tabId, false);
    }
  }, [isActive, tabId, filePath, jumpSeq]);

  // 同じ値を追って移ってきたときも、行で指せる表示にする
  const traceJumping = useTraceStore((s) => s.jumping && s.current?.tabId === tabId);
  if (isActive && traceJumping && pretty) setPretty(false);
  useEffect(() => {
    if (isActive && traceJumping && showTree) useTreeStore.getState().setShown(tabId, false);
  }, [isActive, tabId, traceJumping, showTree]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !isActive || !ready) return;
    clearSearchMarks(el);
    const matches = markTextMatches(el, searchQuery, {
      useRegex: searchUseRegex,
      caseSensitive: searchCaseSensitive,
    });
    matchesRef.current = matches;
    if (matches.length > 0) markedBodyRef.current = el;

    // ファイルの読み直しで中身が変わっただけなら、指している一致も読んでいる場所も変えない
    const key = JSON.stringify([searchQuery, searchUseRegex, searchCaseSensitive, jumpSeq, pretty, showTree]);
    const sameSearch = searchedRef.current?.key === key;
    if (!sameSearch) searchedRef.current = { key, src: bodySrc };
    skipMatchScrollRef.current = searchedRef.current?.src !== bodySrc;
    let index = sameSearch
      ? Math.max(0, Math.min(useSearchStore.getState().currentMatchIndex, matches.length - 1))
      : 0;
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
    isActive, ready, showTree, content, lines, bodySeq, bodySrc, pretty, truncated, filePath,
    searchQuery, searchUseRegex, searchCaseSensitive, jumpSeq,
  ]);

  // 上の効果が目印を作り直した後にも走るよう、依存をそろえている
  useEffect(() => {
    if (!isActive) return;
    const current = matchesRef.current[useSearchStore.getState().currentMatchIndex];
    if (!current) return;
    current.marks.forEach((m) => m.setAttribute("data-current", "true"));
    if (!skipMatchScrollRef.current) current.marks[0]?.scrollIntoView({ block: "center", inline: "nearest" });
    skipMatchScrollRef.current = false;
    return () => current.marks.forEach((m) => m.removeAttribute("data-current"));
  }, [
    isActive, ready, showTree, content, lines, bodySeq, bodySrc, pretty, searchQuery, searchUseRegex, searchCaseSensitive,
    jumpSeq, currentMatchIndex,
  ]);

  // ── 行番号の指定 (main.rs:120) ──
  const scrolledRef = useRef<{ seq: number; el: HTMLElement; src: string } | null>(null);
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
    // タブを戻したときやファイルを読み直したときに、読んでいた位置から引き戻さない
    const last = scrolledRef.current;
    // 行き先 (jumpPlace) と同じく今の値を読む。描画したときの値だと、同じ移動で 2 度スクロールすることがある
    const seq = useSearchStore.getState().jumpSeq;
    scrolledRef.current = { seq, el, src: bodySrc };
    if (last?.seq === seq && (last.el === el || last.src !== bodySrc)) return;
    target?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [
    isActive, ready, showTree, content, lines, bodySeq, bodySrc, pretty, truncated, filePath, searchQuery, jumpSeq,
  ]);

  // ── 前回読んだ後の変化の印 ──
  const marks = useReadMarksStore((s) => s.tabs[tabId]);
  const units = useMemo(() => (ready ? raw.split(/\r?\n/).map(hashUnit) : null), [ready, raw]);
  useEffect(() => {
    if (units) void useReadMarksStore.getState().load(tabId, { path: filePath, part: "" }, { units });
  }, [tabId, filePath, units]);

  // 整形やツリーの表示には元の行が無いので、印はテキスト表示だけに付ける
  const marksShown = marks && !pretty && !showTree && bodySrc === raw && marks.total === units?.length ? marks : null;
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.querySelectorAll("[data-unread]").forEach((line) => line.removeAttribute("data-unread"));
    if (!marksShown) return;
    el.querySelectorAll(".line").forEach((line, i) => {
      const kind = markOfRow(marksShown, i);
      if (kind) line.setAttribute("data-unread", kind);
    });
  }, [marksShown, content, lines, bodyKey]);

  const [revealing, setRevealing] = useState<{ line: number } | null>(null);
  useEffect(() => {
    if (!revealing || pretty || showTree) return;
    const lineEls = bodyRef.current?.querySelectorAll(".line");
    lineEls?.[Math.min(revealing.line, lineEls.length - 1)]?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [revealing, pretty, showTree]);

  useMarkViewport(
    tabId,
    marks
      ? {
          visible: () =>
            marksShown && bodyRef.current ? positionsOfRows(marksShown, linesOnScreen(bodyRef.current)) : [],
          idOf: (position) => units?.[position],
          reveal: (position) => {
            setPretty(false);
            if (showTree) useTreeStore.getState().setShown(tabId, false);
            setRevealing({ line: position });
          },
        }
      : null
  );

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
          key={bodyKey}
          onScroll={(e) => {
            const el = e.currentTarget;
            atEndRef.current = logMode && isAtEnd(el);
            keepScroll(tabId, { top: el.scrollTop, left: el.scrollLeft });
          }}
          className={`text-viewer flex-1 overflow-auto${wrap ? " text-viewer-wrap" : ""}`}
          data-testid="text-viewer-body"
          data-trace="text"
          data-trace-lines={pretty ? undefined : true}
        >
          {content ? (
            <div dangerouslySetInnerHTML={content} />
          ) : (
            <pre>
              <code>
                {lines!.map((line, i) => (
                  <Line key={i} line={line} log={logMode} />
                ))}
              </code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
