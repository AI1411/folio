import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  changedPlaces,
  hashUnit,
  markAt,
  markedPositions,
  markOfRow,
  positionsOfRows,
  type UnreadMarks,
} from "../lib/readMarks";
import { useReadMarksStore } from "../stores/readMarksStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore } from "../stores/tabStore";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const marks = (over: Partial<UnreadMarks> = {}): UnreadMarks => ({
  version: 1,
  total: 10,
  changed: [[1, 3], [6, 7]],
  removed: [4, 10],
  ...over,
});

describe("変化の印の位置", () => {
  it("行ごとの印を返す", () => {
    const kinds = Array.from({ length: 10 }, (_, i) => markOfRow(marks(), i));
    expect(kinds).toEqual([
      null, "changed", "changed", null, "removed", null, "changed", null, null, "removed-after",
    ]);
    expect(markAt(marks({ changed: [], removed: [] }), 0)).toBeNull();
  });

  it("続いた行を 1 か所と数える", () => {
    expect(changedPlaces(marks())).toEqual([1, 4, 6, 10]);
    expect(markedPositions(marks())).toEqual([1, 2, 6, 4, 10]);
  });

  it("最後の行を見たら、末尾で消えた行も読んだことになる", () => {
    expect(positionsOfRows(marks(), [0, 1, 4])).toEqual([1, 4]);
    expect(positionsOfRows(marks(), [9])).toEqual([10]);
  });

  it("ハッシュは記録に残るので、値を変えない", () => {
    expect(hashUnit("")).toBe(3338908027751811);
    expect(hashUnit("売上 1,284 万円")).toBe(hashUnit("売上 1,284 万円"));
    expect(hashUnit("a")).not.toBe(hashUnit("b"));
    expect(Number.isSafeInteger(hashUnit("売上"))).toBe(true);
  });
});

describe("readMarksStore", () => {
  const target = { path: "/a.log", part: "" };
  const store = () => useReadMarksStore.getState();
  const calls = (name: string) => invoke.mock.calls.filter(([command]) => command === name);

  beforeEach(() => {
    store().removeTab("t");
    useReadMarksStore.setState({ tabs: {} });
    useSettingsStore.setState({ markChanges: true });
    useTabStore.setState({ tabs: [], activeTabId: null });
    invoke.mockReset().mockResolvedValue(null);
  });

  it("比べた結果を持ち、見た位置を続きの範囲にまとめて既読にする", async () => {
    invoke.mockResolvedValueOnce(marks());
    await store().load("t", target, { units: [1, 2] });
    expect(store().tabs.t).toEqual(marks());
    invoke.mockResolvedValueOnce(marks({ version: 1, changed: [], removed: [] }));
    await store().read("t", [6, 1, 2]);
    expect(calls("mark_read")[0][1]).toEqual({ ...target, version: 1, ranges: [[1, 3], [6, 7]] });
    expect(store().tabs.t?.changed).toEqual([]);
  });

  it("古い版への既読は、画面の印を変えない", async () => {
    invoke.mockResolvedValueOnce(marks());
    await store().load("t", target, { units: [1] });
    await store().read("t", [1]);
    expect(store().tabs.t).toEqual(marks());
  });

  it("機能を切ると印と記録を消し、入れ直すと今の内容を比べ直す", async () => {
    invoke.mockResolvedValueOnce(marks());
    await store().load("t", target, { units: [1] });
    await store().setEnabled(false);
    expect(store().tabs).toEqual({});
    expect(calls("clear_read_marks")).toHaveLength(1);
    await store().load("t", target, { units: [2] });
    expect(calls("diff_since_read")).toHaveLength(1);
    await store().setEnabled(true);
    expect(calls("diff_since_read")[1][1]).toMatchObject({ units: [2] });
  });

  it("標準入力など、一時的なファイルは記録しない", async () => {
    const tab = { id: "t", title: "a", filePath: "/a.log", isDirty: false, reloadCount: 0, temporary: true };
    useTabStore.setState({ tabs: [tab] });
    await store().load("t", target, { units: [1] });
    expect(calls("diff_since_read")).toHaveLength(0);
  });

  it("失敗しても、次の比較はできる", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValueOnce("disk full");
    await store().load("t", target, { units: [1] });
    invoke.mockResolvedValueOnce(marks());
    await store().load("t", target, { units: [1] });
    expect(store().tabs.t).toEqual(marks());
    warn.mockRestore();
  });
});
