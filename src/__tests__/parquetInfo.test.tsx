import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ParquetInfoDialog } from "../components/csv/ParquetInfoDialog";
import { isCsvTab } from "../lib/cellPassage";
import { isParquetPath } from "../lib/fileCommands";
import type { Tab } from "../stores/tabStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(invoke).mockReset();
});

const column = { name: "user.id", type: "INT64", nullable: false, compression: "ZSTD", compressed: 1536, uncompressed: 20 * 1024 * 1024 };

describe("Parquet の情報", () => {
  it("列の型、圧縮方式、大きさ、行数を出し、Esc で閉じる", async () => {
    vi.mocked(invoke).mockResolvedValue({
      rows: 12345,
      row_groups: 2,
      created_by: "parquet-cpp-arrow",
      columns: [column, { ...column, name: "memo", nullable: true, compression: "UNCOMPRESSED" }],
    });
    const onClose = vi.fn();
    render(<ParquetInfoDialog path="/a.parquet" onClose={onClose} />);
    const [first, second] = (await screen.findAllByRole("row")).slice(1);
    expect([...first.children].map((c) => c.textContent)).toEqual(["user.id", "INT64", "なし", "ZSTD", "1.5 KB", "20 MB"]);
    expect([...second.children].map((c) => c.textContent).slice(2, 4)).toEqual(["あり得る", "なし"]);
    expect(screen.getByText(/12,345 行、2 列、行グループ 2 個/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("parquet_info", { path: "/a.parquet" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("読めないときは理由を出す", async () => {
    vi.mocked(invoke).mockRejectedValue("暗号化されています");
    render(<ParquetInfoDialog path="/a.parquet" onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe("暗号化されています");
  });

  it("CSV と同じ表として扱う", () => {
    expect(isParquetPath("/a/b.PARQUET")).toBe(true);
    expect(isParquetPath("/a/b.parquet.csv")).toBe(false);
    expect(isCsvTab({ format: "parquet" } as Tab)).toBe(true);
  });
});
