import { create } from "zustand";
import {
  clearReadMarks,
  closeReadMarks,
  diffSinceRead,
  markedPositions,
  markRead,
  type MarkSource,
  type MarkTarget,
  type UnreadMarks,
} from "../lib/readMarks";
import { useSettingsStore } from "./settingsStore";
import { useTabStore } from "./tabStore";

interface Shown {
  target: MarkTarget;
  source: MarkSource;
}

interface ReadMarksStore {
  tabs: Record<string, UnreadMarks | undefined>;
  /** 画面に出した内容を、前回読んだ内容と比べる。ownEdit は、このアプリで編集して保存した内容 */
  load: (tabId: string, target: MarkTarget, source: MarkSource, ownEdit?: boolean) => Promise<void>;
  /** positions を読み終えたことにする */
  read: (tabId: string, positions: number[]) => Promise<void>;
  readAll: (tabId: string) => Promise<void>;
  removeTab: (tabId: string) => void;
  /** 機能の入り切り。切ると、これまでの記録も消す */
  setEnabled: (enabled: boolean) => Promise<void>;
}

/** 各タブが今出している内容。機能を入れ直したときに比べ直す */
const shown = new Map<string, Shown>();
/** 古い結果で新しい結果を上書きしないよう、タブごとに順番に実行する */
const queues = new Map<string, Promise<void>>();

function enqueue(tabId: string, task: () => Promise<void>): Promise<void> {
  const next = (queues.get(tabId) ?? Promise.resolve()).then(task).catch((err) => {
    // 印が出ないだけでファイルは読めるので、作業の邪魔はしない
    console.warn("Failed to update read marks:", err);
  });
  queues.set(tabId, next);
  return next;
}

export const useReadMarksStore = create<ReadMarksStore>((set, get) => {
  const setMarks = (tabId: string, marks: UnreadMarks | undefined) =>
    set((state) => ({ tabs: { ...state.tabs, [tabId]: marks } }));

  return {
    tabs: {},

    load: (tabId, target, source, ownEdit = false) => {
      const before = shown.get(tabId)?.target;
      const current: Shown = { target, source };
      shown.set(tabId, current);
      // 別のシートに移ったら、前のシートの印を残さない
      if (before && (before.path !== target.path || before.part !== target.part)) setMarks(tabId, undefined);
      return enqueue(tabId, async () => {
        const temporary = useTabStore.getState().tabs.find((t) => t.id === tabId)?.temporary;
        if (!useSettingsStore.getState().markChanges || temporary) return;
        const marks = await diffSinceRead(target, source, ownEdit);
        // 待つ間にタブを閉じたり、別の内容に替わったりしたら捨てる
        if (shown.get(tabId) === current) setMarks(tabId, marks ?? undefined);
      });
    },

    read: (tabId, positions) => {
      const version = get().tabs[tabId]?.version;
      const target = shown.get(tabId)?.target;
      if (version === undefined || !target || positions.length === 0) return Promise.resolve();
      return enqueue(tabId, async () => {
        const marks = await markRead(target, version, positions);
        if (marks && get().tabs[tabId]?.version === version) setMarks(tabId, marks);
      });
    },

    readAll: (tabId) => {
      const marks = get().tabs[tabId];
      return marks ? get().read(tabId, markedPositions(marks)) : Promise.resolve();
    },

    removeTab: (tabId) => {
      const path = shown.get(tabId)?.target.path;
      shown.delete(tabId);
      if (path) void enqueue(tabId, () => closeReadMarks(path)).then(() => queues.delete(tabId));
      set((state) => {
        const tabs = { ...state.tabs };
        delete tabs[tabId];
        return { tabs };
      });
    },

    setEnabled: async (enabled) => {
      useSettingsStore.getState().setMarkChanges(enabled);
      if (enabled) {
        await Promise.all([...shown].map(([tabId, { target, source }]) => get().load(tabId, target, source)));
        return;
      }
      await Promise.all(queues.values());
      set({ tabs: {} });
      await clearReadMarks();
    },
  };
});
