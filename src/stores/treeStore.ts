import { create } from "zustand";
import type { TreeView } from "../lib/dataTree";

/** テキストの代わりに見せる形 */
export type DataView = "tree" | "table";

export interface TreeTabState {
  /** null ならテキストのまま */
  shown: DataView | null;
  /** ツリーや表に切り替えた時点の searchStore.jumpSeq。それより後の移動だけがテキスト表示に戻す */
  shownAtJump: number;
  view: TreeView;
  selectedId: string | null;
  scrollTop: number;
}

interface TreeStore {
  tabs: Record<string, TreeTabState>;
  setShown: (tabId: string, shown: DataView | null, jumpSeq?: number) => void;
  toggle: (tabId: string, id: string, open: boolean) => void;
  openAll: (tabId: string) => void;
  closeAll: (tabId: string) => void;
  select: (tabId: string, id: string) => void;
  /** 行を選び、上の階層をすべて開いて見えるようにする */
  reveal: (tabId: string, id: string, ancestors: string[]) => void;
  keepScroll: (tabId: string, scrollTop: number) => void;
  removeTab: (tabId: string) => void;
}

/** 開いた直後は、最上位とその直下の中身まで見せる */
const DEFAULT_DEPTH = 2;

export const defaultTreeTab: TreeTabState = {
  shown: null,
  shownAtJump: 0,
  view: { defaultDepth: DEFAULT_DEPTH, overrides: {} },
  selectedId: null,
  scrollTop: 0,
};

export const useTreeStore = create<TreeStore>((set) => {
  const update = (tabId: string, change: (tab: TreeTabState) => Partial<TreeTabState>) =>
    set((state) => {
      const tab = state.tabs[tabId] ?? defaultTreeTab;
      return { tabs: { ...state.tabs, [tabId]: { ...tab, ...change(tab) } } };
    });

  return {
    tabs: {},
    setShown: (tabId, shown, jumpSeq = 0) => update(tabId, () => ({ shown, shownAtJump: jumpSeq })),
    toggle: (tabId, id, open) =>
      update(tabId, ({ view }) => ({ view: { ...view, overrides: { ...view.overrides, [id]: open } } })),
    openAll: (tabId) => update(tabId, () => ({ view: { defaultDepth: Infinity, overrides: {} } })),
    // 最上位だけは開いたままにする
    closeAll: (tabId) => update(tabId, () => ({ view: { defaultDepth: 1, overrides: {} } })),
    select: (tabId, id) => update(tabId, () => ({ selectedId: id })),
    reveal: (tabId, id, ancestors) =>
      update(tabId, ({ view }) => ({
        selectedId: id,
        view: { ...view, overrides: { ...view.overrides, ...Object.fromEntries(ancestors.map((a) => [a, true])) } },
      })),
    keepScroll: (tabId, scrollTop) => update(tabId, () => ({ scrollTop })),
    removeTab: (tabId) =>
      set((state) => {
        const next = { ...state.tabs };
        delete next[tabId];
        return { tabs: next };
      }),
  };
});
