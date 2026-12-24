import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShortcuts } from "../hooks/useShortcuts";
import { dispatchMenuShortcut } from "../lib/menuShortcuts";

const sources = import.meta.glob(["/src-tauri/src/menu.rs", "/src/App.tsx", "/src/components/markdown/MarkdownViewer.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("メニューバーからのショートカット", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("メニューの項目は、どれも登録済みのショートカットを指している", () => {
    const { "/src-tauri/src/menu.rs": menu, ...others } = sources;
    const combos = [...menu.matchAll(/"((?:cmd|ctrl)\+[^"]+)"/g)].map((m) => m[1]);
    const handlers = Object.values(others).join("\n");
    expect(combos.length).toBeGreaterThan(10);
    expect(combos.filter((combo) => !handlers.includes(`"${combo}": `))).toEqual([]);
  });

  it("1 回のキー操作が keydown とメニューの両方で届いても、1 度だけ実行する", () => {
    const toggle = vi.fn();
    const zoom = vi.fn();
    renderHook(() => useShortcuts({ "cmd+b": toggle, "cmd++": zoom, "cmd+=": zoom }));
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    dispatchMenuShortcut("cmd+b");
    expect(toggle).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    dispatchMenuShortcut("cmd+b");
    dispatchMenuShortcut("cmd+b");
    expect(toggle).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(window, { key: "=", metaKey: true });
    dispatchMenuShortcut("cmd++");
    fireEvent.keyDown(window, { key: "=", metaKey: true });
    expect(zoom).toHaveBeenCalledTimes(2);
  });
});
