import { create } from "zustand";
import { errorMessage } from "../lib/errorUtils";
import { searchFolder, type FolderSearchProgress } from "../lib/folderSearch";
import type { SearchOptions } from "./searchStore";

/** 途中経過を画面に反映する間隔 (ミリ秒)。小さなファイルが大量にあっても描画が詰まらないようにする */
const FLUSH_MS = 100;

type Status = "idle" | "running" | "done" | "stopped" | "error";

interface FolderSearchState {
  query: string;
  options: SearchOptions;
  status: Status;
  error: string | null;
  progress: FolderSearchProgress | null;
  /** 表示中の結果の検索条件。結果から開くときは、入力途中の語ではなくこちらを使う */
  searched: { root: string; query: string; options: SearchOptions } | null;
  setQuery: (query: string) => void;
  setOptions: (options: SearchOptions) => void;
  /** 今の条件で検索し直す */
  search: (root: string) => Promise<void>;
  /** 条件が変わっているときだけ検索する */
  searchIfChanged: (root: string) => void;
  stop: () => void;
}

let controller: AbortController | null = null;

export const useFolderSearchStore = create<FolderSearchState>((set, get) => ({
  query: "",
  options: { useRegex: false, caseSensitive: false },
  status: "idle",
  error: null,
  progress: null,
  searched: null,

  setQuery: (query) => set({ query }),
  setOptions: (options) => set({ options }),

  search: async (root) => {
    controller?.abort();
    const { query, options } = get();
    if (!query) {
      set({ status: "idle", error: null, progress: null, searched: null });
      return;
    }
    const current = new AbortController();
    controller = current;
    set({ status: "running", error: null, progress: null, searched: { root, query, options } });

    let latest: FolderSearchProgress | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (controller === current && latest) set({ progress: latest });
    };
    let status: Status = "done";
    let error: string | null = null;
    try {
      await searchFolder(root, query, options, current.signal, (progress) => {
        latest = progress;
        timer ??= setTimeout(flush, FLUSH_MS);
      });
    } catch (e) {
      if (current.signal.aborted) {
        status = "stopped";
      } else {
        status = "error";
        error = errorMessage(e);
      }
    }
    flush();
    // 次の検索が始まっていたら、その状態を上書きしない
    if (controller === current) set({ status, error });
  },

  searchIfChanged: (root) => {
    const { query, options, searched } = get();
    const same =
      searched !== null &&
      searched.root === root &&
      searched.query === query &&
      searched.options.useRegex === options.useRegex &&
      searched.options.caseSensitive === options.caseSensitive;
    if (!same && (query || searched)) void get().search(root);
  },

  stop: () => {
    controller?.abort();
    // 読んでいる途中の大きなファイルを待たずに、すぐ止まったと示す
    if (get().status === "running") set({ status: "stopped" });
  },
}));
