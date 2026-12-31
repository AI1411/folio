import { create } from "zustand";

/** 「列の要約」を出しているか。どの表でも共通にして、ファイルを移っても出したままにする */
export const useSummaryStore = create<{ isOpen: boolean }>(() => ({ isOpen: false }));

export const toggleSummary = () => useSummaryStore.setState((s) => ({ isOpen: !s.isOpen }));
