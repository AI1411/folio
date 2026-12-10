import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TitleBar } from "../components/TitleBar";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    close: vi.fn(),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    onCloseRequested: vi.fn().mockResolvedValue(() => {}),
  }),
}));

describe("TitleBar", () => {
  it("子要素（タブバー）を描画する", () => {
    render(
      <TitleBar>
        <div>tabs</div>
      </TitleBar>
    );
    expect(screen.getByText("tabs")).toBeInTheDocument();
  });

  it("onRecentClick があると「最近」ボタンを表示する", () => {
    const onRecentClick = vi.fn();
    render(<TitleBar onRecentClick={onRecentClick} />);
    fireEvent.click(screen.getByTitle("最近開いたファイル"));
    expect(onRecentClick).toHaveBeenCalledOnce();
  });

  it("data-tauri-drag-region 属性を持つ", () => {
    const { container } = render(<TitleBar />);
    expect(
      container.querySelector("[data-tauri-drag-region]")
    ).toBeInTheDocument();
  });

  it("自作のウィンドウコントロールボタンを持たない（ネイティブの信号ボタンを使う）", () => {
    render(<TitleBar />);
    expect(screen.queryByTitle("閉じる")).not.toBeInTheDocument();
  });
});
