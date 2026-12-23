import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFolderStore } from "../stores/folderStore";
import { EmptyState } from "../components/EmptyState";

describe("EmptyState", () => {
  afterEach(() => act(() => useFolderStore.getState().closeFolder()));

  it("フォルダを開くボタンを出し、開いた後は一覧から選ぶ案内に変える", () => {
    const onOpenFolder = vi.fn();
    render(<EmptyState onOpenFolder={onOpenFolder} />);
    fireEvent.click(screen.getByText("フォルダを開く"));
    expect(onOpenFolder).toHaveBeenCalledOnce();
    act(() => useFolderStore.setState({ root: "/data" }));
    expect(screen.getByText("左の一覧からファイルを選んでください")).toBeInTheDocument();
    expect(screen.getByText("⇧⌘F")).toBeInTheDocument();
  });

  it("ファイルを開く案内を表示する", () => {
    render(<EmptyState />);
    expect(
      screen.getByText(/ファイルを開いてください/)
    ).toBeInTheDocument();
  });

  it("キーボードショートカットを表示する", () => {
    render(<EmptyState />);
    expect(screen.getByText(/⌘O/)).toBeInTheDocument();
  });

  it("ドラッグアンドドロップの案内を表示する", () => {
    render(<EmptyState />);
    expect(screen.getByText(/ドラッグ&ドロップ/)).toBeInTheDocument();
  });
});
