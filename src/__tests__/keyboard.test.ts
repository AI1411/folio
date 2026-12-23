import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useShortcuts } from "../hooks/useShortcuts";
import { hasCommandKey, isImeKey } from "../lib/keyboard";

const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent("keydown", init));

describe("hasCommandKey", () => {
  it("macOS では ⌘ だけを受け、Ctrl+F などの文字入力の操作を横取りしない", () => {
    expect(hasCommandKey({ metaKey: true, ctrlKey: false }, true)).toBe(true);
    expect(hasCommandKey({ metaKey: false, ctrlKey: true }, true)).toBe(false);
  });

  it("ほかの OS では Ctrl も受ける", () => {
    expect(hasCommandKey({ metaKey: false, ctrlKey: true }, false)).toBe(true);
  });
});

describe("isImeKey", () => {
  it("変換を確定する Enter (WebKit は isComposing=false、keyCode=229) を見分ける", () => {
    expect(isImeKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeKey({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});

describe("useShortcuts の記号と修飾キー", () => {
  it("「+」のキーを、Shift の有無を分けて受ける", () => {
    const plain = vi.fn();
    const shifted = vi.fn();
    renderHook(() => useShortcuts({ "cmd++": plain, "cmd+shift++": shifted }));
    press({ key: "+", metaKey: true });
    press({ key: "+", metaKey: true, shiftKey: true });
    expect(plain).toHaveBeenCalledTimes(1);
    expect(shifted).toHaveBeenCalledTimes(1);
  });

  it("ctrl の組み合わせは ⌘ では動かない", () => {
    const handler = vi.fn();
    renderHook(() => useShortcuts({ "ctrl+tab": handler }));
    press({ key: "Tab", metaKey: true });
    expect(handler).not.toHaveBeenCalled();
    press({ key: "Tab", ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
