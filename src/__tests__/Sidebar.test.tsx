import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const copyText = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../lib/clipboard", () => ({ copyText }));
import { Sidebar } from "../components/Sidebar";
import { useSettingsStore } from "../stores/settingsStore";
import { useFolderStore } from "../stores/folderStore";

const noop = () => {};

describe("Sidebar", () => {
  beforeEach(() => {
    act(() => useFolderStore.getState().closeFolder());
  });

  it("isOpen が true のとき表示される", () => {
    render(<Sidebar isOpen={true} onOpenFile={noop} onPickFolder={noop} />);
    expect(screen.getByRole("complementary")).toBeInTheDocument();
  });

  it("isOpen が false のとき表示されない", () => {
    const { container } = render(<Sidebar isOpen={false} onOpenFile={noop} onPickFolder={noop} />);
    expect(container.firstChild).toBeNull();
  });

  it("フォルダ未選択のときは案内と、フォルダを開くボタンを表示する", () => {
    const onPick = vi.fn();
    render(<Sidebar isOpen={true} onOpenFile={noop} onPickFolder={onPick} />);
    expect(screen.getByText("ファイル")).toBeInTheDocument();
    fireEvent.click(screen.getByText("フォルダ…"));
    expect(onPick).toHaveBeenCalled();
  });

  it("境目のドラッグで幅を変えて覚え、ダブルクリックで元に戻す", () => {
    render(<Sidebar isOpen={true} onOpenFile={noop} onPickFolder={noop} />);
    const aside = screen.getByRole("complementary");
    aside.getBoundingClientRect = () => ({ width: 240 }) as DOMRect;
    const handle = screen.getByRole("separator");
    fireEvent.pointerDown(handle, { button: 0, clientX: 240 });
    fireEvent.pointerMove(window, { clientX: 300 });
    expect(aside.style.width).toBe("300px");
    fireEvent.pointerUp(window, { clientX: 2000 });
    expect(useSettingsStore.getState().sidebarWidth).toBe(600);
    fireEvent.doubleClick(handle);
    expect(useSettingsStore.getState().sidebarWidth).toBeNull();
    expect(aside.style.width).toBe("15rem");
  });

  describe("フォルダを開いているとき", () => {
    beforeEach(() => {
      useFolderStore.setState({
        root: "/r/proj",
        expanded: { "/r/proj": true },
        listings: {
          "/r/proj": {
            status: "ready",
            truncated: false,
            entries: [
              { name: "a.csv", path: "/r/proj/a.csv", is_dir: false, supported: true },
              { name: "b.csv", path: "/r/proj/b.csv", is_dir: false, supported: true },
              { name: "app.exe", path: "/r/proj/app.exe", is_dir: false, supported: false },
            ],
          },
        },
      });
    });

    it("右クリックから、パスと相対パスをコピーする", async () => {
      render(<Sidebar isOpen={true} onOpenFile={noop} onPickFolder={noop} />);
      for (const [label, copied] of [["パスをコピー", "/r/proj/b.csv"], ["相対パスをコピー", "b.csv"]]) {
        fireEvent.contextMenu(screen.getByText("b.csv"));
        await act(async () => {
          fireEvent.click(screen.getByRole("menuitem", { name: label }));
        });
        expect(copyText).toHaveBeenLastCalledWith(copied);
      }
      fireEvent.contextMenu(screen.getByText("b.csv"));
      expect(screen.getByRole("menuitem", { name: "Finder で表示" })).toBeInTheDocument();
    });

    it("フォルダ名とファイルを並べ、クリックで開く", () => {
      const onOpen = vi.fn();
      render(<Sidebar isOpen={true} onOpenFile={onOpen} onPickFolder={noop} />);
      expect(screen.getByText("proj")).toBeInTheDocument();
      fireEvent.click(screen.getByText("b.csv"));
      expect(onOpen).toHaveBeenCalledWith("/r/proj/b.csv");
    });

    it("開けない形式をクリックしても開かない", () => {
      const onOpen = vi.fn();
      render(<Sidebar isOpen={true} onOpenFile={onOpen} onPickFolder={noop} />);
      fireEvent.click(screen.getByText("app.exe"));
      expect(onOpen).not.toHaveBeenCalled();
    });

    it("↓ で選択を動かし、Enter で開く", () => {
      const onOpen = vi.fn();
      render(<Sidebar isOpen={true} onOpenFile={onOpen} onPickFolder={noop} />);
      const tree = screen.getByRole("tree");
      fireEvent.keyDown(tree, { key: "ArrowDown" });
      fireEvent.keyDown(tree, { key: "ArrowDown" });
      fireEvent.keyDown(tree, { key: "Enter" });
      expect(onOpen).toHaveBeenCalledWith("/r/proj/b.csv");
      fireEvent.keyDown(tree, { key: "ArrowUp" });
      fireEvent.keyDown(tree, { key: "Enter" });
      expect(onOpen).toHaveBeenLastCalledWith("/r/proj/a.csv");
    });
  });
});
