import { create } from "zustand";

/** 表ごとの、並べ替えと列幅 */
export interface SqliteView {
  sort: { columnIndex: number; direction: "asc" | "desc" } | null;
  columnWidths: Record<number, number>;
}

const DEFAULT_VIEW: SqliteView = { sort: null, columnWidths: {} };

interface SqliteStore {
  /** タブごとの、表示中の表の名前 */
  tables: Record<string, string>;
  /** タブごと、表の名前ごとの見せ方 */
  views: Record<string, Record<string, SqliteView>>;
  setTable: (tabId: string, table: string) => void;
  updateView: (tabId: string, table: string, change: (view: SqliteView) => Partial<SqliteView>) => void;
  removeTab: (tabId: string) => void;
}

export const viewOf = (s: Pick<SqliteStore, "views">, tabId: string, table: string): SqliteView =>
  s.views[tabId]?.[table] ?? DEFAULT_VIEW;

export const useSqliteStore = create<SqliteStore>((set) => ({
  tables: {},
  views: {},
  setTable: (tabId, table) => set((s) => ({ tables: { ...s.tables, [tabId]: table } })),
  updateView: (tabId, table, change) =>
    set((s) => {
      const view = viewOf(s, tabId, table);
      return { views: { ...s.views, [tabId]: { ...s.views[tabId], [table]: { ...view, ...change(view) } } } };
    }),
  removeTab: (tabId) =>
    set((s) => {
      const tables = { ...s.tables };
      const views = { ...s.views };
      delete tables[tabId];
      delete views[tabId];
      return { tables, views };
    }),
}));
