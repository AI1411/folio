import { create } from "zustand";
import type { HitPlace } from "../types";
import { useTabStore } from "./tabStore";

/** 1 つのタブで、同じ値が見つかった場所 */
export interface TraceFile {
  /** 調べたときの reloadCount。ファイルが読み直されたら調べ直す */
  reloadCount: number;
  places: HitPlace[];
  /** ほかにも一致がある */
  truncated: boolean;
  /** 調べられなかった理由 */
  error: string | null;
}

export interface TraceSpot {
  tabId: string;
  /** places の何番目か */
  index: number;
}

/** 値を選んだ場所。表示から場所を決められないときは、上から何番目に光っている箇所かで表す */
export interface TraceOrigin {
  tabId: string;
  place: HitPlace | { kind: "nth"; index: number };
}

interface TraceStore {
  /** 追っている値 */
  value: string | null;
  /** 調べ終えたタブの結果 */
  files: Record<string, TraceFile>;
  current: TraceSpot | null;
  origin: TraceOrigin | null;
  /** 別の箇所へ移るたびに増える。値を選んだだけでは増えない */
  jumpSeq: number;
  /** current の箇所へ動かす途中か。動かし終えたビューアが finishJump で下ろす */
  jumping: boolean;
  start: (value: string, origin: TraceOrigin) => void;
  setFile: (tabId: string, file: TraceFile) => void;
  /** 次 (1) か前 (-1) の箇所へ、タブをまたいで移る */
  step: (delta: 1 | -1) => void;
  goTo: (spot: TraceSpot) => void;
  finishJump: () => void;
  close: () => void;
}

function originIndex(places: HitPlace[], origin: TraceOrigin["place"]): number {
  if (origin.kind === "nth") return Math.min(origin.index, places.length - 1);
  const key = (p: HitPlace) => {
    if (p.kind === "cell") return `${p.sheet ?? ""}\n${p.row}:${p.col}`;
    return p.kind === "line" ? String(p.line) : `${p.pageIndex}:${p.matchIndexOnPage}`;
  };
  return Math.max(places.findIndex((p) => p.kind === origin.kind && key(p) === key(origin)), 0);
}

/** 見つかった箇所を、タブの並び順に並べる */
export function traceSpots(files: Record<string, TraceFile>, tabIds: string[]): TraceSpot[] {
  return tabIds.flatMap((tabId) => (files[tabId]?.places ?? []).map((_, index) => ({ tabId, index })));
}

export const useTraceStore = create<TraceStore>((set, get) => ({
  value: null,
  files: {},
  current: null,
  origin: null,
  jumpSeq: 0,
  jumping: false,

  start: (value, origin) => {
    const { value: before, files } = get();
    if (value !== before) {
      set({ value, files: {}, current: null, origin, jumping: false });
      return;
    }
    const places = files[origin.tabId]?.places ?? [];
    set({
      origin,
      jumping: false,
      current: places.length > 0 ? { tabId: origin.tabId, index: originIndex(places, origin.place) } : null,
    });
  },

  setFile: (tabId, file) =>
    set((s) => {
      const count = file.places.length;
      let { current } = s;
      if (current?.tabId === tabId) {
        current = count > 0 ? { tabId, index: Math.min(current.index, count - 1) } : null;
      } else if (!current && s.origin?.tabId === tabId && count > 0) {
        current = { tabId, index: originIndex(file.places, s.origin.place) };
      }
      return { files: { ...s.files, [tabId]: file }, current };
    }),

  step: (delta) => {
    const { files, current, goTo } = get();
    const spots = traceSpots(files, useTabStore.getState().tabs.map((t) => t.id));
    if (spots.length === 0) return;
    const at = spots.findIndex((s) => s.tabId === current?.tabId && s.index === current.index);
    const next = at < 0 ? (delta > 0 ? 0 : spots.length - 1) : (at + delta + spots.length) % spots.length;
    goTo(spots[next]);
  },

  goTo: (spot) => {
    set((s) => ({ current: spot, jumpSeq: s.jumpSeq + 1, jumping: true }));
    useTabStore.getState().setActiveTab(spot.tabId);
  },

  finishJump: () => set({ jumping: false }),
  close: () => set({ value: null, files: {}, current: null, origin: null, jumping: false }),
}));

/** 今指している場所 */
export function currentPlace(state: Pick<TraceStore, "files" | "current">, tabId: string): HitPlace | null {
  if (state.current?.tabId !== tabId) return null;
  return state.files[tabId]?.places[state.current.index] ?? null;
}
