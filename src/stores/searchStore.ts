import { create } from "zustand";
import type { HitPlace } from "../types";

export interface SearchOptions {
  useRegex: boolean;
  caseSensitive: boolean;
}

export interface CellMatch {
  row: number;
  col: number;
}

/** PDF search hit: 0-based page index + occurrence on that page. */
export interface PdfMatch {
  pageIndex: number;
  matchIndexOnPage: number;
}

/** フォルダ内検索の結果や、行番号の指定で開いた場所 */
export interface SearchJump {
  filePath: string;
  place: HitPlace;
}

interface SearchStore {
  isOpen: boolean;
  query: string;
  options: SearchOptions;
  matchCount: number;
  currentMatchIndex: number;
  cellMatches: CellMatch[];
  pdfMatches: PdfMatch[];
  /**
   * 開いたファイルで最初に指す一致。読み込みや色付けのたびに一致を数え直しても同じ場所を
   * 指し続けられるよう、利用者が次へ進むか検索語を変えるまで残す
   */
  jump: SearchJump | null;
  /** jumpTo のたびに増える。同じ検索語で別の結果を選んだときも、ビューアに探し直させる */
  jumpSeq: number;
  /** focusSearch のたびに増える。検索欄が開いたままでも、フォーカスを移させる */
  focusSeq: number;
  setOpen: (open: boolean) => void;
  /** ⌘F。検索欄を開き、開いていればそこへ移る */
  focusSearch: () => void;
  setQuery: (query: string) => void;
  setOptions: (options: SearchOptions) => void;
  /** 検索バーを開き、指定した場所の一致へ移動する */
  jumpTo: (jump: SearchJump, query: string, options: SearchOptions) => void;
  /** 検索はせずに、指定した行 (0 始まり) へ移動する。検索中なら終える */
  goToLine: (filePath: string, line: number, cells?: { cols?: [number, number]; sheet?: string | null }) => void;
  /** 各 set*Matches の index は、最初に指す一致の番号 */
  setMatchCount: (count: number, index?: number) => void;
  setCellMatches: (matches: CellMatch[], index?: number) => void;
  setPdfMatches: (matches: PdfMatch[], index?: number) => void;
  nextMatch: () => void;
  prevMatch: () => void;
  close: () => void;
}

export const useSearchStore = create<SearchStore>((set, get) => ({
  isOpen: false,
  query: "",
  options: { useRegex: false, caseSensitive: false },
  matchCount: 0,
  currentMatchIndex: 0,
  cellMatches: [],
  pdfMatches: [],
  jump: null,
  jumpSeq: 0,
  focusSeq: 0,

  setOpen: (open) => set({ isOpen: open }),
  focusSearch: () => set((s) => ({ isOpen: true, focusSeq: s.focusSeq + 1 })),
  setQuery: (query) => set({ query, currentMatchIndex: 0, jump: null }),
  setOptions: (options) => set({ options, currentMatchIndex: 0, jump: null }),
  jumpTo: (jump, query, options) =>
    set((s) => ({ isOpen: true, query, options, jump, jumpSeq: s.jumpSeq + 1 })),
  goToLine: (filePath, line, cells) => {
    get().close();
    set((s) => ({ jump: { filePath, place: { kind: "line", line, ...cells } }, jumpSeq: s.jumpSeq + 1 }));
  },
  setMatchCount: (matchCount, index = 0) => set({ matchCount, currentMatchIndex: index }),
  setCellMatches: (cellMatches, index = 0) =>
    set({ cellMatches, matchCount: cellMatches.length, currentMatchIndex: index }),
  setPdfMatches: (pdfMatches, index = 0) =>
    set({ pdfMatches, matchCount: pdfMatches.length, currentMatchIndex: index }),
  nextMatch: () => {
    const { matchCount, currentMatchIndex } = get();
    if (matchCount === 0) return;
    set({ currentMatchIndex: (currentMatchIndex + 1) % matchCount, jump: null });
  },
  prevMatch: () => {
    const { matchCount, currentMatchIndex } = get();
    if (matchCount === 0) return;
    set({ currentMatchIndex: (currentMatchIndex - 1 + matchCount) % matchCount, jump: null });
  },
  close: () =>
    set({
      isOpen: false,
      query: "",
      cellMatches: [],
      pdfMatches: [],
      matchCount: 0,
      currentMatchIndex: 0,
      jump: null,
    }),
}));
