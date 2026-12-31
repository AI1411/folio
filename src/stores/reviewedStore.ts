import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { ChangedFile } from "../types";
import { useReviewStore } from "./reviewStore";
import { showError } from "./toastStore";

const STORAGE_KEY = "reviewed_changes";
/** 残しておく印の数。超えたら古いものから消す */
const MAX_MARKS = 10_000;

/** 変わる前と後の中身も含めるので、書き換わると印が外れ、コミットしただけなら残る */
const keyOf = (root: string, file: ChangedFile) => `${root}/${file.path}\n${file.id}`;

interface ReviewedState {
  /** 確認済みの変更。付けた順 */
  marks: ReadonlySet<string>;
  isReviewed: (root: string, file: ChangedFile) => boolean;
  set: (root: string, file: ChangedFile, reviewed: boolean) => void;
  loadFromDisk: () => Promise<void>;
}

export const useReviewedStore = create<ReviewedState>((set, get) => ({
  marks: new Set(),
  isReviewed: (root, file) => get().marks.has(keyOf(root, file)),
  set: (root, file, reviewed) => {
    const key = keyOf(root, file);
    const kept = [...get().marks].filter((k) => k !== key);
    const marks = (reviewed ? [...kept, key] : kept).slice(-MAX_MARKS);
    set({ marks: new Set(marks) });
    invoke("save_app_data", { key: STORAGE_KEY, value: JSON.stringify(marks) }).catch((e) =>
      showError(`確認済みの印を保存できませんでした: ${String(e)}`)
    );
  },
  loadFromDisk: async () => {
    try {
      const saved: unknown = JSON.parse((await invoke<string | null>("load_app_data", { key: STORAGE_KEY })) ?? "[]");
      if (!Array.isArray(saved)) return;
      set({ marks: new Set([...saved.filter((k) => typeof k === "string"), ...get().marks]) });
    } catch (e) {
      console.warn("Failed to load reviewed marks:", e);
    }
  },
}));

/** 差分を出しているファイルを確認済みにし、その後ろのまだ見ていないファイルへ移る。もう無ければ false */
export function finishShown(): boolean {
  const { root, list, shown, show } = useReviewStore.getState();
  const files = list?.files ?? [];
  const at = files.findIndex((f) => f.path === shown?.path);
  if (root === null || at < 0) return true;
  const { set, isReviewed } = useReviewedStore.getState();
  set(root, files[at], true);
  const next = [...files.slice(at + 1), ...files.slice(0, at)].find((f) => !isReviewed(root, f));
  if (next) show(next);
  return next !== undefined;
}
