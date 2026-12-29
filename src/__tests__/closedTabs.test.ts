import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { path: string }) => {
    if (command !== "open_file") return null;
    if (args.path.includes("gone")) throw "見つかりません";
    return { path: args.path, name: args.path.slice(1), format: args.path.endsWith(".csv") ? "csv" : "text", size: 1 };
  },
}));
import { reopenClosedTab } from "../lib/closedTabs";
import { takeClosed } from "../lib/closedTabStack";
import { useCsvStore } from "../stores/csvStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import { useToastStore } from "../stores/toastStore";

const tab = (id: string, more: Partial<Tab> = {}): Tab => ({
  id, title: id, filePath: `/${id}`, format: id.endsWith(".csv") ? "csv" : "text", isDirty: false, reloadCount: 0, ...more,
});
const names = () => useTabStore.getState().tabs.map((t) => t.filePath);

describe("閉じたタブを開き直す", () => {
  beforeEach(() => {
    takeClosed(() => true); // 控えを空にする
    useToastStore.setState({ toasts: [] });
    useTabStore.setState({ tabs: [tab("a"), tab("b.csv"), tab("c"), tab("d")], activeTabId: "a" });
    useCsvStore.setState({ tabs: {} });
  });

  it("元の位置に、読んでいた場所と並べ替えを付けて戻す", async () => {
    useCsvStore.getState().initTab("b.csv");
    useCsvStore.setState((s) => ({
      tabs: { "b.csv": { ...s.tabs["b.csv"], scroll: { top: 560, left: 0 }, sort: { columnIndex: 2, direction: "desc" } } },
    }));
    useTabStore.getState().removeTab("b.csv");
    await reopenClosedTab();
    expect(names()).toEqual(["/a", "/b.csv", "/c", "/d"]);
    const id = useTabStore.getState().activeTabId!;
    expect(useTabStore.getState().tabs[1].id).toBe(id);
    expect(useCsvStore.getState().tabs[id]).toMatchObject({
      scroll: { top: 560, left: 0 },
      sort: { columnIndex: 2, direction: "desc" },
    });
  });

  it("まとめて閉じたタブも、1 つずつ元の並びに戻る", async () => {
    useTabStore.getState().closeOtherTabs("c");
    for (let i = 0; i < 3; i++) await reopenClosedTab();
    expect(names()).toEqual(["/a", "/b.csv", "/c", "/d"]);
    await reopenClosedTab();
    expect(useToastStore.getState().toasts.slice(-1)[0]?.message).toBe("開き直せるタブはありません");
  });

  it("標準入力のタブと、もう開いているファイルは飛ばす", async () => {
    useTabStore.setState({ tabs: [tab("a"), tab("b.csv"), tab("in", { temporary: true })], activeTabId: "a" });
    useTabStore.getState().removeTab("a");
    useTabStore.getState().removeTab("b.csv");
    useTabStore.getState().removeTab("in");
    useTabStore.getState().addTab(tab("b2", { filePath: "/b.csv" }));
    await reopenClosedTab();
    expect(names()).toEqual(["/a", "/b.csv"]);
  });

  it("消えたファイルは、開けなかったことを知らせる", async () => {
    useTabStore.getState().addTab(tab("gone"));
    useTabStore.getState().removeTab("gone");
    await reopenClosedTab();
    expect(useToastStore.getState().toasts.slice(-1)[0]?.message).toContain("見つかりません");
  });
});
