import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const files: Record<string, string> = {};
const copied: string[] = [];
let emit: (payload: unknown) => void = () => {};
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async (t: string) => { copied.push(t); }) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, handler: (e: { payload: unknown }) => void) => {
    emit = (payload) => handler({ payload });
    return () => {};
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "read_text") return { text: files[args.path as string], encoding: "UTF-8", truncated: false, size: 1 };
    if (cmd === "agent_command") return "/Applications/My Folio.app/Contents/MacOS/folio";
    return null;
  }),
}));

import { SettingsDialog } from "../components/SettingsDialog";
import { CommentPanel } from "../components/comments/CommentPanel";
import { useAgentBridge } from "../hooks/useAgentBridge";
import { answerAgent } from "../lib/agentBridge";
import { parseComments, type Comment } from "../lib/comments";
import { useCommentStore } from "../stores/commentStore";
import { parseSettings, useSettingsStore } from "../stores/settingsStore";

const comment = (over: Partial<Comment> = {}): Comment => ({
  id: "1", filePath: "/repo/a.ts", place: { kind: "lines", from: 2, to: 2 }, quote: "b", body: "直して",
  anchor: "b", stale: false, ...over,
});
const never = async () => false;
const list = (folders: string[], include_resolved = false) =>
  answerAgent({ method: "list_comments", params: { folders, include_resolved } }, never);

beforeEach(() => {
  calls.length = 0;
  copied.length = 0;
  files["/repo/a.ts"] = "a\nb\nc";
  useSettingsStore.setState({ agentAccess: false });
  useCommentStore.setState({ comments: [], isOpen: false, draft: null, draftBody: "" });
});

describe("AI エージェントへの答え", () => {
  it("作業中のフォルダのコメントを、今の行番号で返す", async () => {
    files["/repo/a.ts"] = "new\na\nb\nc";
    useCommentStore.setState({
      comments: [
        comment(),
        comment({ id: "2", filePath: "/repo-other/b.pdf", place: { kind: "page", page: 3 }, anchor: null }),
        comment({ id: "3", resolved: { note: "済" } }),
      ],
    });
    expect(await list(["/repo"])).toEqual({
      comments: [{ id: "1", path: "/repo/a.ts", line: 3, end_line: 3, quote: "b", comment: "直して" }],
      comments_in_other_folders: 1,
    });
    const all = (await list([], true)) as { comments: object[] };
    expect(all.comments).toHaveLength(3);
    expect(all.comments).toContainEqual(expect.objectContaining({ id: "2", page: 3 }));
    expect(all.comments).toContainEqual(expect.objectContaining({ id: "3", resolved: true, note: "済" }));
  });

  it("変わる前の行に付けたものと、行が見つからないものは、そうと分かるように返す", async () => {
    files["/repo/a.ts"] = "x";
    useCommentStore.setState({
      comments: [
        comment(),
        comment({ id: "2", anchor: null, place: { kind: "old_lines", from: 5, to: 6, base: "abc1234", path: "/repo/old.ts" } }),
      ],
    });
    const { comments } = (await list(["/repo"])) as { comments: object[] };
    expect(comments[0]).toMatchObject({ id: "1", moved: true });
    expect(comments[1]).toMatchObject({ side: "before", base: "abc1234", path_before: "/repo/old.ts", line: 5, end_line: 6 });
  });

  it("対応済みにしても消さず、知らない id は断る", async () => {
    useCommentStore.setState({ comments: [comment()] });
    await answerAgent({ method: "resolve_comment", params: { id: "1", note: " 直しました " } }, never);
    expect(useCommentStore.getState().comments[0].resolved).toEqual({ note: "直しました" });
    await expect(answerAgent({ method: "resolve_comment", params: { id: "9", note: "" } }, never)).rejects.toThrow("No comment");
    // 保存して読み直しても残る
    expect(parseComments(JSON.parse(JSON.stringify(useCommentStore.getState().comments)))[0].resolved).toEqual({ note: "直しました" });
  });

  it("ファイルを開けなければ失敗を返す", async () => {
    const open = vi.fn(async (path: string) => path === "/repo/a.ts");
    const ask = (path: string) => answerAgent({ method: "open_file", params: { path, line: 2 } }, open);
    expect(await ask("/repo/a.ts")).toEqual({ opened: "/repo/a.ts", line: 2 });
    expect(open).toHaveBeenCalledWith("/repo/a.ts", 2);
    await expect(ask("/repo/z")).rejects.toThrow("could not open");
  });
});

describe("受け付け", () => {
  it("設定で許し、読み込みが済んだ後だけ受け付けて、答えを返す", async () => {
    const access = () => calls.filter((c) => c.cmd === "set_agent_access").map((c) => c.args.enabled);
    const { rerender } = renderHook(({ ready }) => useAgentBridge(ready, never), { initialProps: { ready: false } });
    act(() => useSettingsStore.getState().setAgentAccess(true));
    expect(access()).toEqual([]);
    rerender({ ready: true });
    await waitFor(() => expect(access()).toEqual([true]));

    emit({ id: 7, method: "list_comments", params: { folders: [], include_resolved: false } });
    emit({ id: 8, method: "open_file", params: { path: "/x", line: null } });
    await waitFor(() => expect(calls.filter((c) => c.cmd === "agent_reply").map((c) => c.args)).toEqual(
      expect.arrayContaining([
        { id: 7, result: { comments: [], comments_in_other_folders: 0 }, error: null },
        { id: 8, result: null, error: expect.stringContaining("/x") },
      ])
    ));
    act(() => useSettingsStore.getState().setAgentAccess(false));
    expect(access()).toEqual([true, false]);
  });

  it("許可は、はっきり入れたときだけ有効になる", () => {
    expect(parseSettings({}).agentAccess).toBe(false);
    expect(parseSettings({ agentAccess: "yes" }).agentAccess).toBe(false);
    expect(parseSettings({ agentAccess: true }).agentAccess).toBe(true);
  });

  it("設定に、このアプリを登録するコマンドを出す", async () => {
    render(<SettingsDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "AI 連携" }));
    fireEvent.click(await screen.findByRole("button", { name: "Claude Code に登録するコマンドをコピー" }));
    await waitFor(() => expect(copied).toEqual([
      "claude mcp add --scope user folio -- '/Applications/My Folio.app/Contents/MacOS/folio' mcp",
    ]));
  });
});

describe("対応済みのコメント", () => {
  it("説明を見せ、コピーには入れず、戻したり、まとめて消したりできる", async () => {
    useCommentStore.setState({ comments: [comment(), comment({ id: "2", body: "別の件", resolved: { note: "直しました" } })] });
    render(<CommentPanel onJump={() => {}} />);
    expect(screen.getByText("未対応 1 件 · 対応済み 1 件")).toBeInTheDocument();
    expect(screen.getByText(/直しました/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "まとめてコピー" }));
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toContain("1 件");
    expect(copied[0]).not.toContain("別の件");

    fireEvent.click(screen.getByRole("button", { name: "未対応に戻す" }));
    expect(screen.getByText("2 件")).toBeInTheDocument();
    act(() => void useCommentStore.getState().resolve("2", ""));
    fireEvent.click(screen.getByRole("button", { name: "対応済みを消す" }));
    expect(useCommentStore.getState().comments.map((c) => c.id)).toEqual(["1"]);
  });

  it("書き直すと、未対応に戻る", () => {
    useCommentStore.setState({ comments: [comment({ resolved: { note: "" } })] });
    useCommentStore.getState().edit("1", "やはりこうして");
    expect(useCommentStore.getState().comments[0].resolved).toBeUndefined();
  });
});
