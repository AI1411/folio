import { create } from "zustand";
import type { SqlResult, SqlTable, SqlTableInfo } from "../types";
import {
  cancelSql,
  exportSql,
  listSqlTables,
  readSqlColumns,
  runSql,
  type SqlFile,
} from "../lib/sqlCommands";
import { csvDelimiter } from "../lib/csvDelimiter";
import { isJsonTablePath } from "../lib/textFormats";
import { usedTables, type SqlTableRef } from "../lib/sqlTables";
import { useSqlLibraryStore } from "./sqlLibraryStore";
import { useSqliteStore } from "./sqliteStore";
import { useTabStore, type Tab } from "./tabStore";
import { useXlsxStore } from "./xlsxStore";

/** 中止したときのエラー (src-tauri/src/sql_commands.rs) */
const CANCELLED = "中止しました";
export const MIN_SQL_PANEL_HEIGHT = 160;

export type SqlTableDetail =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; info: SqlTableInfo };

interface SqlState {
  isOpen: boolean;
  height: number;
  query: string;
  tables: SqlTable[];
  fileErrors: { path: string; message: string }[];
  /** 開いて列を見ている表。表の名前がキー */
  details: Record<string, SqlTableDetail>;
  busy: "run" | "export" | null;
  error: string | null;
  /** 表示中の結果と、それを出した SQL */
  result: (SqlResult & { id: number; query: string }) | null;
  /** 履歴などから呼び出した SQL を書いたときの表 */
  recalled: SqlTableRef[];
  /** 呼び出す前に入力欄にあった、書きかけの SQL */
  stash: string | null;
  /** 履歴などの SQL を、実行せずに入力欄に入れる */
  recall: (sql: string, tables: SqlTableRef[]) => void;
  /** 書きかけの SQL を入力欄に戻す */
  restoreStash: () => void;
  setHeight: (height: number) => void;
  setQuery: (query: string) => void;
  open: () => void;
  close: () => void;
  /** 開いているタブに合わせて表の一覧を作り直す */
  refresh: () => Promise<void>;
  toggleTable: (name: string) => Promise<void>;
  run: (query: string) => Promise<void>;
  /** 表示中の結果を全行書き出す。書き出せたら true */
  exportResult: (outputPath: string) => Promise<boolean>;
  cancel: () => void;
}

export function isTableTab(tab: Tab): boolean {
  if (tab.format === "text") return isJsonTablePath(tab.filePath);
  return tab.format !== undefined && ["csv", "tsv", "parquet", "xlsx", "sqlite"].includes(tab.format);
}

/** 開いているタブのうち、SQL の表にできるもの */
export function sqlFiles(): SqlFile[] {
  return useTabStore
    .getState()
    .tabs.filter(isTableTab)
    .map((t) => ({ path: t.filePath, delimiter: csvDelimiter(t.filePath) }));
}

/** パネルを開いたときに入れておいた SQL。書き換えるまでは、書いたものとはみなさない */
let offeredSql = "";

/** 利用者が書いた SQL。無ければ undefined */
export function writtenSql(): string | undefined {
  const { query } = useSqlStore.getState();
  return query.trim() === "" || query === offeredSql ? undefined : query;
}

/** 開いている表と、呼び出した SQL が使う、まだ開いていない表 */
export function knownTables(): SqlTableRef[] {
  const { tables, recalled } = useSqlStore.getState();
  return [...tables, ...recalled.filter((r) => !tables.some((t) => t.name === r.name))];
}

/** 入力欄にあり、履歴にも保存した中にも無い SQL */
function unsavedSql(): string | null {
  const sql = writtenSql()?.trim();
  const { history, saved } = useSqlLibraryStore.getState();
  return sql && ![...history, ...saved].some((item) => item.sql === sql) ? sql : null;
}

export const useSqlStore = create<SqlState>((set, get) => {
  // 閉じたり開き直したりした後に届いた、古い一覧や列を捨てるための番号
  let generation = 0;
  let resultId = 0;

  const loadDetail = async (name: string) => {
    const started = generation;
    const put = (detail: SqlTableDetail) => {
      if (started !== generation || !get().details[name]) return;
      set((s) => ({ details: { ...s.details, [name]: detail } }));
    };
    set((s) => ({ details: { ...s.details, [name]: { status: "loading" } } }));
    try {
      put({ status: "ready", info: await readSqlColumns(sqlFiles(), name) });
    } catch (e) {
      put({ status: "error", message: String(e) });
    }
  };

  return {
    isOpen: false,
    height: 340,
    query: "",
    tables: [],
    fileErrors: [],
    details: {},
    busy: null,
    error: null,
    result: null,
    recalled: [],
    stash: null,

    recall: (sql, recalled) => {
      const unsaved = unsavedSql();
      // 続けて別のものを呼び出しても失われないように、履歴にも控える
      if (unsaved) useSqlLibraryStore.getState().record(unsaved, usedTables(unsaved, knownTables()), "draft");
      set((s) => ({ query: sql, recalled, error: null, stash: unsaved ?? s.stash }));
    },
    restoreStash: () => {
      const { stash } = get();
      if (stash !== null) set({ query: stash, stash: null });
    },

    setHeight: (height) => set({ height: Math.max(MIN_SQL_PANEL_HEIGHT, Math.round(height)) }),
    setQuery: (query) => set({ query }),
    open: () => set({ isOpen: true }),

    close: () => {
      generation++;
      if (get().busy) get().cancel();
      set({ isOpen: false, tables: [], fileErrors: [], details: {} });
      // 写した表が占めるメモリとディスクを返す。失敗しても、次に開いたときに作り直される
      listSqlTables([]).catch(() => {});
    },

    refresh: async () => {
      const started = ++generation;
      try {
        const { tables, errors } = await listSqlTables(sqlFiles());
        if (started !== generation) return;
        const opened = tables.filter((t) => get().details[t.name]).map((t) => t.name);
        set({ tables, fileErrors: errors, details: {} });
        const { tabs, activeTabId } = useTabStore.getState();
        const activePath = tabs.find((t) => t.id === activeTabId)?.filePath;
        const activeSheet =
          useXlsxStore.getState().tabs[activeTabId ?? ""]?.activeSheetName ??
          useSqliteStore.getState().tables[activeTabId ?? ""];
        const active = tables.filter((t) => t.path === activePath);
        const first = active.find((t) => t.sheet === activeSheet) ?? active[0] ?? tables[0];
        // 初めて開いたときは、表示中の表をすぐに実行できる形で入れておく
        if (first && get().query.trim() === "") {
          offeredSql = `SELECT *\nFROM ${first.sql}\nLIMIT 100`;
          set({ query: offeredSql });
        }
        const toLoad = opened.length > 0 ? opened : first ? [first.name] : [];
        await Promise.all(toLoad.map(loadDetail));
      } catch (e) {
        if (started === generation) set({ error: String(e) });
      }
    },

    toggleTable: async (name) => {
      if (get().details[name]) {
        set((s) => {
          const details = { ...s.details };
          delete details[name];
          return { details };
        });
      } else {
        await loadDetail(name);
      }
    },

    run: async (query) => {
      if (get().busy) return;
      set({ busy: "run", error: null, stash: null });
      const { record } = useSqlLibraryStore.getState();
      const used = usedTables(query, knownTables());
      record(query, used);
      try {
        const result = await runSql(sqlFiles(), query);
        set({ busy: null, result: { ...result, id: ++resultId, query } });
      } catch (e) {
        set({ busy: null, error: String(e) });
        if (String(e) !== CANCELLED) record(query, used, "failed");
      }
    },

    exportResult: async (outputPath) => {
      const { busy, result } = get();
      if (busy || !result) return false;
      set({ busy: "export", error: null });
      try {
        await exportSql(sqlFiles(), result.query, outputPath);
        set({ busy: null });
        return true;
      } catch (e) {
        set({ busy: null, error: String(e) });
        return false;
      }
    },

    cancel: () => {
      cancelSql().catch(() => {});
    },
  };
});
