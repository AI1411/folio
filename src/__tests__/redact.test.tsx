import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const copied: string[] = [];
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async (t: string) => { copied.push(t); }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { CommentPanel } from "../components/comments/CommentPanel";
import { useRowCopyMenu } from "../components/csv/useRowCopyMenu";
import { answerAgent } from "../lib/agentBridge";
import { copyRedacted } from "../lib/copyRedacted";
import { Redactor } from "../lib/redact";
import { csvCopyTable } from "../lib/rowFormats";
import { useCommentStore } from "../stores/commentStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useToastStore } from "../stores/toastStore";

// どれもこのテストのために作った値。検査に掛からないよう、頭の部分と分けて書く
const body = "0aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1wX2yZ3";
const redact = (text: string) => new Redactor().text(text);

describe("伏せる値", () => {
  it.each([
    ["AKIA" + "ABCDEFGHIJKLMNOP"],
    ["ghp_" + body.slice(0, 36)],
    ["github_pat_" + body],
    ["glpat-" + body.slice(0, 20)],
    ["xoxb-" + "123456789012-" + body.slice(0, 24)],
    ["https://hooks.slack.com/services/" + "T000/B000/" + body.slice(0, 24)],
    ["sk-" + "proj-" + body],
    ["sk-" + "ant-api03-" + body],
    ["sk_live_" + body.slice(0, 24)],
    ["AIza" + body.slice(0, 35)],
    ["npm_" + body.slice(0, 36)],
    ["SG." + body.slice(0, 22) + "." + body],
  ])("API キー %s", (key) => {
    expect(redact(`key is ${key}.`)).toBe("key is [API_KEY_1].");
    expect(redact(`("${key}")`)).toBe('("[API_KEY_1]")');
  });

  it.each([
    ["Authorization: Bearer abc.def", "Authorization: Bearer [TOKEN_1]"],
    ["authorization: Basic " + "dXNlcjpwYXNz status=200", "authorization: Basic [TOKEN_1] status=200"],
    ['curl -H "Authorization: token abc123" https://x.dev', 'curl -H "Authorization: token [TOKEN_1]" https://x.dev'],
    ['Authorization: Digest username="a", response="b"\nnext', "Authorization: [TOKEN_1]\nnext"],
    ['{"Authorization":"abc123"}', '{"Authorization":"[TOKEN_1]"}'],
    [`sent Bearer ${body}`, "sent Bearer [TOKEN_1]"],
    ["password=hunter2", "password=[PASSWORD_1]"],
    ["DB_PASSWORD='a b\"c'", "DB_PASSWORD='[PASSWORD_1]'"],
    ['{"password": "p\\"q", "id": 1}', '{"password": "[PASSWORD_1]", "id": 1}'],
    ['log "{\\"token\\":\\"abc\\",\\"n\\":1}"', 'log "{\\"token\\":\\"[TOKEN_1]\\",\\"n\\":1}"'],
    ["client_secret: s3cr3t", "client_secret: [SECRET_1]"],
    ["x-api-key: abcdef", "x-api-key: [API_KEY_1]"],
    ["https://a.dev/?access_token=abc&page=2", "https://a.dev/?access_token=[TOKEN_1]&page=2"],
    ["login --password " + "hunter2 --user a", "login --password [PASSWORD_1] --user a"],
    ["<Password>hunter2</Password>", "<Password>[PASSWORD_1]</Password>"],
    ["postgres://app:" + "hunter2" + "@db:5432/x", "postgres://app:" + "[PASSWORD_1]@db:5432/x"],
    ["パスワード: hunter2", "パスワード: [PASSWORD_1]"],
    ["to taro.yamada+x@example.co.jp,", "to [EMAIL_1],"],
  ])("%s", (text, expected) => expect(redact(text)).toBe(expected));

  it("JWT と秘密鍵。鍵は途中までしか選んでいなくても残りを伏せる", () => {
    const jwt = "eyJ" + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln";
    expect(redact(`Authorization: Bearer ${jwt}\ntoken=${jwt}`)).toBe("Authorization: Bearer [JWT_1]\ntoken=[JWT_1]");
    const pem = (end: string) => `a\n-----BEGIN RSA ${"PRIVATE"} KEY-----\nMIIabc\ndef${end}`;
    expect(redact(pem(`\n-----END RSA ${"PRIVATE"} KEY-----\nb`))).toBe("a\n[PRIVATE_KEY_1]\nb");
    expect(redact(pem(""))).toBe("a\n[PRIVATE_KEY_1]");
  });

  it("同じ値は同じ印にし、名前の無い所に出てきても伏せる", () => {
    const r = new Redactor();
    expect(r.text("password=hunter2024 a@x.com b@x.com a@x.com\nlogin with hunter2024")).toBe(
      "password=[PASSWORD_1] [EMAIL_1] [EMAIL_2] [EMAIL_1]\nlogin with [PASSWORD_1]"
    );
    expect(r.summary()).toBe("パスワード 2 件、メールアドレス 3 件");
  });
});

describe("伏せない値", () => {
  it.each([
    "commit 9fceb02d0ae598e95dc970b74767f19372d61af8",
    "id=550e8400-e29b-41d4-a716-446655440000",
    "max_tokens: 4096, token_count=12",
    "const token = getToken(req)",
    "password: string;",
    'password=""',
    "password=$DB_PASSWORD",
    "password=${DB_PASSWORD}",
    "secret: ${{ secrets.API }}",
    "api_key = process.env.API_KEY",
    "token: null",
    "password=********",
    "SyntaxError: invalid token: expected a string",
    "git clone git@github.com:a/b.git",
    "icon@2x.png",
    "react@19.0.0",
    "https://example.com:8080/a@b",
    "10.0.0.1 2026-12-30 10:00:00 INFO ok",
    "the bearer token is missing",
    "sk-button-primary",
  ])("%s", (text) => expect(redact(text)).toBe(text));

  it("長い文字の並びでも止まらない", () => {
    const long = "aB3_".repeat(250_000);
    const started = performance.now();
    expect(redact(long)).toBe(long);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("コピー", () => {
  beforeEach(() => {
    copied.length = 0;
    useToastStore.setState({ toasts: [] });
    useSettingsStore.setState({ redactQuotes: false });
  });
  const toast = () => useToastStore.getState().toasts[0].message;

  it("件数と、見つけられないものもあることを知らせる", async () => {
    await copyRedacted((r) => r.text("a@example.com"));
    expect(copied).toEqual(["[EMAIL_1]"]);
    expect(toast()).toMatch(/メールアドレス 1 件を伏せて.*見つけられないものもある/);
    useToastStore.setState({ toasts: [] });
    await copyRedacted((r) => r.text("hello"));
    expect(toast()).toMatch(/見つからず、そのまま.*見つけられないものもある/);
  });

  it("表では、秘密の名前の列をすべて伏せる", async () => {
    const table = csvCopyTable(["id", "password", "memo"], [["1", "123456", "a@x.com"], ["2", "", "-"], ["3", "123456", "ok"]], "t");
    function Table() {
      const { onRowContextMenu, rowCopyMenu } = useRowCopyMenu({
        columnCount: 3, selectedAnchor: null, selectedFocus: null, onSelect: () => {}, loadTable: () => table, valueAt: () => "",
      });
      return <div data-testid="t" onContextMenu={(e) => onRowContextMenu(0, e, 0)}>{rowCopyMenu}</div>;
    }
    render(<Table />);
    fireEvent.contextMenu(screen.getByTestId("t"));
    fireEvent.click(screen.getByText("1 行を伏せて Markdown の表でコピー"));
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toContain("[PASSWORD_1]");
    expect(copied[0]).not.toContain("123456");
    expect(copied[0]).not.toContain("a@x.com");
  });

  it("コメントのまとめてコピーと AI 連携で、引用だけを伏せるか選べる", async () => {
    useCommentStore.setState({
      comments: [{ id: "1", filePath: "/a.env", place: { kind: "none" }, quote: "password=hunter2", body: "me@x.com に聞く", anchor: null, stale: false }],
    });
    render(<CommentPanel onJump={() => {}} />);
    fireEvent.click(screen.getByLabelText("引用の API キーやメールアドレスなどを伏せる"));
    await act(() => useCommentStore.getState().copyAll());
    expect(copied[0]).toContain("> password=[PASSWORD_1]");
    expect(copied[0]).toContain("me@x.com に聞く");
    expect(toast()).toContain("パスワード 1 件を伏せました");
    expect(useCommentStore.getState().comments[0].quote).toBe("password=hunter2");
    const listed = await answerAgent({ method: "list_comments", params: { folders: [], include_resolved: false } }, async () => false);
    expect(JSON.stringify(listed)).toContain("password=[PASSWORD_1]");
  });
});
