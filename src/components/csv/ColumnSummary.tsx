import { useState } from "react";
import { useColumnProfile } from "../../hooks/useColumnProfile";
import { useSummaryStore } from "../../stores/summaryStore";
import type { ColumnProfile, FilterCondition } from "../../types";

/** 一度に出す列の数。列がとても多い表で、画面を重くしない */
const PAGE_COLUMNS = 100;
/** 多い値を出す数。数値の列では、種類が少ないときだけ出す */
const TOP_SHOWN = 5;
const FEW_KINDS = 10;

const muted = { color: "var(--text-secondary)" };
const buttonClass = "text-xs px-2 h-6 rounded border shrink-0";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };

const KIND_LABEL: Record<ColumnProfile["kind"], string> = { number: "数値", date: "日付", text: "文字", empty: "空" };

const count = (n: number) => n.toLocaleString();
const round = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 6 });

function percent(part: number, whole: number): string {
  if (part === 0 || whole === 0) return "0%";
  const rate = (part / whole) * 100;
  if (rate < 0.1) return "0.1% 未満";
  return rate > 99.9 && part < whole ? "99.9% 以上" : `${rate.toFixed(rate < 10 ? 1 : 0)}%`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** 数値の列の分布。棒に重ねると、その範囲と件数を出す */
function Histogram({ bins }: { bins: ColumnProfile["bins"] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const most = Math.max(...bins.map((b) => b.count), 1);
  const width = 100 / bins.length;
  const label = ({ from, to, count: n }: ColumnProfile["bins"][number]) =>
    `${from === to ? round(from) : `${round(from)}〜${round(to)}`}: ${count(n)} 件`;
  return (
    <div onMouseLeave={() => setHovered(null)}>
      <svg
        role="img"
        aria-label={`分布。${bins.filter((b) => b.count > 0).map(label).join("、")}`}
        className="block w-full h-10"
        viewBox="0 0 100 40"
        preserveAspectRatio="none"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        {bins.map((bin, i) => {
          // 1 件だけの棒も見えるようにする
          const height = bin.count === 0 ? 0 : Math.max((bin.count / most) * 38, 1.5);
          return (
            <g key={bin.from} onMouseEnter={() => setHovered(i)}>
              <rect x={i * width} y={0} width={width} height={40} fill="transparent" />
              <rect
                x={i * width + 0.3}
                y={40 - height}
                width={Math.max(width - 0.6, 0.5)}
                height={height}
                fill="var(--accent)"
                opacity={hovered === null || hovered === i ? 1 : 0.5}
              />
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between tabular-nums" style={muted}>
        {hovered === null ? (
          <>
            <span>{round(bins[0].from)}</span>
            <span>{round(bins[bins.length - 1].to)}</span>
          </>
        ) : (
          <span className="mx-auto" style={{ color: "var(--text-primary)" }}>{label(bins[hovered])}</span>
        )}
      </div>
    </div>
  );
}

function Column({ column, name, rows, onlyValue, onFilter }: {
  column: ColumnProfile;
  name: string;
  rows: number;
  /** この列を絞り込んでいる値。空欄なら "" */
  onlyValue: string | null;
  /** 値の行だけに絞り込む。"" なら空欄の行 */
  onFilter: (value: string) => void;
}) {
  const { kind, blank, distinct, distinct_capped, min, max, mean, bins, top, odd, odd_values, padded } = column;
  const filled = rows - blank;
  const same = distinct === 1 && !distinct_capped && filled > 1;
  const repeated = filled - distinct;
  // ID のように、ほとんどの値が違う列に混ざった重複
  const nearlyUnique = !distinct_capped && filled >= 100 && repeated > 0 && repeated * 100 <= filled;
  const tops = kind !== "number" || distinct <= FEW_KINDS || nearlyUnique ? top.slice(0, TOP_SHOWN) : [];
  const valueRow = ({ value, count: n }: { value: string; count: number }) => (
    <li key={value}>
      <button
        onClick={() => onFilter(value)}
        aria-pressed={onlyValue === value}
        title={`「${oneLine(value)}」の行だけを表示`}
        className="relative w-full flex items-center gap-2 px-1 h-5 text-left rounded hover:bg-[var(--bg-hover)]"
      >
        <span
          aria-hidden
          className="absolute left-0 inset-y-0.5 rounded-sm"
          style={{ width: `${(n / filled) * 100}%`, backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)" }}
        />
        <span className="relative truncate flex-1" style={onlyValue === value ? { fontWeight: 600 } : undefined}>{oneLine(value)}</span>
        <span className="relative tabular-nums" style={muted}>{count(n)}</span>
      </button>
    </li>
  );
  const hint = "px-1 mt-1";
  return (
    <section aria-label={name} className="px-3 py-2 border-b text-xs" style={{ borderColor: "var(--border-color)" }}>
      <div className="flex items-baseline gap-2">
        <h3 className="font-semibold truncate flex-1" title={name}>{name}</h3>
        <span style={muted}>{KIND_LABEL[kind]}</span>
      </div>
      <div className="flex flex-wrap gap-x-3 my-0.5" style={muted}>
        {blank > 0 ? (
          <button
            onClick={() => onFilter("")}
            aria-pressed={onlyValue === ""}
            title="空欄の行だけを表示"
            className="underline underline-offset-2"
            style={{ color: "var(--warn)", fontWeight: onlyValue === "" ? 600 : undefined }}
          >
            空欄 {count(blank)}（{percent(blank, rows)}）
          </button>
        ) : (
          <span>空欄なし</span>
        )}
        {filled > 0 && <span>{count(distinct)} 種類{distinct_capped && "以上"}</span>}
        {mean !== null && <span>平均 {round(mean)}</span>}
      </div>
      {min !== null && max !== null && (
        <div className="flex flex-wrap gap-x-3" style={muted}>
          <span>最小 <span style={{ color: "var(--text-primary)" }}>{min}</span></span>
          <span>最大 <span style={{ color: "var(--text-primary)" }}>{max}</span></span>
        </div>
      )}
      {bins.length > 1 && <div className="mt-1"><Histogram bins={bins} /></div>}
      {tops.length > 0 && !same && <ul aria-label="多い値" className="mt-1">{tops.map(valueRow)}</ul>}
      {odd > 0 && (
        <div className={hint} style={{ color: "var(--warn)" }}>
          数値でない値が {count(odd)} 件あります。集計からは除いています
          <ul aria-label="数値でない値" style={{ color: "var(--text-primary)" }}>{odd_values.map(valueRow)}</ul>
        </div>
      )}
      {same && <div className={hint} style={muted}>どの行も「{oneLine(top[0]?.value ?? "")}」です</div>}
      {nearlyUnique && <div className={hint} style={{ color: "var(--warn)" }}>ほとんどの値が違う列に、重複があります</div>}
      {padded > 0 && <div className={hint} style={{ color: "var(--warn)" }}>前後に空白の付いた値が {count(padded)} 件あります</div>}
      {distinct_capped && (
        <div className={hint} style={muted}>種類が多すぎるため、途中までに出てきた値だけを数えています</div>
      )}
    </section>
  );
}

/** 列ごとの要約。表の右に出す。絞り込んでいても、ファイル全体から計算する */
export function ColumnSummary({ path, delimiter, sheet, version, names, filterNames, filters, isActive, onFilter }: {
  path: string;
  delimiter: string | null;
  sheet: string | null;
  /** ファイルが書き換わるたびに変わる番号 */
  version: number;
  /** 見せる列の名前 */
  names: string[];
  /** 絞り込みの条件に書く列の名前。Excel では A、B、C… */
  filterNames: string[];
  filters: FilterCondition[];
  isActive: boolean;
  onFilter: (filters: FilterCondition[]) => void;
}) {
  const { result, error, running, changed, run, stop } = useColumnProfile({ path, delimiter, sheet }, version, isActive);
  const [shown, setShown] = useState(PAGE_COLUMNS);
  const columns = result?.columns.filter((c) => c.index < names.length) ?? [];

  const isOn = (f: FilterCondition, index: number) =>
    f.column_index !== undefined ? f.column_index === index : f.column === filterNames[index];
  const only = (index: number, value: string) => {
    const others = filters.filter((f) => !isOn(f, index));
    const next: FilterCondition = {
      column: filterNames[index], column_index: index, filter_type: value === "" ? "empty" : "exact", value,
    };
    // 同じ値をもう 1 度押したら、絞り込みをやめる
    onFilter(onlyValue(index) === value ? others : [...others, next]);
  };
  const onlyValue = (index: number) => {
    const own = filters.filter((f) => isOn(f, index));
    if (own.length !== 1) return null;
    return own[0].filter_type === "empty" ? "" : own[0].filter_type === "exact" ? own[0].value : null;
  };

  return (
    <aside
      aria-label="列の要約"
      className="w-72 shrink-0 flex flex-col border-l overflow-hidden"
      style={{ borderColor: "var(--border-color)", backgroundColor: "var(--bg-primary)", color: "var(--text-primary)" }}
    >
      <div className="flex items-center gap-2 px-3 h-9 shrink-0 border-b text-xs" style={{ borderColor: "var(--border-color)" }}>
        <span className="font-semibold">列の要約</span>
        <span role="status" className="flex-1 truncate" style={muted}>
          {running ? "計算中…" : result ? `${sheet === null ? "ファイル" : "シート"}全体 ${count(result.rows)} 行` : ""}
        </span>
        {running && <button className={buttonClass} style={buttonStyle} onClick={stop}>中止</button>}
        <button aria-label="列の要約を閉じる" className="px-1 text-sm" style={muted} onClick={() => useSummaryStore.setState({ isOpen: false })}>
          ×
        </button>
      </div>
      {!running && (changed || (!result && !error)) && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs border-b" style={{ borderColor: "var(--border-color)" }}>
          <span className="flex-1" style={muted}>{changed ? "計算した後に、ファイルが変わりました" : "計算していません"}</span>
          <button className={buttonClass} style={buttonStyle} onClick={run}>計算する</button>
        </div>
      )}
      {error && <div role="alert" className="px-3 py-2 text-xs break-words" style={{ color: "var(--danger)" }}>{error}</div>}
      <div className="flex-1 overflow-y-auto" style={{ opacity: running && result ? 0.6 : 1 }}>
        {columns.slice(0, shown).map((column) => (
          <Column
            key={column.index}
            column={column}
            name={names[column.index].trim() || `${column.index + 1} 列目`}
            rows={result!.rows}
            onlyValue={onlyValue(column.index)}
            onFilter={(value) => only(column.index, value)}
          />
        ))}
        {columns.length > shown && (
          <button className="w-full py-2 text-xs" style={{ color: "var(--accent)" }} onClick={() => setShown(shown + PAGE_COLUMNS)}>
            残り {count(columns.length - shown)} 列のうち {count(Math.min(PAGE_COLUMNS, columns.length - shown))} 列を出す
          </button>
        )}
      </div>
    </aside>
  );
}
