import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TextViewer } from "./TextViewer";

// vi.fn() が返した拒否済み Promise を未処理の拒否として報告してしまうため、素の関数で差し替える
let readImpl: (path: string) => Promise<unknown> = () => Promise.resolve(null);
vi.mock("../../lib/textCommands", () => ({ readText: (path: string) => readImpl(path) }));
vi.mock("../../lib/highlighter", () => ({
  getHighlighter: () => Promise.reject(new Error("no highlighter in test")),
}));


const result = (text: string, truncated = false) => ({ text, encoding: "UTF-8", truncated, size: text.length });

describe("TextViewer", () => {
  beforeEach(() => {
    readImpl = () => Promise.resolve(null);
  });

  it("本文と行数を表示する", async () => {
    readImpl = () => Promise.resolve(result("a\nb\nc"));
    render(<TextViewer filePath="/tmp/x.log" />);
    expect(await screen.findByText(/3 行/)).toBeTruthy();
    expect(screen.getByTestId("text-viewer-body").textContent).toContain("b");
  });

  it("JSON は整形ボタンで切り替えられる", async () => {
    readImpl = () => Promise.resolve(result('{"a":1}'));
    render(<TextViewer filePath="/tmp/x.json" />);
    fireEvent.click(await screen.findByText("JSON を整形"));
    await waitFor(() => expect(screen.getByTestId("text-viewer-body").textContent).toContain('  "a": 1'));
  });

  it("JSON 以外には整形ボタンを出さない", async () => {
    readImpl = () => Promise.resolve(result('{"a":1}'));
    render(<TextViewer filePath="/tmp/x.txt" />);
    await screen.findByText(/1 行/);
    expect(screen.queryByText("JSON を整形")).toBeNull();
  });

  it("切り詰めた場合は注意書きを出す", async () => {
    readImpl = () => Promise.resolve(result("x", true));
    render(<TextViewer filePath="/tmp/big.log" />);
    expect(await screen.findByText(/先頭 5 MB/)).toBeTruthy();
  });

  it("読み込み失敗はエラーを表示する", async () => {
    readImpl = () => Promise.reject("バイナリファイルのためテキストとして開けません");
    render(<TextViewer filePath="/tmp/bin.log" />);
    expect((await screen.findByRole("alert")).textContent).toContain("バイナリ");
  });
});
