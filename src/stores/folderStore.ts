import { create } from "zustand";
import type { DirEntry } from "../types";
import { folderTimes, listDir } from "../lib/dirCommands";
import { errorMessage } from "../lib/errorUtils";

export type Listing =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entries: DirEntry[]; truncated: boolean; modified?: number | null };

interface FolderState {
  root: string | null;
  listings: Record<string, Listing>;
  expanded: Record<string, boolean>;
  openFolder: (path: string) => Promise<void>;
  toggle: (path: string) => Promise<void>;
  /** 表示しているフォルダのうち、中身が変わったものを読み直す */
  refresh: () => Promise<void>;
  closeFolder: () => void;
}

type Set = (f: (s: FolderState) => Partial<FolderState>) => void;

async function load(path: string, set: Set) {
  set((s) => ({ listings: { ...s.listings, [path]: { status: "loading" } } }));
  await reload(path, set);
}

/** 今の一覧を出したまま読み直す */
async function reload(path: string, set: Set) {
  let next: Listing;
  try {
    next = { status: "ready", ...(await listDir(path)) };
  } catch (e) {
    next = { status: "error", message: errorMessage(e) };
  }
  // 待つ間に別のフォルダを開いていたら、もう使わない
  set((s) => (s.listings[path] ? { listings: { ...s.listings, [path]: next } } : {}));
}

/** 画面に中身が出ているフォルダ。閉じたフォルダの中で開いているものは含まない */
function shownFolders({ root, listings, expanded }: FolderState): string[] {
  if (!root) return [];
  const inside = visibleRows(root, listings, expanded).filter(({ entry }) => entry.is_dir && expanded[entry.path]);
  return [root, ...inside.map(({ entry }) => entry.path)];
}

let refreshing = false;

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
    if (!open) return;
    if (get().listings[path]?.status === "ready") await reload(path, set);
    else await load(path, set);
  },

  refresh: async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const paths = shownFolders(get()).filter((p) => get().listings[p]?.status !== "loading");
      if (paths.length === 0) return;
      const times = await folderTimes(paths);
      const changed = paths.filter((path, i) => {
        const listing = get().listings[path];
        // 消えたフォルダは、上の階層を読み直すと一覧から外れる
        if (!listing || listing.status === "loading" || times[i] === null) return false;
        return listing.status === "error" || listing.modified !== times[i];
      });
      await Promise.all(changed.map((path) => reload(path, set)));
    } catch (e) {
      // 次の確認でまた試す
      console.warn("Failed to refresh folders:", e);
    } finally {
      refreshing = false;
    }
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
