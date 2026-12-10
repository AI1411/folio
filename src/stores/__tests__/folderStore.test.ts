import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../lib/dirCommands", () => ({ listDir: vi.fn() }));
import { listDir } from "../../lib/dirCommands";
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
    }));
    await useFolderStore.getState().openFolder("/r");
    let s = useFolderStore.getState();
    expect(visibleRows(s.root, s.listings, s.expanded).map((r) => r.entry.path)).toEqual(["/r/sub", "/r/a.csv"]);

    await s.toggle("/r/sub");
    s = useFolderStore.getState();
    const rows = visibleRows(s.root, s.listings, s.expanded);
    expect(rows.map((r) => [r.entry.path, r.depth])).toEqual([["/r/sub", 0], ["/r/sub/b.md", 1], ["/r/a.csv", 0]]);

    await s.toggle("/r/sub"); // 閉じる。再度開いても読み直さない
    await useFolderStore.getState().toggle("/r/sub");
    expect(vi.mocked(listDir)).toHaveBeenCalledTimes(2);
  });

  it("読み込みに失敗したらエラーを保持する", async () => {
    vi.mocked(listDir).mockImplementation(() => Promise.reject("denied"));
    await useFolderStore.getState().openFolder("/x");
    expect(useFolderStore.getState().listings["/x"]).toEqual({ status: "error", message: "denied" });
  });
});
