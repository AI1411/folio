import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { DiffPlaces } from "../../lib/passage";
import type { DiffResult, TableDiff } from "../../types";
import { DiffLines } from "./DiffLines";
import { DiffTable } from "./DiffTable";

const muted = { color: "var(--text-secondary)" };
export const diffButtonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
export const diffButtonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };

function tableSummary({ added, removed, changed, same }: TableDiff): string {
  const parts = [
    [changed, "変更"],
    [added, "追加"],
    [removed, "削除"],
  ].flatMap(([n, label]) => (n ? [`${label} ${n.toLocaleString()} 行`] : []));
  return [...parts, `同じ ${same.toLocaleString()} 行`].join("・");
}

const isUnchanged = (result: DiffResult): boolean =>
  result.kind === "text"
    ? result.lines.every((line) => line.same)
    : result.table.rows.length === 0 && result.table.columns.every((c) => c.change === "same");

interface Props {
  label: string;
  /** 比べた結果を読む。別の関数になるたびに読み直す。key は行の対応に使う列で、null なら自動で選ぶ */
  load: (key: string | null, asText: boolean) => Promise<DiffResult>;
  /** 省くと「〜との差分」 */
  title?: ReactNode;
  /** 表としても文字としても比べられるファイルか */
  canCompareTable: boolean;
  places: Omit<DiffPlaces, "base">;
  rightName: string;
  unchangedText: string;
  notice: string | null;
  /** 比べられなかったときに、理由に続けて出す文 */
  errorHint?: string | null;
  controls: ReactNode;
}

/** 差分の見出しと中身。ふだんの表示の上に重ねる */
export function DiffPane({ label, load, title, canCompareTable, places, rightName, unchangedText, notice, errorHint, controls }: Props) {
  const [key, setKey] = useState<string | null>(null);
  const [asText, setAsText] = useState(false);
  const [result, setResult] = useState<DiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    load(key, asText).then(
      (next) => {
        if (stale) return;
        setResult(next);
        setError(null);
      },
      (e: unknown) => {
        if (stale) return;
        setResult(null);
        setError(String(e));
      }
    );
    return () => {
      stale = true;
    };
  }, [load, key, asText]);

  const summary = useMemo(() => {
    if (!result) return "";
    if (result.kind === "table") return tableSummary(result.table);
    const added = result.lines.filter((l) => !l.same && l.right !== null).length;
    const removed = result.lines.filter((l) => !l.same && l.left !== null).length;
    return `+${added.toLocaleString()} −${removed.toLocaleString()} 行`;
  }, [result]);
  const table = result?.kind === "table" ? result.table : null;
  const shownRows = table?.rows.length ?? 0;
  const totalRows = table ? table.added + table.removed + table.changed : 0;

  return (
    <section
      aria-label={label}
      className="absolute inset-0 z-20 flex flex-col"
      style={{ backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}
    >
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 border-b"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        {title ?? (
          <span className="text-xs font-semibold truncate">{result ? `${result.base} との差分` : "差分"}</span>
        )}
        <span role="status" className="text-xs truncate flex-1" style={muted}>
          {!result && !error ? "比べています…" : summary}
        </span>
        {table && (
          <label className="flex items-center gap-1 text-xs shrink-0" style={muted}>
            行の対応
            <select
              value={table.key ?? ""}
              onChange={(e) => setKey(e.target.value)}
              className="h-6 max-w-40 px-1 rounded border text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)" }}
            >
              <option value="">行の並び</option>
              {[...new Set(table.key_choices)].map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        {canCompareTable && (
          <button
            aria-pressed={asText}
            onClick={() => setAsText(!asText)}
            className={diffButtonClass}
            style={asText ? { borderColor: "var(--accent)", color: "var(--accent)" } : diffButtonStyle}
          >
            文字で比べる
          </button>
        )}
        {controls}
      </div>
      {error && (
        <div role="alert" className="px-3 py-2 text-sm break-words" style={{ color: "var(--danger)" }}>
          {error}
          {errorHint && <div style={muted}>{errorHint}</div>}
        </div>
      )}
      {notice && (
        <div className="px-3 py-1 text-xs shrink-0" style={{ color: "var(--warn)" }}>{notice}</div>
      )}
      {table?.key_repeats && (
        <div className="px-3 py-1 text-xs shrink-0" style={{ color: "var(--warn)" }}>
          「{table.key}」が同じ行が複数あるため、上から順に対応させています。
        </div>
      )}
      {shownRows < totalRows && (
        <div className="px-3 py-1 text-xs shrink-0" style={{ color: "var(--warn)" }}>
          変わった行が多いため、先頭の {shownRows.toLocaleString()} 行だけを表示しています。
        </div>
      )}
      {result && isUnchanged(result) ? (
        <div className="px-3 py-3 text-sm" style={muted}>{unchangedText}</div>
      ) : result?.kind === "table" ? (
        <DiffTable key={result.table.columns.map((c) => c.name).join("\0")} table={result.table} />
      ) : (
        result && <DiffLines key={result.base} lines={result.lines} places={{ ...places, base: result.base }} rightName={rightName} />
      )}
    </section>
  );
}
