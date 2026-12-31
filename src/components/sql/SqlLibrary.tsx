import { useState } from "react";
import { cleanName, useSqlLibraryStore, type SavedSql, type SqlHistoryEntry } from "../../stores/sqlLibraryStore";
import { knownTables, useSqlStore } from "../../stores/sqlStore";
import { isImeKey } from "../../lib/keyboard";
import { usedTables, type SqlTableRef } from "../../lib/sqlTables";
import { showInfo } from "../../stores/toastStore";

const muted = { color: "var(--text-secondary)" };
const iconClass = "shrink-0 px-1 h-5 rounded text-xs hover:bg-[var(--bg-hover)]";
const inputClass = "w-full h-6 px-1.5 rounded border text-xs outline-none";
const inputStyle = { borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" };

/** 選んだ SQL を入力欄に入れる */
type OnRecall = (sql: string, tables: SqlTableRef[]) => void;
const undoable = (message: string, onClick: () => void) => showInfo(message, { action: { label: "元に戻す", onClick } });

/** 今日なら時刻、それより前なら日付も出す */
function whenLabel(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("ja-JP")} ${time}`;
}

/** 空白で区切った語を、すべて含むものだけにする */
function matches(text: string, search: string): boolean {
  const lower = text.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => lower.includes(word));
}

function Search({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <input
      type="search"
      aria-label="SQL を探す"
      placeholder="探す"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={inputClass}
      style={inputStyle}
    />
  );
}

const Preview = ({ sql }: { sql: string }) => (
  <span className="font-mono text-[0.786rem] leading-snug line-clamp-2 break-all">{sql.replace(/\s+/g, " ")}</span>
);
const rowClass = "group flex items-start gap-1 px-2 py-1 hover:bg-[var(--bg-hover)]";

export function SqlHistory({ onRecall }: { onRecall: OnRecall }) {
  const history = useSqlLibraryStore((s) => s.history);
  const { removeHistory, clearHistory, restoreHistory } = useSqlLibraryStore.getState();
  const [search, setSearch] = useState("");
  const shown = history.filter((h) => matches(h.sql, search));

  const clear = () => {
    const before = history;
    clearHistory();
    undoable("SQL の履歴を消しました", () => restoreHistory(before));
  };
  const label = (h: SqlHistoryEntry) => `${whenLabel(h.at)}${h.state === "failed" ? "・エラー" : h.state === "draft" ? "・未実行" : ""}`;

  if (history.length === 0) {
    return <div className="px-3 py-2 text-xs leading-relaxed" style={muted}>実行した SQL が、新しい順に並びます。</div>;
  }
  return (
    <>
      <div className="flex gap-1 px-2 py-1 shrink-0">
        <Search value={search} onChange={setSearch} />
        <button className={`${iconClass} h-6 whitespace-nowrap`} style={muted} onClick={clear}>すべて消す</button>
      </div>
      <ul aria-label="SQL の履歴" className="flex-1 overflow-y-auto">
        {shown.map((h) => (
          <li key={h.id} className={rowClass}>
            <button onClick={() => onRecall(h.sql, h.tables)} title={h.sql} className="flex-1 min-w-0 text-left">
              <Preview sql={h.sql} />
              <span className="block text-[0.786rem]" style={h.state === "failed" ? { color: "var(--danger)" } : muted}>{label(h)}</span>
            </button>
            <button aria-label="履歴から消す" title="履歴から消す" className={iconClass} style={muted} onClick={() => removeHistory(h.id)}>×</button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-3 py-2 text-xs" style={muted}>見つかりません</li>}
      </ul>
    </>
  );
}

function SavedRow({ item, onRecall }: { item: SavedSql; onRecall: OnRecall }) {
  const { rename, removeSaved, restoreSaved } = useSqlLibraryStore.getState();
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft !== null) rename(item.id, draft);
    setDraft(null);
  };
  const remove = () => {
    removeSaved(item.id);
    undoable(`「${item.name}」を削除しました`, () => restoreSaved(item));
  };
  if (draft !== null) {
    return (
      <li className="px-2 py-1">
        <input
          autoFocus
          aria-label="新しい名前"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent)) return;
            if (e.key === "Enter") finish();
            if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(null);
            }
          }}
          className={inputClass}
          style={inputStyle}
        />
      </li>
    );
  }
  return (
    <li className={rowClass}>
      <button onClick={() => onRecall(item.sql, item.tables)} title={item.sql} className="flex-1 min-w-0 text-left">
        <span className="block truncate text-xs font-semibold">{item.name}</span>
        <span style={muted}><Preview sql={item.sql} /></span>
      </button>
      <button aria-label={`「${item.name}」の名前を変える`} title="名前を変える" className={iconClass} style={muted} onClick={() => setDraft(item.name)}>✎</button>
      <button aria-label={`「${item.name}」を削除`} title="削除" className={iconClass} style={muted} onClick={remove}>×</button>
    </li>
  );
}

export function SavedSqlList({ onRecall }: { onRecall: OnRecall }) {
  const saved = useSqlLibraryStore((s) => s.saved);
  const query = useSqlStore((s) => s.query);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const shown = saved.filter((s) => matches(`${s.name}\n${s.sql}`, search));
  const replaces = saved.some((s) => s.name === cleanName(name));
  const canSave = cleanName(name) !== "" && query.trim() !== "";
  const save = () => {
    if (!canSave) return;
    useSqlLibraryStore.getState().save(name, query, usedTables(query, knownTables()));
    setName("");
  };

  return (
    <>
      <form
        className="flex gap-1 px-2 py-1 shrink-0"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          aria-label="保存する名前"
          placeholder="今の SQL に名前を付ける"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
          style={inputStyle}
        />
        <button type="submit" disabled={!canSave} className={`${iconClass} h-6 whitespace-nowrap disabled:opacity-40`} style={{ color: "var(--accent)" }}>
          {replaces ? "上書き" : "保存"}
        </button>
      </form>
      {saved.length > 5 && <div className="px-2 pb-1 shrink-0"><Search value={search} onChange={setSearch} /></div>}
      <ul aria-label="保存した SQL" className="flex-1 overflow-y-auto">
        {shown.map((item) => <SavedRow key={item.id} item={item} onRecall={onRecall} />)}
        {saved.length === 0 && <li className="px-3 py-2 text-xs leading-relaxed" style={muted}>よく使う SQL に名前を付けて残せます。履歴を消しても残ります。</li>}
        {saved.length > 0 && shown.length === 0 && <li className="px-3 py-2 text-xs" style={muted}>見つかりません</li>}
      </ul>
    </>
  );
}
