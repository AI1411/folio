import { create } from "zustand";
import type { FileFormat } from "../types";
import { cleanupTabStores } from "../lib/cleanupTabStores";
import { useReviewStore } from "./reviewStore";
import { rememberClosed } from "../lib/closedTabStack";

export interface Tab {
  id: string;
  title: string;
  filePath: string;
  format?: FileFormat;
  isDirty: boolean;
  reloadCount: number;
  /** 標準入力を保存したファイルなど、後で消えるもの。次回の起動時には開き直さない */
  temporary?: boolean;
  /** 開いたときに出力が続いていた標準入力。末尾を追って表示する */
  live?: boolean;
}

interface TabState {
  tabs: Tab[];
  activeTabId: string | null;
  addTab: (tab: Tab) => void;
  removeTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  reorderTabs: (dragId: string, toIndex: number) => void;
  closeOtherTabs: (id: string) => void;
  closeTabsToRight: (id: string) => void;
  setDirty: (id: string, isDirty: boolean) => void;
  bumpReload: (id: string) => void;
}

/** 開き直せるように控えてから、ビューアの状態を片付ける */
function discard(tabs: Tab[], closing: Tab[]): void {
  rememberClosed(tabs, closing);
  for (const tab of closing) cleanupTabStores(tab.id);
}

export const useTabStore = create<TabState>((set, get) => ({
  tabs: [],
  activeTabId: null,

  addTab: (tab) => {
    const existing = get().tabs.find((t) => t.filePath === tab.filePath);
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }
    set((state) => ({ tabs: [...state.tabs, tab] }));
  },

  removeTab: (id) => {
    const { tabs } = get();
    discard(tabs, tabs.filter((t) => t.id === id));
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.id === id);
      const newTabs = state.tabs.filter((t) => t.id !== id);
      let newActiveId = state.activeTabId;
      if (state.activeTabId === id) {
        if (newTabs.length === 0) {
          newActiveId = null;
        } else {
          // 左隣を優先、なければ右隣
          newActiveId = newTabs[Math.max(0, idx - 1)].id;
        }
      }
      return { tabs: newTabs, activeTabId: newActiveId };
    });
  },

  setActiveTab: (id) => {
    // 変更のレビューはタブの上に重ねているので、タブを選んだら退ける
    useReviewStore.getState().hide();
    set({ activeTabId: id });
  },

  reorderTabs: (dragId, toIndex) =>
    set((state) => {
      const fromIndex = state.tabs.findIndex((t) => t.id === dragId);
      if (fromIndex === -1) return {};
      const newTabs = [...state.tabs];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      return { tabs: newTabs };
    }),

  closeOtherTabs: (id) => {
    const { tabs } = get();
    discard(tabs, tabs.filter((t) => t.id !== id));
    set({
      tabs: tabs.filter((t) => t.id === id),
      activeTabId: id,
    });
  },

  closeTabsToRight: (id) => {
    const { tabs, activeTabId } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    discard(tabs, tabs.slice(idx + 1));
    const newTabs = tabs.slice(0, idx + 1);
    const stillActive =
      activeTabId != null && newTabs.some((t) => t.id === activeTabId);
    set({
      tabs: newTabs,
      activeTabId: stillActive ? activeTabId : id,
    });
  },

  setDirty: (id, isDirty) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, isDirty } : t)),
    })),

  bumpReload: (id) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id ? { ...t, reloadCount: t.reloadCount + 1 } : t
      ),
    })),
}));
