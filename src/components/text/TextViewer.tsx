import { useEffect, useMemo, useState } from "react";
import type { TextResult } from "../../types";
import { readText } from "../../lib/textCommands";
import { errorMessage } from "../../lib/errorUtils";
import { rainbowTransformer } from "../../lib/rainbowJson";
import { getHighlighter } from "../../lib/highlighter";
import { isJsonPath, isLogPath, languageFor, parseLogLine, prettyJson, type LogLevel } from "../../lib/textFormats";

interface Props {
  filePath: string;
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
      {"\n"}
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
  active: boolean;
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

export function TextViewer({ filePath }: Props) {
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
        <ToggleButton active={wrap} onClick={() => setWrap((v) => !v)}>折り返し</ToggleButton>
        {prettyText !== null && (
          <ToggleButton active={pretty} onClick={() => setPretty((v) => !v)}>JSON を整形</ToggleButton>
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
      <div
        className={`text-viewer flex-1 overflow-auto${wrap ? " text-viewer-wrap" : ""}`}
        data-testid="text-viewer-body"
      >
        {html ? (
          <div dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <pre>
            <code>
              {lines!.map((line, i) =>
                logMode ? (
                  <LogLineView key={i} line={line} />
                ) : (
                  <span key={i} className="line">{line}{"\n"}</span>
                ),
              )}
            </code>
          </pre>
        )}
      </div>
    </div>
  );
}
