import { beforeEach, describe, expect, it, vi } from "vitest";
import { keptScroll } from "../lib/scrollMemory";
import type { Session } from "../lib/session";
import { useCsvStore } from "../stores/csvStore";
import { useFolderStore } from "../stores/folderStore";
import { usePdfStore } from "../stores/pdfStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useSidebarStore } from "../stores/sidebarStore";
import { useMarkdownStore } from "../stores/markdownStore";
import { useSqlStore } from "../stores/sqlStore";
import { useTabStore } from "../stores/tabStore";
import { useToastStore } from "../stores/toastStore";
import { useXlsxStore } from "../stores/xlsxStore";

const disk = vi.hoisted(() => ({ session: null as string | null }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { path: string; key: string; value: string }) => {
    if (command === "load_app_data") return args.key === "session" ? disk.session : null;
    if (command === "save_app_data" && args.key === "session") disk.session = args.value;
    if (command === "is_directory") return true;
    if (command === "list_dir") return { entries: [], truncated: false };
    if (command !== "open_file") return null;
    if (args.path.includes("missing")) throw "見つかりません";
    const name = args.path.split("/").pop()!;
    const ext = name.split(".").pop()!;
    return { path: args.path, name, format: ext === "log" ? "text" : ext, size: 1 };
  },
}));

const saved: Session = {
  folder: "/data",
  expanded: ["/data/sub/deep", "/data", "/data/sub"],
  sidebarOpen: true,
  tabs: [
    { path: "/data/a.csv", scroll: { top: 2800, left: 10 }, table: {
      sort: { columnIndex: 1, direction: "desc" },
      filters: [{ column: "city", column_index: 0, filter_type: "not_equal", value: "東京" }],
      widths: { 1: 240 },
      pinned: 1,
    } },
    { path: "/data/missing.csv" },
    { path: "/data/b.xlsx", sheet: "4月", scroll: { top: 56, left: 0 } },
    { path: "/data/c.pdf", page: 12, pdf: { zoom: 1.5, rotation: 90, displayMode: "single", sidebar: false } },
    { path: "/data/d.log", scroll: { top: 900, left: 0 }, text: { wrap: true, pretty: false, minLevel: "warn" } },
    { path: "/data/e.markdown", markdown: "split" },
  ],
  activePath: "/data/c.pdf",
  sql: "SELECT 1",
};

/** モジュールの状態 (保存を始めたか、最後に保存した内容) を毎回まっさらにする */
async function fresh() {
  vi.resetModules();
  return import("../lib/session");
}

describe("前回開いていたファイルの復元", () => {
  beforeEach(() => {
    disk.session = JSON.stringify(saved);
    for (const store of [useTabStore, useFolderStore, useSidebarStore, useCsvStore, useXlsxStore, usePdfStore, useMarkdownStore, useSqlStore, useToastStore, useSettingsStore]) {
      (store.setState as (s: unknown) => void)(store.getInitialState());
    }
  });

  it("開いていたフォルダとタブを、読んでいた位置とともに戻す", async () => {
    const { restoreSession, currentSession } = await import("../lib/session");
    await restoreSession();
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs.map((t) => t.filePath)).toEqual(["/data/a.csv", "/data/b.xlsx", "/data/c.pdf", "/data/d.log", "/data/e.markdown"]);
    expect(activeTabId).toBe(tabs[2].id);
    expect(useSidebarStore.getState().isOpen).toBe(true);
    expect(useFolderStore.getState().expanded).toEqual({ "/data": true, "/data/sub": true, "/data/sub/deep": true });
    expect(keptScroll(tabs[3].id)).toEqual({ top: 900, left: 0 });
    expect(useCsvStore.getState().tabs[tabs[0].id]).toMatchObject({ pinnedCount: 1, columnWidths: { 1: 240 } });
    expect(useSqlStore.getState().query).toBe("SELECT 1");
    expect(currentSession().sql).toBe("SELECT 1");
    // 見つからなかった 1 件のほかは、そのまま保存し直せる
    expect(currentSession().tabs).toEqual(saved.tabs.filter((t) => !t.path.includes("missing")));
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([expect.stringContaining("1 件")]);
  });

  it("標準入力のタブは保存せず、設定を切ると記録を消す", async () => {
    const session = await import("../lib/session");
    const tab = { title: "x", format: "text" as const, isDirty: false, reloadCount: 0 };
    useTabStore.getState().addTab({ ...tab, id: "1", filePath: "/x.log" });
    useTabStore.getState().addTab({ ...tab, id: "2", filePath: "/stdin.log", temporary: true });
    const stop = session.startSavingSession();
    await session.flushSession();
    expect(JSON.parse(disk.session!).tabs.map((t: { path: string }) => t.path)).toEqual(["/x.log"]);
    useSettingsStore.setState({ restoreSession: false });
    await session.flushSession();
    expect(disk.session).toBe("null");
    stop();
  });

  it("壊れた保存内容は、読めるところだけを使う", async () => {
    const { parseSession } = await import("../lib/session");
    expect(parseSession("x")).toBeNull();
    expect(parseSession({ tabs: [1, { path: 2 }, { path: "/a.csv", scroll: { top: -1, left: 0 }, page: "3", pdf: { zoom: "x" }, markdown: "x", table: { sort: { columnIndex: 0 }, filters: [{ column: "a" }, null], widths: { a: 3 } } }], expanded: 5 })).toEqual({
      folder: null,
      expanded: [],
      sidebarOpen: false,
      tabs: [{ path: "/a.csv" }],
      activePath: null,
      restoring: false,
    });
  });

  it("復元の途中で終了していたら、次の起動では開かない", async () => {
    const first = await fresh();
    await first.restoreSession();
    // 保存を始める前に落ちた
    await first.flushSession();
    expect(JSON.parse(disk.session!).restoring).toBe(true);
    const { useTabStore: tabs } = await import("../stores/tabStore");
    const second = await fresh();
    await second.restoreSession();
    const { useTabStore: tabsAfter } = await import("../stores/tabStore");
    expect(tabs.getState().tabs).toHaveLength(5);
    expect(tabsAfter.getState().tabs).toHaveLength(0);
  });
});
