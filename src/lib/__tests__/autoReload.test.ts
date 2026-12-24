import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutoReload } from "../autoReload";

describe("createAutoReload", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("追記が続いても間隔を空けて読み直し続け、最後の変更も取りこぼさない", () => {
    const onReload = vi.fn();
    const auto = createAutoReload({ intervalOf: () => 1000, onReload });
    // 3 秒間、50 ミリ秒ごとに追記される
    for (let i = 0; i < 60; i++) {
      auto.notify("log");
      vi.advanceTimersByTime(50);
    }
    expect(onReload.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(onReload.mock.calls.length).toBeLessThanOrEqual(4);
    const before = onReload.mock.calls.length;
    auto.notify("log");
    vi.advanceTimersByTime(1000);
    expect(onReload).toHaveBeenCalledTimes(before + 1);
  });

  it("タブごとに分けて数え、破棄した後は読み直さない", () => {
    const onReload = vi.fn();
    const auto = createAutoReload({ intervalOf: () => 1000, onReload });
    auto.notify("a");
    auto.notify("b");
    vi.advanceTimersByTime(300);
    expect(onReload.mock.calls).toEqual([["a"], ["b"]]);
    auto.notify("a");
    auto.dispose();
    vi.advanceTimersByTime(5000);
    expect(onReload).toHaveBeenCalledTimes(2);
  });
});
