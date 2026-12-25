import { create } from "zustand";
import type { DiffBase } from "../types";
import type { Tab } from "./tabStore";

interface DiffStore {
  /** タブごとの比べる相手。無いタブは、ふだんの表示 */
  bases: Record<string, DiffBase>;
  show: (tabId: string, base: DiffBase) => void;
  close: (tabId: string) => void;
}

export const useDiffStore = create<DiffStore>((set) => ({
  bases: {},
  show: (tabId, base) => set((s) => ({ bases: { ...s.bases, [tabId]: base } })),
  close: (tabId) =>
    set((s) => {
      const bases = { ...s.bases };
      delete bases[tabId];
      return { bases };
    }),
}));

/** 中身を比べられる形式か */
export function isComparable(tab: Tab | undefined): tab is Tab {
  return tab?.format !== undefined && ["csv", "tsv", "markdown", "text"].includes(tab.format);
}
