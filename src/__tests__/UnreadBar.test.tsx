import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readingTime, UnreadBar } from "../components/UnreadBar";
import { registerViewport } from "../lib/readMarks";
import { useReadMarksStore } from "../stores/readMarksStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

describe("UnreadBar", () => {
  const read = vi.fn<(tabId: string, positions: number[]) => Promise<void>>(() => Promise.resolve());
  const reveal = vi.fn();
  let visible: number[];
  let ids: Record<number, string>;
  let unregister: () => void;
  const readPositions = () => read.mock.calls.flatMap(([, positions]) => positions);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    read.mockClear();
    reveal.mockClear();
    visible = [1];
    ids = {};
    unregister = registerViewport("t", { visible: () => visible, idOf: (p) => ids[p], reveal });
    useReadMarksStore.setState({
      read,
      tabs: { t: { version: 1, total: 9, changed: [[1, 2], [5, 6]], removed: [8] } },
    });
    fireEvent.pointerDown(window);
  });
  afterEach(() => {
    unregister();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("画面に出して読む時間がたった所だけを既読にする", () => {
    render(<UnreadBar tabId="t" isActive />);
    act(() => void vi.advanceTimersByTime(readingTime(1) - 500));
    expect(readPositions()).toEqual([]);
    act(() => void vi.advanceTimersByTime(500));
    expect(readPositions()).toEqual([1]);
  });

  it("途中で画面から外れたり、内容が変わったりしたら数え直す", () => {
    render(<UnreadBar tabId="t" isActive />);
    act(() => void vi.advanceTimersByTime(2500));
    visible = [];
    act(() => void vi.advanceTimersByTime(500));
    visible = [1];
    act(() => void vi.advanceTimersByTime(2500));
    ids[1] = "別の内容";
    act(() => void vi.advanceTimersByTime(2500));
    expect(readPositions()).toEqual([]);
  });

  it("裏のタブ、ほかのアプリの操作中、席を外している間は既読にしない", () => {
    const { rerender } = render(<UnreadBar tabId="t" isActive={false} />);
    act(() => void vi.advanceTimersByTime(10_000));
    rerender(<UnreadBar tabId="t" isActive />);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => void vi.advanceTimersByTime(10_000));
    vi.mocked(document.hasFocus).mockReturnValue(true);
    visible = [];
    act(() => void vi.advanceTimersByTime(40_000));
    visible = [1];
    act(() => void vi.advanceTimersByTime(10_000));
    expect(readPositions()).toEqual([]);
    fireEvent.pointerMove(window);
    act(() => void vi.advanceTimersByTime(3000));
    expect(readPositions()).toEqual([1]);
  });

  it("矢印で順に移動し、端まで来たら反対側へ戻る", () => {
    render(<UnreadBar tabId="t" isActive />);
    expect(screen.getByRole("status").textContent).toContain("3 か所変更");
    const next = screen.getByLabelText("次の変更へ");
    [1, 2, 3, 4].forEach(() => fireEvent.click(next));
    fireEvent.click(screen.getByLabelText("前の変更へ"));
    expect(reveal.mock.calls.map(([p]) => p)).toEqual([1, 5, 8, 1, 8]);
  });

  it("変化が無ければ何も出さない", () => {
    useReadMarksStore.setState({ tabs: { t: { version: 1, total: 9, changed: [], removed: [] } } });
    render(<UnreadBar tabId="t" isActive />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
