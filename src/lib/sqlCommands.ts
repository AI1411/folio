import { invoke } from "@tauri-apps/api/core";
import type { SqlResult, SqlTableInfo, SqlTables } from "../types";

export interface SqlFile {
  path: string;
  /** null なら自動判定 */
  delimiter: string | null;
}

/** files から作れる表の一覧。files に無いファイルの表は Rust 側で解放される */
export function listSqlTables(files: SqlFile[]): Promise<SqlTables> {
  return invoke<SqlTables>("sql_tables", { files });
}

export function readSqlColumns(files: SqlFile[], table: string): Promise<SqlTableInfo> {
  return invoke<SqlTableInfo>("sql_columns", { files, table });
}

export function runSql(files: SqlFile[], query: string): Promise<SqlResult> {
  return invoke<SqlResult>("run_sql", { files, query });
}

export function exportSql(files: SqlFile[], query: string, outputPath: string): Promise<void> {
  return invoke<void>("export_sql", { files, query, outputPath });
}

export function cancelSql(): Promise<void> {
  return invoke<void>("cancel_sql");
}
