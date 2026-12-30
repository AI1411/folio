import { useMemo, useState } from "react";
import { groupLog, sortGroups, type GroupOrder, type LogGroup } from "../../lib/logGroups";
import type { MinLevel } from "../../lib/logLines";
import type { LogLevel } from "../../lib/textFormats";

const MAX_GROUPS = 500;
const MAX_ENTRIES = 200;

const muted = { color: "var(--text-secondary)" };

function period({ entries }: LogGroup): string {
  const times = entries.map((e) => e.time).filter(Boolean);
  if (times.length === 0) return "";
  const [first, last] = [times[0], times[times.length - 1]];
  return first === last ? first : `${first} 〜 ${last}`;
}

function Entries({ group, numbered, onJump }: { group: LogGroup; numbered: boolean; onJump: (line: number) => void }) {
  // 新しいものから見せる
  const shown = group.entries.slice(-MAX_ENTRIES).reverse();
  return (
    <ul className="pl-[6.5rem] pr-3 pb-2 text-xs font-mono">
      {shown.map(({ line, time, text }) => (
        <li key={line}>
          <button
            className="w-full text-left flex gap-3 py-0.5 rounded hover:bg-[var(--bg-hover)]"
            title="ログのこの行へ移る"
            onClick={() => onJump(line)}
          >
            {numbered && <span className="shrink-0" style={{ color: "var(--accent)" }}>{(line + 1).toLocaleString()} 行目</span>}
            {time && <span className="shrink-0" style={muted}>{time}</span>}
            <span className="truncate">{text}</span>
          </button>
        </li>
      ))}
      {group.entries.length > MAX_ENTRIES && (
        <li className="py-0.5" style={muted}>新しい {MAX_ENTRIES} 件だけを出しています</li>
      )}
    </ul>
  );
}

/** 同じ文面のログをまとめた一覧 */
export function LogGroups({ lines, minLevel, numbered, levelColor, onJump }: {
  lines: string[];
  minLevel: MinLevel;
  /** 行番号が分かるか。ファイルの途中から読んでいると分からない */
  numbered: boolean;
  levelColor: Record<LogLevel, string>;
  onJump: (line: number) => void;
}) {
  const [order, setOrder] = useState<GroupOrder>("count");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const groups = useMemo(() => groupLog(lines, minLevel), [lines, minLevel]);
  const sorted = useMemo(() => sortGroups(groups, order), [groups, order]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden text-sm">
      <div className="flex items-center gap-3 px-3 py-1.5 text-xs shrink-0 border-b" style={{ ...muted, borderColor: "var(--border)" }}>
        <span>{groups.length.toLocaleString()} 種類</span>
        <label className="flex items-center gap-1.5">
          並べ方
          <select
            value={order}
            onChange={(e) => setOrder(e.target.value as GroupOrder)}
            className="h-6 px-1.5 rounded border"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)" }}
          >
            <option value="count">件数の多い順</option>
            <option value="latest">新しい順</option>
          </select>
        </label>
        <span>ID、時刻、数値だけが違う行を 1 つにまとめています</span>
      </div>
      <ul className="flex-1 overflow-auto" aria-label="まとめたログ">
        {sorted.slice(0, MAX_GROUPS).map((group) => {
          const open = group.key === openKey;
          return (
            <li key={group.key} className="border-b" style={{ borderColor: "var(--border)" }}>
              <button
                aria-expanded={open}
                className="w-full text-left flex items-baseline gap-3 px-3 py-1.5 hover:bg-[var(--bg-hover)]"
                onClick={() => setOpenKey(open ? null : group.key)}
              >
                <span className="w-20 shrink-0 text-right whitespace-nowrap tabular-nums font-semibold">
                  {group.entries.length.toLocaleString()} 件
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block font-mono text-xs break-words line-clamp-3"
                    style={group.level ? { color: levelColor[group.level] } : undefined}
                  >
                    {group.sample}
                  </span>
                  {group.detail && <span className="block font-mono text-xs truncate" style={muted}>{group.detail}</span>}
                  <span className="block text-xs" style={muted}>{period(group)}</span>
                </span>
              </button>
              {open && <Entries group={group} numbered={numbered} onJump={onJump} />}
            </li>
          );
        })}
        {groups.length === 0 && <li className="px-3 py-3" style={muted}>この条件に合う行はありません</li>}
        {groups.length > MAX_GROUPS && (
          <li className="px-3 py-2 text-xs" style={muted}>ほかに {(groups.length - MAX_GROUPS).toLocaleString()} 種類あります</li>
        )}
      </ul>
    </div>
  );
}
