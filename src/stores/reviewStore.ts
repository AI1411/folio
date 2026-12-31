import { create } from "zustand";
import { gitChanges, gitRevisions } from "../lib/diffCommands";
import { errorMessage } from "../lib/errorUtils";
import type { ChangedFile, ChangeList, ReviewScope, Revisions } from "../types";
import { useFolderStore } from "./folderStore";

interface ReviewState {
  /** list を調べたフォルダ */
  root: string | null;
  scope: ReviewScope;
  /** 見るコミットを選んでいる途中 */
  picking: boolean;
  /** 範囲に選べるブランチとコミット。まだ調べていなければ null */
  revisions: Revisions | null;
  list: ChangeList | null;
  error: string | null;
  /** 差分を出しているファイル。コミットするなどで一覧から消えても、別のファイルを選ぶまで残す */
  shown: ChangedFile | null;
  refresh: () => Promise<void>;
  /** 見る範囲を変える。一覧を読み終えると終わる */
  setScope: (scope: ReviewScope) => Promise<void>;
  startPicking: () => void;
  loadRevisions: () => Promise<void>;
  show: (file: ChangedFile) => void;
  hide: () => void;
  /** 一覧で delta 個先のファイルへ移る。端では止まる。何も出していなければ、端のファイルを出す */
  step: (delta: 1 | -1) => void;
}

const isSame = (a: ReviewScope, b: ReviewScope): boolean =>
  a.kind === "branch" ? b.kind === "branch" && a.base === b.base : a.kind === "commit" ? b.kind === "commit" && a.id === b.id : a.kind === b.kind;

export const useReviewStore = create<ReviewState>((set, get) => {
  let refreshing: Promise<void> | null = null;

  const load = async () => {
    const root = useFolderStore.getState().root;
    if (root !== get().root) {
      set({ root, scope: { kind: "working" }, picking: false, revisions: null, list: null, error: null, shown: null });
    }
    if (root === null) return;
    const { scope } = get();
    // コミットの中身は、後から変わらない
    if (scope.kind === "commit" && get().list) return;
    let next: Pick<ReviewState, "list" | "error">;
    try {
      next = { list: await gitChanges(root, scope), error: null };
    } catch (e) {
      next = { list: null, error: errorMessage(e) };
    }
    const { list, error, shown } = get();
    // 待つ間に別のフォルダや範囲を選んでいたら、もう使わない
    if (useFolderStore.getState().root !== root || get().scope !== scope) return;
    // 同じ内容なら、差分を読み直させない
    if (next.error === error && JSON.stringify(next.list) === JSON.stringify(list)) return;
    set({ ...next, shown: next.list?.files.find((f) => f.path === shown?.path) ?? shown });
  };

  return {
    root: null,
    scope: { kind: "working" },
    picking: false,
    revisions: null,
    list: null,
    error: null,
    shown: null,

    refresh: () => (refreshing ??= load().finally(() => { refreshing = null; })),
    setScope: async (scope) => {
      // フォルダを開いてからまだ調べていなければ、先に調べる。後だと、選んだ範囲が元に戻る
      if (get().root !== useFolderStore.getState().root) await get().refresh();
      set({ picking: false });
      if (!isSame(scope, get().scope)) set({ scope, list: null, error: null, shown: null });
      // 前の範囲を調べている途中なら、その結果は捨てられるので、終わってから調べ直す
      await refreshing;
      await get().refresh();
    },
    startPicking: () => {
      set({ picking: true, shown: null });
      void get().loadRevisions();
    },
    loadRevisions: async () => {
      const root = useFolderStore.getState().root;
      if (root === null) return;
      try {
        const revisions = await gitRevisions(root);
        if (useFolderStore.getState().root === root) set({ revisions });
      } catch (e) {
        if (useFolderStore.getState().root === root) set({ revisions: null, error: errorMessage(e) });
      }
    },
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
