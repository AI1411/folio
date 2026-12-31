import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { SqlTableRef } from "../lib/sqlTables";
import { useSettingsStore } from "./settingsStore";
import { showError } from "./toastStore";

const HISTORY_KEY = "sql_history";
const SAVED_KEY = "sql_saved";
export const MAX_HISTORY = 200;
/** これより長い SQL は残さない。貼り付けたデータで保存ファイルが膨らむのを防ぐ */
const MAX_SQL_LENGTH = 100_000;
const MAX_NAME_LENGTH = 100;

export interface SqlHistoryEntry {
  id: string;
  sql: string;
  /** 最後に実行した時刻 (ミリ秒) */
  at: number;
  tables: SqlTableRef[];
  /** failed はエラーになったもの、draft は実行しないまま控えたもの */
  state?: "failed" | "draft";
}

export interface SavedSql {
  id: string;
  name: string;
  sql: string;
  at: number;
  tables: SqlTableRef[];
}

interface SqlLibraryState {
  /** 新しい順 */
  history: SqlHistoryEntry[];
  /** 名前を付けた SQL。履歴とは別のファイルに残す */
  saved: SavedSql[];
  /** 実行したものを履歴の先頭に置く。直前と同じ SQL なら 1 つにまとめる */
  record: (sql: string, tables: SqlTableRef[], state?: SqlHistoryEntry["state"]) => void;
  removeHistory: (id: string) => void;
  clearHistory: () => void;
  /** 消した履歴を戻す。消した後に実行したものの後ろに並べる */
  restoreHistory: (removed: SqlHistoryEntry[]) => void;
  /** 同じ名前があれば中身を置き換える */
  save: (name: string, sql: string, tables: SqlTableRef[]) => void;
  rename: (id: string, name: string) => void;
  removeSaved: (id: string) => void;
  restoreSaved: (item: SavedSql) => void;
  loadFromDisk: () => Promise<void>;
}

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
/** 必要な項目だけにする。表の列などは残さない */
const refsOf = (tables: SqlTableRef[]): SqlTableRef[] => tables.map(({ name, path, sheet }) => ({ name, path, sheet }));

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function parseRefs(value: unknown): SqlTableRef[] {
  return (Array.isArray(value) ? value : []).flatMap((t: unknown) =>
    isObject(t) && typeof t.name === "string" && typeof t.path === "string"
      ? [{ name: t.name, path: t.path, sheet: typeof t.sheet === "string" ? t.sheet : null }]
      : []);
}

/** 保存された内容を項目ごとに検査し、不正なものは捨てる */
function parseItems(value: unknown) {
  return (Array.isArray(value) ? value : []).flatMap((item: unknown) =>
    isObject(item) && typeof item.id === "string" && typeof item.sql === "string" && typeof item.at === "number"
      ? [{ id: item.id, sql: item.sql, at: item.at, tables: parseRefs(item.tables), item }]
      : []);
}

export const parseHistory = (value: unknown): SqlHistoryEntry[] =>
  parseItems(value).slice(0, MAX_HISTORY).map(({ item, ...rest }) =>
    item.state === "failed" || item.state === "draft" ? { ...rest, state: item.state } : rest);

export const parseSaved = (value: unknown): SavedSql[] =>
  parseItems(value).flatMap(({ item, ...rest }) => (typeof item.name === "string" ? [{ ...rest, name: item.name }] : []));

export const useSqlLibraryStore = create<SqlLibraryState>((set, get) => {
  // 読めなかったファイルや、まだ読んでいないファイルを、空の内容で上書きしない
  const readable = { [HISTORY_KEY]: false, [SAVED_KEY]: false };
  let loading: Promise<void> | null = null;
  // 続けて保存しても、古い内容が後から書かれないように順に書く
  let writing = Promise.resolve();

  const write = (key: typeof HISTORY_KEY | typeof SAVED_KEY) => {
    writing = writing.then(async () => {
      if (!readable[key]) {
        if (key === SAVED_KEY) showError("保存した SQL のファイルを読めないため、変更はアプリを閉じると失われます");
        return;
      }
      const keeps = useSettingsStore.getState().keepSqlHistory;
      const value = key === SAVED_KEY ? get().saved : keeps ? get().history : [];
      try {
        await invoke("save_app_data", { key, value: JSON.stringify(value) });
      } catch (e) {
        showError(`SQL を保存できませんでした: ${String(e)}`);
      }
    });
  };
  const putHistory = (history: SqlHistoryEntry[]) => {
    set({ history: history.slice(0, MAX_HISTORY) });
    write(HISTORY_KEY);
  };
  const putSaved = (saved: SavedSql[]) => {
    set({ saved });
    write(SAVED_KEY);
  };
  const read = async <T>(key: typeof HISTORY_KEY | typeof SAVED_KEY, parse: (value: unknown) => T[]): Promise<T[]> => {
    try {
      const raw = await invoke<string | null>("load_app_data", { key });
      const items = parse(raw ? JSON.parse(raw) : []);
      readable[key] = true;
      return items;
    } catch (e) {
      console.warn(`Failed to load ${key}:`, e);
      return [];
    }
  };

  // 設定を切ったら、ファイルに残っている履歴もすぐに消す
  useSettingsStore.subscribe((s, before) => {
    if (s.keepSqlHistory !== before.keepSqlHistory && loading) write(HISTORY_KEY);
  });

  return {
    history: [],
    saved: [],

    record: (rawSql, tables, state) => {
      const sql = rawSql.trim();
      if (sql === "" || sql.length > MAX_SQL_LENGTH) return;
      const { history } = get();
      const rest = history[0]?.sql === sql ? history.slice(1) : history;
      const entry: SqlHistoryEntry = { id: newId(), sql, at: Date.now(), tables: refsOf(tables) };
      putHistory([state ? { ...entry, state } : entry, ...rest]);
    },
    removeHistory: (id) => putHistory(get().history.filter((h) => h.id !== id)),
    clearHistory: () => putHistory([]),
    restoreHistory: (removed) => putHistory([...get().history, ...removed]),

    save: (rawName, sql, tables) => {
      const name = cleanName(rawName);
      if (!name || !sql.trim()) return;
      const item: SavedSql = { id: newId(), name, sql: sql.trim(), at: Date.now(), tables: refsOf(tables) };
      const { saved } = get();
      const same = saved.find((s) => s.name === name);
      putSaved(same ? saved.map((s) => (s === same ? { ...item, id: s.id } : s)) : [item, ...saved]);
    },
    rename: (id, rawName) => {
      const name = cleanName(rawName);
      if (name) putSaved(get().saved.map((s) => (s.id === id ? { ...s, name } : s)));
    },
    removeSaved: (id) => putSaved(get().saved.filter((s) => s.id !== id)),

    restoreSaved: (item) => putSaved([item, ...get().saved]),

    loadFromDisk: () =>
      (loading ??= (async () => {
        const [history, saved] = await Promise.all([read(HISTORY_KEY, parseHistory), read(SAVED_KEY, parseSaved)]);
        // 読み終わる前に実行したものがあれば、その後ろに並べる
        const early = get().history.length > 0;
        set((s) => ({ history: [...s.history, ...history].slice(0, MAX_HISTORY), saved: [...s.saved, ...saved] }));
        if (early) write(HISTORY_KEY);
      })()),
  };
});
