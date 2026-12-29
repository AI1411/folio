import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../lib/dirCommands", () => ({ listDir: vi.fn(), folderTimes: vi.fn() }));
import { folderTimes, listDir } from "../../lib/dirCommands";
import { useFolderStore, visibleRows } from "../folderStore";

const e = (path: string, is_dir = false) => ({ name: path.split("/").pop()!, path, is_dir, supported: !is_dir });

describe("folderStore", () => {
  beforeEach(() => {
    useFolderStore.getState().closeFolder();
    vi.mocked(listDir).mockReset();
  });

  it("フォルダを開くと直下を読み込み、展開したフォルダの中身も順に並ぶ", async () => {
    vi.mocked(listDir).mockImplementation(async (p: string) => ({
      entries: p === "/r" ? [e("/r/sub", true), e("/r/a.csv")] : [e("/r/sub/b.md")],
      truncated: false,
      modified: 1,
    }));
    await useFolderStore.getState().openFolder("/r");
    let s = useFolderStore.getState();
    expect(visibleRows(s.root, s.listings, s.expanded).map((r) => r.entry.path)).toEqual(["/r/sub", "/r/a.csv"]);

    await s.toggle("/r/sub");
    s = useFolderStore.getState();
    const rows = visibleRows(s.root, s.listings, s.expanded);
    expect(rows.map((r) => [r.entry.path, r.depth])).toEqual([["/r/sub", 0], ["/r/sub/b.md", 1], ["/r/a.csv", 0]]);

    await s.toggle("/r/sub"); // 閉じる。再度開くと、閉じていた間の変化も出るよう読み直す
    await useFolderStore.getState().toggle("/r/sub");
    expect(vi.mocked(listDir)).toHaveBeenCalledTimes(3);
  });

  it("更新時刻が変わったフォルダだけを読み直し、消えたフォルダはそのままにする", async () => {
    const files: Record<string, string[]> = { "/r": ["/r/sub", "/r/gone"], "/r/sub": ["/r/sub/b.md"], "/r/gone": [] };
    vi.mocked(listDir).mockImplementation(async (p: string) => ({
      entries: files[p].map((path) => e(path, !path.includes("."))),
      truncated: false,
      modified: 1,
    }));
    await useFolderStore.getState().openFolder("/r");
    await useFolderStore.getState().toggle("/r/sub");
    await useFolderStore.getState().toggle("/r/gone");
    vi.mocked(listDir).mockClear();

    files["/r/sub"].push("/r/sub/new.csv");
    vi.mocked(folderTimes).mockImplementation(async (paths) =>
      paths.map((p) => ({ "/r": 1, "/r/sub": 2 })[p] ?? null)
    );
    await useFolderStore.getState().refresh();
    expect(vi.mocked(folderTimes)).toHaveBeenCalledWith(["/r", "/r/sub", "/r/gone"]);
    expect(vi.mocked(listDir).mock.calls).toEqual([["/r/sub"]]);
    const { root, listings, expanded } = useFolderStore.getState();
    expect(visibleRows(root, listings, expanded).map((r) => r.entry.name)).toContain("new.csv");
  });

  it("読み込みに失敗したらエラーを保持する", async () => {
    vi.mocked(listDir).mockImplementation(() => Promise.reject("denied"));
    await useFolderStore.getState().openFolder("/x");
    expect(useFolderStore.getState().listings["/x"]).toEqual({ status: "error", message: "denied" });
  });
});
