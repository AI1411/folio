import { create } from "zustand";
import { gitChanges } from "../lib/diffCommands";
import { errorMessage } from "../lib/errorUtils";
import type { ChangedFile, ChangeList } from "../types";
import { useFolderStore } from "./folderStore";

interface ReviewState {
  /** list を調べたフォルダ */
  root: string | null;
  list: ChangeList | null;
  error: string | null;
  /** 差分を出しているファイル。コミットするなどで一覧から消えても、別のファイルを選ぶまで残す */
  shown: ChangedFile | null;
  refresh: () => Promise<void>;
  show: (file: ChangedFile) => void;
  hide: () => void;
  /** 一覧で delta 個先のファイルへ移る。端では止まる。何も出していなければ、端のファイルを出す */
  step: (delta: 1 | -1) => void;
}

export const useReviewStore = create<ReviewState>((set, get) => {
  let refreshing: Promise<void> | null = null;

  const load = async () => {
    const root = useFolderStore.getState().root;
    if (root !== get().root) set({ root, list: null, error: null, shown: null });
    if (root === null) return;
    let next: Pick<ReviewState, "list" | "error">;
    try {
      next = { list: await gitChanges(root), error: null };
    } catch (e) {
      next = { list: null, error: errorMessage(e) };
    }
    const { list, error, shown } = get();
    // 待つ間に別のフォルダを開いていたら、もう使わない
    if (useFolderStore.getState().root !== root) return;
    // 同じ内容なら、差分を読み直させない
    if (next.error === error && JSON.stringify(next.list) === JSON.stringify(list)) return;
    set({ ...next, shown: next.list?.files.find((f) => f.path === shown?.path) ?? shown });
  };

  return {
    root: null,
    list: null,
    error: null,
    shown: null,

    refresh: () => (refreshing ??= load().finally(() => { refreshing = null; })),
    show: (shown) => set({ shown }),
    hide: () => {
      if (get().shown) set({ shown: null });
    },
    step: (delta) => {
      const { list, shown } = get();
      const files = list?.files ?? [];
      if (files.length === 0) return;
      if (!shown) return set({ shown: delta > 0 ? files[0] : files[files.length - 1] });
      const at = files.findIndex((f) => f.path === shown.path);
      if (at >= 0) return set({ shown: files[at + delta] ?? shown });
      // 一覧から消えていたら、あった場所の隣へ移る。一覧は Rust がバイト順に並べている
      const after = files.findIndex((f) => f.path > shown.path);
      const next = delta > 0 ? after : (after < 0 ? files.length : after) - 1;
      set({ shown: files[next] ?? shown });
    },
  };
});

/** 一覧の中での位置 (0 始まり)。無ければ -1 */
export const shownIndex = ({ list, shown }: Pick<ReviewState, "list" | "shown">): number =>
  list && shown ? list.files.findIndex((f) => f.path === shown.path) : -1;
