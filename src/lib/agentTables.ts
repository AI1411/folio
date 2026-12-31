import { invoke } from "@tauri-apps/api/core";
import { sqlFiles } from "../stores/sqlStore";
import { useSettingsStore } from "../stores/settingsStore";
import type { SqlTable, SqlTableInfo } from "../types";
import { isInFolders } from "./agentPlace";
import { Redactor } from "./redact";
import type { SqlFile } from "./sqlCommands";

/** Rust 側 (agent_sql.rs) の答え */
interface AgentTables {
  tables: (SqlTable & { info: SqlTableInfo | null; error: string | null })[];
  errors: { path: string; message: string }[];
}
interface AgentRows {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  cut_cells: number;
}

/** 使われなくなってから、写した表を捨てるまでの時間 (ミリ秒) */
const IDLE_MS = 10 * 60 * 1000;
let idle: ReturnType<typeof setTimeout> | undefined;

/** エージェントのために写した表を捨てる */
export function releaseTables(): void {
  clearTimeout(idle);
  idle = undefined;
  invoke("release_agent_tables").catch((e) => console.error("release_agent_tables:", e));
}

/** エージェントに見せてよい、開いている表のファイル */
function filesIn(folders: string[]): { files: SqlFile[]; others: number } {
  clearTimeout(idle);
  idle = setTimeout(releaseTables, IDLE_MS);
  const all = sqlFiles();
  const files = all.filter((file) => isInFolders(file.path, folders));
  return { files, others: all.length - files.length };
}

export async function listTables(folders: string[], table: string | null) {
  const { files, others } = filesIn(folders);
  const { tables, errors } = await invoke<AgentTables>("agent_tables", { files, table });
  return {
    tables: tables.map(({ name, sql, path, sheet, info, error }) => ({
      name,
      sql,
      path,
      ...(sheet !== null && { sheet }),
      ...(info && {
        rows: info.rows,
        columns: info.columns.map((c) => ({ name: c.name, sql: c.sql, type: c.kind })),
      }),
      ...(error !== null && { error }),
      ...(!info && error === null && { columns_omitted: `Call list_tables with table: "${name}" to read its columns.` }),
    })),
    ...(errors.length > 0 && { unreadable_files: errors }),
    ...(tables.length === 0 && { note: "No table is open in Folio in the current working directory. Use open_file to open one." }),
    table_files_in_other_folders: others,
  };
}

export async function queryTables(folders: string[], sql: string, maxRows: number | null) {
  const { files } = filesIn(folders);
  const { columns, rows, truncated, cut_cells } = await invoke<AgentRows>("agent_query", { files, query: sql, maxRows });
  const redact = useSettingsStore.getState().redactQuotes;
  return {
    columns,
    rows: redact ? new Redactor().rows(columns, rows) : rows,
    row_count: rows.length,
    truncated,
    ...(truncated && { note: "There are more rows. Aggregate or filter in SQL, or raise max_rows (up to 1000)." }),
    ...(cut_cells > 0 && { cut_cells: `${cut_cells} long values were cut and end with "…".` }),
  };
}
