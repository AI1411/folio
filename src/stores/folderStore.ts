import { create } from "zustand";
import type { DirEntry } from "../types";
import { listDir } from "../lib/dirCommands";
import { errorMessage } from "../lib/errorUtils";

export type Listing =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entries: DirEntry[]; truncated: boolean };

interface FolderState {
  root: string | null;
  listings: Record<string, Listing>;
  expanded: Record<string, boolean>;
  openFolder: (path: string) => Promise<void>;
  toggle: (path: string) => Promise<void>;
  closeFolder: () => void;
}

async function load(path: string, set: (f: (s: FolderState) => Partial<FolderState>) => void) {
  set((s) => ({ listings: { ...s.listings, [path]: { status: "loading" } } }));
  try {
    const { entries, truncated } = await listDir(path);
    set((s) => ({ listings: { ...s.listings, [path]: { status: "ready", entries, truncated } } }));
  } catch (e) {
    set((s) => ({ listings: { ...s.listings, [path]: { status: "error", message: errorMessage(e) } } }));
  }
}

export const useFolderStore = create<FolderState>((set, get) => ({
  root: null,
  listings: {},
  expanded: {},

  openFolder: async (path) => {
    set({ root: path, listings: {}, expanded: { [path]: true } });
    await load(path, set);
  },

  toggle: async (path) => {
    const open = !get().expanded[path];
    set((s) => ({ expanded: { ...s.expanded, [path]: open } }));
    if (open && !get().listings[path]) await load(path, set);
  },

  closeFolder: () => set({ root: null, listings: {}, expanded: {} }),
}));

export interface Row {
  entry: DirEntry;
  depth: number;
}

/** 展開されているフォルダの中身を含め、画面に出る順に並べる */
export function visibleRows(
  root: string | null,
  listings: Record<string, Listing>,
  expanded: Record<string, boolean>,
): Row[] {
  const rows: Row[] = [];
  const walk = (dir: string, depth: number) => {
    const l = listings[dir];
    if (l?.status !== "ready") return;
    for (const entry of l.entries) {
      rows.push({ entry, depth });
      if (entry.is_dir && expanded[entry.path]) walk(entry.path, depth + 1);
    }
  };
  if (root) walk(root, 0);
  return rows;
}
