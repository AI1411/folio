import { useSearchStore } from "../../stores/searchStore";
import { useSqlStore } from "../../stores/sqlStore";
import { useTabStore } from "../../stores/tabStore";
import { useNumberTraceStore } from "../../stores/numberTraceStore";
import type { TraceCandidate } from "../../types";
import { SqlResultTable } from "../sql/SqlResultTable";

const buttonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };

const ROUNDING: Record<TraceCandidate["rounding"], string> = {
  exact: "ちょうど一致",
  nearest: "四捨五入で一致",
  down: "切り捨てで一致",
  up: "切り上げで一致",
};

const formatValue = (n: number) => n.toLocaleString("ja-JP", { maximumFractionDigits: 6 });

function CandidateRow({ candidate, likely, selected, onSelect }: {
  candidate: TraceCandidate;
  likely: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      aria-pressed={selected}
      className="block w-full text-left px-3 py-2 text-xs border-b"
      style={{
        borderColor: "var(--border-color)",
        backgroundColor: selected ? "var(--bg-hover)" : undefined,
        color: "var(--text-primary)",
      }}
    >
      <span className="flex items-center gap-2">
        <span className="font-semibold truncate">
          {candidate.sum_column === null ? "件数" : `${candidate.sum_column} の合計`}
        </span>
        {likely && (
          <span
            className="px-1.5 rounded shrink-0"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            有力
          </span>
        )}
        <span className="ml-auto font-mono shrink-0">{formatValue(candidate.value)}</span>
      </span>
      <span className="block mt-0.5 break-words">
        {candidate.conditions.length === 0
          ? "すべての行"
          : candidate.conditions.map((c, i) => (
              <span key={i}>
                {i > 0 && "、"}
                {c.column} ={" "}
                <span
                  className={c.mentioned ? "underline" : undefined}
                  title={c.mentioned ? "選んだ数字の前後の文に出てきます" : undefined}
                >
                  {c.value}
                </span>
              </span>
            ))}
      </span>
      <span className="block mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>
        {candidate.table}・{candidate.rows.toLocaleString()} 行・{ROUNDING[candidate.rounding]}
      </span>
    </button>
  );
}

/** 元のファイルの行へ移動するときに探すセル。条件の値か、その行の最初の値を手がかりにする */
export function jumpTarget(
  candidate: TraceCandidate,
  columns: string[],
  row: (string | null)[]
): { col: number; query: string } | null {
  const preferred = candidate.conditions.map((c) => columns.indexOf(c.column));
  const order = [...preferred, ...columns.map((_, i) => i)];
  // 数値は「1,200」が 1200 になるなど、ファイルに書かれた形と違うことがあるので後回しにする
  const usable = order.filter((i) => i >= 0 && row[i] !== null && row[i]!.trim() !== "");
  const col = usable.find((i) => Number.isNaN(Number(row[i]))) ?? usable[0];
  return col === undefined ? null : { col, query: row[col]! };
}

/** 選んだ数字の元になった集計の候補と、その行。画面の下に出る */
export function TracePanel() {
  const { picked, busy, error, result, selected, rows } = useNumberTraceStore();
  const { select, openInSql, close } = useNumberTraceStore.getState();
  const height = useSqlStore((s) => s.height);

  if (!picked) return null;
  const candidate = result?.candidates[selected];

  const jump = (row: number) => {
    if (!candidate || rows?.status !== "ready" || !rows.rowNumbers) return;
    const { tabs, setActiveTab } = useTabStore.getState();
    const tab = tabs.find((t) => t.filePath === candidate.path);
    const target = jumpTarget(candidate, rows.result.columns, rows.result.rows[row]);
    if (!tab || !target) return;
    setActiveTab(tab.id);
    useSearchStore.getState().jumpTo(
      {
        filePath: candidate.path,
        place: {
          kind: "cell",
          row: rows.rowNumbers[row] - 1,
          col: target.col,
          column: rows.result.columns[target.col],
          sheet: candidate.sheet,
        },
      },
      target.query,
      { useRegex: false, caseSensitive: true }
    );
  };

  const status = busy
    ? "表を調べています…"
    : !result
      ? ""
      : result.candidates.length === 0
        ? "一致する合計や件数はありません"
        : result.likely
          ? `候補 ${result.candidates.length} 件`
          : `候補 ${result.candidates.length} 件。偶然の一致かもしれません`;

  return (
    <section
      aria-label="数字の出どころ"
      className="shrink-0 flex flex-col border-t"
      style={{ height, maxHeight: "80%", borderColor: "var(--border-color)", backgroundColor: "var(--viewer-bg)" }}
    >
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 border-b"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        <span className="text-xs font-semibold shrink-0">「{picked.text}」の出どころ</span>
        <span role="status" className="text-xs truncate flex-1" style={{ color: "var(--text-secondary)" }}>
          {status}
        </span>
        <button onClick={openInSql} disabled={!candidate} className={buttonClass} style={buttonStyle}>
          SQL で開く
        </button>
        <button onClick={close} aria-label="数字の出どころを閉じる" className="px-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          ×
        </button>
      </div>
      {error && (
        <div role="alert" className="px-3 py-1.5 text-xs shrink-0 break-words" style={{ color: "var(--danger)" }}>
          {error}
        </div>
      )}
      {result?.errors.map((e, i) => (
        <div key={i} className="px-3 py-1 text-xs shrink-0 break-words" style={{ color: "var(--text-secondary)" }}>
          {e.path.split("/").pop()}: {e.message}
        </div>
      ))}
      {result && result.candidates.length === 0 && (
        <div className="px-3 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
          調べるのは、開いている表の合計と件数（条件は 2 つまで）です。平均や割合、表をまたいだ計算は探せません。
        </div>
      )}
      {candidate && (
        <div className="flex flex-1 min-h-0">
          <div className="w-80 shrink-0 overflow-y-auto border-r" style={{ borderColor: "var(--border-color)" }}>
            {result!.candidates.map((c, i) => (
              <CandidateRow
                key={i}
                candidate={c}
                likely={result!.likely && i === 0}
                selected={i === selected}
                onSelect={() => void select(i)}
              />
            ))}
          </div>
          <div className="flex-1 min-w-0 flex flex-col">
            {rows?.status === "error" && (
              <div role="alert" className="px-3 py-1.5 text-xs" style={{ color: "var(--danger)" }}>{rows.message}</div>
            )}
            {rows?.status === "ready" && (
              <>
                <div className="px-3 py-1 text-xs shrink-0" style={{ color: "var(--text-secondary)" }}>
                  {rows.result.truncated
                    ? `元の行（先頭の ${rows.result.rows.length.toLocaleString()} 行）`
                    : "元の行"}
                  {rows.rowNumbers && "。ダブルクリックでファイルのその行へ移動します"}
                </div>
                <SqlResultTable
                  key={rows.id}
                  result={rows.result}
                  rowNumbers={rows.rowNumbers ?? undefined}
                  onRowDoubleClick={rows.rowNumbers ? jump : undefined}
                />
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
