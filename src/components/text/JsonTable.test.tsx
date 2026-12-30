import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const calls: string[] = [];
let table: () => Promise<unknown>;
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn(async (cmd: string) => {
    calls.push(cmd);
    if (cmd === "read_text") return { text: '{"id":1}\n{\n', encoding: "UTF-8", truncated: false, size: 1 };
    if (cmd === "read_csv") return table();
    return null;
  }),
}));

import { useSearchStore } from "../../stores/searchStore";
import { isTableTab } from "../../stores/sqlStore";
import type { Tab } from "../../stores/tabStore";
import { useTreeStore } from "../../stores/treeStore";
import { TextViewer } from "./TextViewer";

const headers = ["id", "user.name"];
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  calls.length = 0;
  useTreeStore.setState({ tabs: {} });
  table = async () => ({
    headers,
    rows: [["12345678901234567890", "佐藤"]],
    meta: { total_rows: 1, columns: 2, encoding: "UTF-8", delimiter: ",", headers, note: "JSON として読めない行を 1 行除いています" },
  });
});

it("JSON Lines をテキストと表で切り替え、除いた行を知らせる", async () => {
  render(<TextViewer tabId="t" filePath="/a.jsonl" />);
  fireEvent.click(await screen.findByRole("button", { name: "表" }));
  expect(await screen.findByText("JSON として読めない行を 1 行除いています")).toBeInTheDocument();
  expect(screen.getByText("2 列")).toBeInTheDocument();
  expect(screen.queryByText(/区切り/)).toBeNull();
  // 変化の印は、元のテキストの行に付いているものを残す
  expect(calls.filter((c) => c === "read_csv")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "表" }));
  expect(await screen.findByTestId("text-viewer-body")).toBeInTheDocument();
});

it("表にできなければ、理由を出してテキストに戻れる", async () => {
  table = () => Promise.reject("表にできるのは、オブジェクトの配列だけです");
  render(<TextViewer tabId="t" filePath="/a.json" />);
  fireEvent.click(await screen.findByRole("button", { name: "表" }));
  expect(await screen.findByText("表にできるのは、オブジェクトの配列だけです")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "表" })).toBeInTheDocument();
});

it("行を指して移ってきたら、テキストに戻す", async () => {
  render(<TextViewer tabId="t" filePath="/a.jsonl" />);
  fireEvent.click(await screen.findByRole("button", { name: "表" }));
  await screen.findByText("2 列");
  act(() => useSearchStore.getState().goToLine("/a.jsonl", 0));
  await waitFor(() => expect(screen.getByTestId("text-viewer-body")).toBeInTheDocument());
});

it("JSON のタブは SQL の対象にし、YAML は表を出さない", async () => {
  const tab = (filePath: string) => ({ id: "t", title: "", filePath, format: "text" }) as Tab;
  expect(["/a.json", "/a.NDJSON", "/a.yaml", "/a.log"].map((p) => isTableTab(tab(p)))).toEqual([true, true, false, false]);
  render(<TextViewer tabId="t" filePath="/a.yaml" />);
  await screen.findByRole("button", { name: "ツリー" });
  expect(screen.queryByRole("button", { name: "表" })).toBeNull();
});
