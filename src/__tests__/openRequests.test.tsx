import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { useRecentFilesStore, useSearchStore, useTabStore } from "../stores";
import type { OpenRequest } from "../types";

type Listener = (event: { payload: OpenRequest[] }) => void;
const bridge = vi.hoisted(() => ({ listeners: {} as Record<string, unknown> }));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, listener: unknown) => {
    bridge.listeners[name] = listener;
    return Promise.resolve(() => {});
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { path: string }) => {
    if (command === "is_directory") return false;
    if (command !== "open_file") return null;
    // 先に指定したものほど遅く開いても、順番が変わらないことを確かめる
    if (args.path.includes("slow")) await new Promise((r) => setTimeout(r, 20));
    if (args.path.includes("missing")) throw "見つかりません";
    const name = args.path.split("/").pop()!;
    return { path: args.path, name, format: { csv: "csv", pdf: "pdf" }[name.split(".").pop()!] ?? "text", size: 1 };
  },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: () => Promise.resolve(() => {}) }),
}));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("../hooks/useFileWatcher", () => ({ useFileWatcher: () => {} }));
vi.mock("../components/ViewerArea", () => ({ ViewerArea: () => null }));
vi.mock("../components/TitleBar", () => ({ TitleBar: () => null }));

const request = (path: string, line: number | null = null, temporary = false) => ({ path, line, temporary });

async function send(...payload: OpenRequest[]) {
  render(<App />);
  await vi.waitFor(() => expect(bridge.listeners["open-paths"]).toBeDefined());
  await act(async () => {
    (bridge.listeners["open-paths"] as Listener)({ payload });
    await new Promise((r) => setTimeout(r, 60));
  });
}

describe("folio コマンドや Finder から開く", () => {
  beforeEach(() => {
    bridge.listeners = {};
    useTabStore.setState(useTabStore.getInitialState());
    useSearchStore.setState(useSearchStore.getInitialState());
    useRecentFilesStore.setState(useRecentFilesStore.getInitialState());
  });

  it("指定した順にタブを並べ、最後のファイルの行へ移動する", async () => {
    await send(request("/slow.csv"), request("/app.log", 120));
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs.map((t) => t.filePath)).toEqual(["/slow.csv", "/app.log"]);
    expect(activeTabId).toBe(tabs[1].id);
    expect(useSearchStore.getState().jump).toEqual({ filePath: "/app.log", place: { kind: "line", line: 119 } });
    expect(useSearchStore.getState().isOpen).toBe(false);
  });

  it("行を指定できない形式と、開けなかったファイルでは移動しない", async () => {
    await send(request("/a.pdf", 5), request("/missing.log", 5));
    expect(useTabStore.getState().tabs).toHaveLength(1);
    expect(useSearchStore.getState().jump).toBeNull();
  });

  it("標準入力を保存したファイルは「最近のファイル」に残さない", async () => {
    await send(request("/a.log"), request("/stdin-1.json", null, true));
    expect(useTabStore.getState().tabs).toHaveLength(2);
    expect(useRecentFilesStore.getState().recentFiles.map((f) => f.path)).toEqual(["/a.log"]);
  });
});
