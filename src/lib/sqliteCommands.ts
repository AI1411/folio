import { invoke } from "@tauri-apps/api/core";
import type { SqliteFilter, SqliteRows, SqliteSort, SqliteTable } from "../types";

export function listSqliteTables(path: string): Promise<SqliteTable[]> {
  return invoke<SqliteTable[]>("sqlite_tables", { path });
}

export function readSqliteRows(
  path: string,
  table: string,
  page: { offset: number; limit: number; sort: SqliteSort | null; filter: SqliteFilter | null }
): Promise<SqliteRows> {
  const { offset, limit, sort, filter } = page;
  return invoke<SqliteRows>("read_sqlite_rows", { path, table, offset, limit, sort, filter });
}

export function countSqliteRows(path: string, table: string, filter: SqliteFilter | null): Promise<number> {
  return invoke<number>("count_sqlite_rows", { path, table, filter });
}
