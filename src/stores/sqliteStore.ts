import { create } from "zustand";

interface SqliteStore {
  /** タブごとの、表示中の表の名前 */
  tables: Record<string, string>;
  setTable: (tabId: string, table: string) => void;
  removeTab: (tabId: string) => void;
}

export const useSqliteStore = create<SqliteStore>((set) => ({
  tables: {},
  setTable: (tabId, table) => set((s) => ({ tables: { ...s.tables, [tabId]: table } })),
  removeTab: (tabId) =>
    set((s) => {
      const tables = { ...s.tables };
      delete tables[tabId];
      return { tables };
    }),
}));
