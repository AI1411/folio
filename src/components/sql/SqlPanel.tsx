import { useEffect, useRef } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { isImeKey } from "../../lib/keyboard";
import { useSettingsStore } from "../../stores/settingsStore";
import { isTableTab, useSqlStore } from "../../stores/sqlStore";
import { useTabStore } from "../../stores/tabStore";
import { showError, showInfo } from "../../stores/toastStore";
import { SQL_CHART, toggleChart, useChartStore } from "../../stores/chartStore";
import { ChartView } from "../chart/ChartView";
import { SqlResultTable } from "./SqlResultTable";
import { SqlTableList } from "./SqlTableList";

const buttonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };

/** グラフを出すときの、パネルの高さの下限 */
const CHART_PANEL_HEIGHT = 520;

/** 開いている表に SQL を実行するパネル。画面の下に出る */
export function SqlPanel() {
  const { height, query, busy, error, result } = useSqlStore();
  const { setQuery, setHeight, refresh, run, cancel, close, exportResult } = useSqlStore.getState();
  const chartOpen = useChartStore((s) => s.open[SQL_CHART] ?? false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // タブの開閉、再読み込み、区切り文字の設定で、表の一覧が変わる
  const delimiter = useSettingsStore((s) => s.csvSettings.defaultDelimiter);
  const openFiles = useTabStore((s) =>
    s.tabs.filter(isTableTab).map((t) => `${t.filePath}\0${t.reloadCount}`).join("\n")
  );
  useEffect(() => {
    void refresh();
  }, [openFiles, delimiter, refresh]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  /** 範囲を選んでいれば、その部分だけを実行する */
  const execute = () => {
    const el = inputRef.current;
    const selected = el ? query.slice(el.selectionStart, el.selectionEnd) : "";
    void run(selected.trim() ? selected : query);
  };

  const insert = (text: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? query.length;
    const end = el?.selectionEnd ?? query.length;
    const space = start > 0 && !/[\s(,.]$/.test(query.slice(0, start)) ? " " : "";
    setQuery(query.slice(0, start) + space + text + query.slice(end));
    const caret = start + space.length + text.length;
    // 入力欄に新しい文字が入ってから、カーソルを置き直す
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };

  const handleExport = async () => {
    try {
      const outputPath = await save({
        filters: [{ name: "CSV", extensions: ["csv", "tsv"] }],
        defaultPath: "result.csv",
      });
      if (outputPath && (await exportResult(outputPath))) showInfo("結果を書き出しました");
    } catch (err) {
      showError(`書き出しに失敗しました: ${String(err)}`);
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const startY = e.clientY;
    const startHeight = panelRef.current?.offsetHeight ?? height;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setHeight(startHeight + startY - ev.clientY);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const status = busy
    ? busy === "run" ? "実行中…" : "書き出し中…"
    : result
      ? [
          result.truncated
            ? `先頭の ${result.rows.length.toLocaleString()} 行を表示（書き出しは全行）`
            : `${result.rows.length.toLocaleString()} 行`,
          `${result.elapsed_ms.toLocaleString()} ms`,
        ].join("・")
      : "";

  return (
    <section
      ref={panelRef}
      aria-label="SQL"
      className="shrink-0 flex flex-col border-t relative"
      style={{ height, maxHeight: "80%", borderColor: "var(--border-color)", backgroundColor: "var(--viewer-bg)" }}
    >
      <div
        onPointerDown={startResize}
        className="absolute -top-1 left-0 right-0 h-2 cursor-row-resize z-30"
        aria-hidden
      />
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 border-b"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        <span className="text-xs font-semibold">SQL</span>
        {busy ? (
          <button onClick={cancel} className={buttonClass} style={buttonStyle}>中止</button>
        ) : (
          <button
            onClick={execute}
            disabled={!query.trim()}
            className="text-xs px-2 h-6 rounded font-medium shrink-0 disabled:opacity-40"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            title="実行 (⌘Return)"
          >
            実行
          </button>
        )}
        <span role="status" className="text-xs truncate flex-1" style={{ color: "var(--text-secondary)" }}>
          {status}
        </span>
        <button
          onClick={() => {
            // 今の高さでは、入力欄の下にグラフを描く場所が残らない
            if (!chartOpen) setHeight(Math.max(height, CHART_PANEL_HEIGHT));
            toggleChart(SQL_CHART);
          }}
          disabled={!result}
          aria-pressed={chartOpen}
          className={buttonClass}
          style={chartOpen ? { ...buttonStyle, color: "var(--accent)" } : buttonStyle}
        >
          グラフ
        </button>
        <button
          onClick={() => void handleExport()}
          disabled={!result || busy !== null}
          className={buttonClass}
          style={buttonStyle}
        >
          CSVエクスポート
        </button>
        <button onClick={close} aria-label="SQL パネルを閉じる" className="px-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          ×
        </button>
      </div>
      <div className="flex flex-1 min-h-0">
        <SqlTableList onInsert={insert} />
        <div className="flex-1 min-w-0 flex flex-col">
          <textarea
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeKey(e.nativeEvent)) {
                e.preventDefault();
                execute();
              }
            }}
            aria-label="SQL を入力"
            placeholder="SELECT 列, SUM(列) FROM 表 GROUP BY 列"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="w-full h-28 shrink-0 px-3 py-2 font-mono text-[0.929rem] resize-none outline-none border-b"
            style={{ backgroundColor: "var(--viewer-bg)", borderColor: "var(--border-color)", color: "var(--text-primary)" }}
          />
          {error && (
            <div role="alert" className="px-3 py-1.5 text-xs shrink-0 break-words" style={{ color: "var(--danger)" }}>
              {error}
            </div>
          )}
          {result && chartOpen ? (
            <ChartView
              chartKey={SQL_CHART}
              table={result}
              partial={result.truncated ? `先頭の ${result.rows.length.toLocaleString()} 行だけのグラフです。GROUP BY でまとめると、すべての行から作れます` : null}
              fileName="result"
            />
          ) : result ? (
            // 結果が変わるたびに、並べ替えや列幅を初めからにする
            <SqlResultTable key={result.id} result={result} />
          ) : (
            !error && (
              <div className="px-3 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
                ⌘Return で実行します。元のファイルは変更しません。
              </div>
            )
          )}
        </div>
      </div>
    </section>
  );
}
