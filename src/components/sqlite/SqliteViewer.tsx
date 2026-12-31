import { useEffect, useMemo, useState } from "react";
import { countSqliteRows, listSqliteTables, readSqliteRows } from "../../lib/sqliteCommands";
import { useSearchStore } from "../../stores/searchStore";
import { useSqliteStore, viewOf, type SqliteView } from "../../stores/sqliteStore";
import type { SqliteFilter, SqliteRows, SqliteSort, SqliteTable } from "../../types";
import { showSqliteTable, type CellRange } from "../../lib/cellPassage";
import { SqlResultTable } from "../sql/SqlResultTable";

export const PAGE_ROWS = 1000;
/** 検索欄の入力が止まるのを待つ時間 */
const FILTER_DELAY_MS = 250;

const muted = { color: "var(--text-secondary)" };
const buttonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };

/** 検索欄の文字を、行の絞り込みに使う。別のタブを見ている間は、最後の条件のままにする */
function useSearchFilter(isActive: boolean): SqliteFilter | null {
  const isOpen = useSearchStore((s) => s.isOpen);
  const query = useSearchStore((s) => s.query);
  const { useRegex, caseSensitive } = useSearchStore((s) => s.options);
  const [filter, setFilter] = useState<SqliteFilter | null>(null);
  useEffect(() => {
    if (!isActive) return;
    const next = isOpen && query ? { query, useRegex, caseSensitive } : null;
    const timer = setTimeout(() => setFilter(next), next ? FILTER_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [isActive, isOpen, query, useRegex, caseSensitive]);
  return filter;
}

function TableList({ tables, selected, onSelect }: {
  tables: SqliteTable[];
  selected: string | undefined;
  onSelect: (name: string) => void;
}) {
  return (
    <nav
      aria-label="表の一覧"
      className="w-52 shrink-0 overflow-y-auto border-r py-1 text-[0.929rem]"
      style={{ borderColor: "var(--border-color)", backgroundColor: "var(--sidebar-bg)" }}
    >
      {tables.map(({ name, kind }) => (
        <button
          key={name}
          aria-current={name === selected}
          onClick={() => onSelect(name)}
          title={name}
          className="flex items-center gap-2 w-full h-6 px-3 text-left hover:bg-[var(--bg-hover)]"
          style={name === selected ? { backgroundColor: "var(--bg-hover)", color: "var(--accent)" } : undefined}
        >
          <span className="truncate flex-1">{name}</span>
          {kind === "view" && <span className="shrink-0 text-[0.786rem]" style={muted}>ビュー</span>}
        </button>
      ))}
    </nav>
  );
}

function TableRows({ tabId, filePath, table, filter, reloadCount }: {
  tabId: string;
  filePath: string;
  table: SqliteTable;
  filter: SqliteFilter | null;
  reloadCount: number;
}) {
  const { sort, columnWidths } = useSqliteStore((s) => viewOf(s, tabId, table.name));
  const updateView = (change: (view: SqliteView) => Partial<SqliteView>) =>
    useSqliteStore.getState().updateView(tabId, table.name, change);
  const setColumnWidths: React.Dispatch<React.SetStateAction<Record<number, number>>> = (next) =>
    updateView((view) => ({ columnWidths: typeof next === "function" ? next(view.columnWidths) : next }));
  const [showsDefinition, setShowsDefinition] = useState(false);
  // 絞り込みを変えたら、最初のページに戻す
  const [pageOf, setPageOf] = useState<{ filter: SqliteFilter | null; page: number }>({ filter, page: 0 });
  const page = pageOf.filter === filter ? pageOf.page : 0;
  const goTo = (next: number) => setPageOf({ filter, page: next });

  const [columns, setColumns] = useState<string[]>([]);
  const sortColumn = sort ? columns[sort.columnIndex] : undefined;
  const descending = sort?.direction === "desc";
  /** 何を表示しているか。変わったら表を作り直して、先頭の行から見せる */
  const viewKey = JSON.stringify([page, sortColumn, descending, filter]);
  const [shown, setShown] = useState<{ key: string; offset: number; data: SqliteRows } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState<{ filter: SqliteFilter | null; rows: number } | null>(null);

  useEffect(() => {
    let stale = false;
    const offset = page * PAGE_ROWS;
    const order: SqliteSort | null = sortColumn === undefined ? null : { column: sortColumn, descending };
    readSqliteRows(filePath, table.name, { offset, limit: PAGE_ROWS, sort: order, filter }).then(
      (data) => {
        if (stale) return;
        setColumns(data.columns);
        setShown({ key: viewKey, offset, data });
        setError(null);
      },
      (e: unknown) => {
        if (!stale) setError(String(e));
      }
    );
    return () => {
      stale = true;
    };
  }, [filePath, table.name, page, sortColumn, descending, filter, viewKey, reloadCount]);

  useEffect(() => {
    let stale = false;
    // 失敗したときの理由は、行の読み込みでも出る
    countSqliteRows(filePath, table.name, filter).then(
      (rows) => {
        if (!stale) setTotal({ filter, rows });
      },
      () => {}
    );
    return () => {
      stale = true;
    };
  }, [filePath, table.name, filter, reloadCount]);

  const handleSort = (columnIndex: number) => {
    goTo(0);
    updateView(({ sort: prev }) => {
      if (prev?.columnIndex !== columnIndex) return { sort: { columnIndex, direction: "asc" } };
      return { sort: prev.direction === "asc" ? { columnIndex, direction: "desc" } : null };
    });
  };

  const result = useMemo(
    () => shown && { ...shown.data, truncated: false, elapsed_ms: 0 },
    [shown]
  );
  const rowNumbers = useMemo(() => shown?.data.rows.map((_, i) => shown.offset + i + 1), [shown]);

  // AI エージェントに見ている場所を渡せるよう、出している行を知らせておく
  const [selection, setSelection] = useState<CellRange | null>(null);
  useEffect(() => {
    if (!shown) return;
    const { data, offset } = shown;
    return showSqliteTable(tabId, {
      sheet: table.name,
      names: data.columns,
      rowAt: (i) => data.rows[i]?.map((cell) => cell ?? "NULL"),
      rowNumberAt: (i) => offset + i + 1,
      selection,
      rowCount: data.rows.length,
      start: [0, 0],
    });
  }, [tabId, table.name, shown, selection]);

  const loading = !error && shown?.key !== viewKey;
  const count = shown?.data.rows.length ?? 0;
  const known = total?.filter === filter ? total.rows : null;
  const range = shown && count > 0 ? `${(shown.offset + 1).toLocaleString()}〜${(shown.offset + count).toLocaleString()} 行目` : "";
  const totalLabel =
    known === null ? "行数を数えています…" : `${filter ? "一致する行 " : "全 "}${known.toLocaleString()} 行`;
  const hasNext = known === null ? count === PAGE_ROWS : (page + 1) * PAGE_ROWS < known;

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 border-b"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        <span className="text-xs font-semibold truncate">{table.name}</span>
        <span role="status" className="text-xs truncate flex-1" style={muted}>
          {error ? "" : loading ? "読み込み中…" : [range, totalLabel].filter(Boolean).join(" / ")}
        </span>
        {table.definition && (
          <button
            aria-pressed={showsDefinition}
            onClick={() => setShowsDefinition(!showsDefinition)}
            title="この表を作った CREATE 文"
            className={buttonClass}
            style={showsDefinition ? { borderColor: "var(--accent)", color: "var(--accent)" } : buttonStyle}
          >
            定義
          </button>
        )}
        {(page > 0 || hasNext) && (
          <>
            <button onClick={() => goTo(page - 1)} disabled={page === 0 || loading} className={buttonClass} style={buttonStyle}>
              前の {PAGE_ROWS.toLocaleString()} 行
            </button>
            <button onClick={() => goTo(page + 1)} disabled={!hasNext || loading} className={buttonClass} style={buttonStyle}>
              次の {PAGE_ROWS.toLocaleString()} 行
            </button>
          </>
        )}
      </div>
      {showsDefinition && (
        <pre
          className="max-h-60 shrink-0 overflow-auto px-3 py-2 text-xs border-b select-text"
          style={{ borderColor: "var(--border-color)" }}
        >
          {table.definition}
        </pre>
      )}
      {error && (
        <div role="alert" className="px-3 py-1.5 text-xs shrink-0 break-words" style={{ color: "var(--danger)" }}>
          {error}
        </div>
      )}
      {!error && !loading && count === 0 && (
        <div className="px-3 py-2 text-xs shrink-0" style={muted}>
          {filter ? "検索の文字を含む行はありません。" : "行はありません。"}
        </div>
      )}
      {result && shown && (
        <SqlResultTable
          key={shown.key}
          result={result}
          name={table.name}
          rowNumbers={rowNumbers}
          onSelectionChange={setSelection}
          view={{ sort, onSort: handleSort, columnWidths, onColumnWidths: setColumnWidths }}
        />
      )}
    </div>
  );
}

interface Props {
  tabId: string;
  filePath: string;
  isActive: boolean;
  reloadCount: number;
}

/** SQLite のデータベース。左で表を選ぶと、右に行が出る。ファイルは変更しない */
export function SqliteViewer({ tabId, filePath, isActive, reloadCount }: Props) {
  const [tables, setTables] = useState<SqliteTable[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = useSqliteStore((s) => s.tables[tabId]);
  const filter = useSearchFilter(isActive);

  useEffect(() => {
    let stale = false;
    listSqliteTables(filePath).then(
      (list) => {
        if (stale) return;
        setTables(list);
        setError(null);
      },
      (e: unknown) => {
        if (!stale) setError(String(e));
      }
    );
    return () => {
      stale = true;
    };
  }, [filePath, reloadCount]);

  const table = tables?.find((t) => t.name === chosen) ?? tables?.[0];

  return (
    <div className="flex-1 min-h-0 flex flex-col" style={{ backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}>
      {error && (
        <div role="alert" className="px-3 py-2 text-sm break-words" style={{ color: "var(--danger)" }}>{error}</div>
      )}
      {!error && !tables && <div className="px-3 py-2 text-sm" style={muted}>読み込み中…</div>}
      {tables?.length === 0 && <div className="px-3 py-2 text-sm" style={muted}>表がありません。</div>}
      {tables && table && (
        <div className="flex flex-1 min-h-0">
          <TableList
            tables={tables}
            selected={table.name}
            onSelect={(name) => useSqliteStore.getState().setTable(tabId, name)}
          />
          <TableRows key={table.name} tabId={tabId} filePath={filePath} table={table} filter={filter} reloadCount={reloadCount} />
        </div>
      )}
    </div>
  );
}
