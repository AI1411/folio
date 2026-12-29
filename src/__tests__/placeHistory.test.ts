import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { path: string }) =>
    command === "open_file" ? { path: args.path, name: args.path, format: "text", size: 1 } : null,
}));
import { goBack, goForward, rememberPlace, startPlaceHistory } from "../lib/placeHistory";
import { useSearchStore } from "../stores/searchStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import { useToastStore } from "../stores/toastStore";

const tab = (id: string): Tab => ({ id, title: id, filePath: `/${id}`, format: "text", isDirty: false, reloadCount: 0 });
const scroller = (id: string) => document.querySelector<HTMLElement>(`[data-tab-view="${id}"] [data-place-scroll]`)!;
const here = () => {
  const id = useTabStore.getState().activeTabId!;
  return [id, scroller(id)?.scrollTop];
};
/** 続けての移動を 1 つに数える時間より、間を空ける */
const later = () => vi.setSystemTime(Date.now() + 1000);
const go = async (move: () => Promise<void>) => {
  const moved = move();
  await vi.advanceTimersByTimeAsync(400);
  await moved;
  later();
};

describe("前後の場所への移動", () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    useToastStore.setState({ toasts: [] });
    useTabStore.setState({ tabs: [tab("a"), tab("b")], activeTabId: "a" });
    document.body.innerHTML = ["a", "b"]
      .map((id) => `<div data-tab-view="${id}"><div data-place-scroll></div></div>`)
      .join("");
    stop = startPlaceHistory();
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("タブの移動と、ファイルの中での移動を順に戻り、また進む", async () => {
    scroller("a").scrollTop = 100;
    useTabStore.getState().setActiveTab("b");
    later();
    scroller("b").scrollTop = 40;
    rememberPlace();
    scroller("b").scrollTop = 900;
    later();

    await go(goBack);
    expect(here()).toEqual(["b", 40]);
    await go(goBack);
    expect(here()).toEqual(["a", 100]);
    await go(goBack);
    expect(useToastStore.getState().toasts.slice(-1)[0]?.message).toBe("これより前の場所はありません");
    await go(goForward);
    await go(goForward);
    expect(here()).toEqual(["b", 900]);
  });

  it("ファイルを開いて行へ移るまでを 1 回に数え、戻った後に別へ移ると進む先は消える", async () => {
    useTabStore.getState().setActiveTab("b");
    useSearchStore.getState().goToLine("/b", 10);
    later();
    await go(goBack);
    expect(here()[0]).toBe("a");

    scroller("a").scrollTop = 50;
    rememberPlace();
    scroller("a").scrollTop = 500;
    later();
    await go(goForward);
    expect(here()).toEqual(["a", 500]);
  });

  it("閉じたファイルは開き直す", async () => {
    useTabStore.getState().setActiveTab("b");
    later();
    useTabStore.getState().removeTab("a");
    await go(goBack);
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs.find((t) => t.id === activeTabId)?.filePath).toBe("/a");
  });
});
