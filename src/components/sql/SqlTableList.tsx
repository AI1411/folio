import { useSqlStore, type SqlTableDetail } from "../../stores/sqlStore";
import type { SqlColumn } from "../../types";

const KIND_LABELS: Record<SqlColumn["kind"], string> = {
  integer: "整数",
  real: "小数",
  text: "文字",
  mixed: "混在",
};

const muted = { color: "var(--text-secondary)" };

function Columns({ detail, onInsert }: { detail: SqlTableDetail; onInsert: (text: string) => void }) {
  if (detail.status === "loading") {
    return <div className="pl-7 py-0.5 text-xs" style={muted}>読み込み中…</div>;
  }
  if (detail.status === "error") {
    return <div role="alert" className="pl-7 pr-2 py-0.5 text-xs break-words" style={{ color: "var(--danger)" }}>{detail.message}</div>;
  }
  return (
    <>
      <div className="pl-7 text-[0.786rem]" style={muted}>{detail.info.rows.toLocaleString()} 行</div>
      {detail.info.columns.map((column) => (
        <button
          key={column.name}
          onClick={() => onInsert(column.sql)}
          title={`${column.name} を SQL に入れる`}
          className="flex items-center gap-2 w-full pl-7 pr-2 h-5 text-xs text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="truncate flex-1">{column.name}</span>
          <span className="shrink-0 text-[0.786rem]" style={muted}>{KIND_LABELS[column.kind]}</span>
        </button>
      ))}
    </>
  );
}

/** SQL で使える表と列。名前を押すと入力欄に入る */
export function SqlTableList({ onInsert }: { onInsert: (text: string) => void }) {
  const tables = useSqlStore((s) => s.tables);
  const details = useSqlStore((s) => s.details);
  const fileErrors = useSqlStore((s) => s.fileErrors);
  const toggleTable = useSqlStore((s) => s.toggleTable);

  return (
    <div
      className="w-60 shrink-0 overflow-y-auto border-r py-1 text-[0.929rem]"
      style={{ borderColor: "var(--border-color)", backgroundColor: "var(--sidebar-bg)" }}
    >
      {tables.length === 0 && fileErrors.length === 0 && (
        <div className="px-3 py-2 text-xs leading-relaxed" style={muted}>
          CSV、TSV、Excel、JSON、SQLite のファイルを開くと、ここに表として並びます。
        </div>
      )}
      {tables.map((table) => {
        const detail = details[table.name];
        return (
          <div key={table.name}>
            <div className="flex items-center h-6 pr-2 hover:bg-[var(--bg-hover)]">
              <button
                aria-expanded={!!detail}
                aria-label={`${table.name} の列`}
                onClick={() => void toggleTable(table.name)}
                className="w-7 h-6 shrink-0 text-[0.714rem]"
                style={muted}
              >
                {detail ? "▾" : "▸"}
              </button>
              <button
                onClick={() => onInsert(table.sql)}
                title={`${table.path}${table.sheet ? `（${table.sheet}）` : ""}`}
                className="truncate flex-1 text-left"
              >
                {table.name}
              </button>
            </div>
            {detail && <Columns detail={detail} onInsert={onInsert} />}
          </div>
        );
      })}
      {fileErrors.map(({ path, message }) => (
        <div key={path} className="px-3 py-1 text-xs break-words" style={{ color: "var(--danger)" }} title={path}>
          {path.split("/").pop()}: {message}
        </div>
      ))}
      {tables.length === 1 && (
        <div className="px-3 py-2 text-[0.786rem] leading-relaxed" style={muted}>
          ほかのファイルも開くと、JOIN でつなげられます。
        </div>
      )}
    </div>
  );
}
