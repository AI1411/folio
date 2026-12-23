import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { SearchBar } from "../components/SearchBar";
import { useSearchStore } from "../stores/searchStore";

describe("SearchBar", () => {
  beforeEach(() => {
    useSearchStore.setState(useSearchStore.getInitialState());
    render(<SearchBar />);
    act(() => useSearchStore.getState().focusSearch());
    act(() => useSearchStore.getState().setMatchCount(3));
  });
  const input = () => screen.getByPlaceholderText<HTMLInputElement>("検索...");

  it("変換を確定する Enter では、次の一致へ進まない", () => {
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
    expect(useSearchStore.getState().currentMatchIndex).toBe(0);
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 13 });
    expect(useSearchStore.getState().currentMatchIndex).toBe(1);
  });

  it("開いているときの ⌘F は、閉じずに検索欄へ移る", () => {
    input().blur();
    act(() => useSearchStore.getState().focusSearch());
    expect(input()).toHaveFocus();
  });
});
