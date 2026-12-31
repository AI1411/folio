import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 28,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 28 })),
    measure: () => {},
    scrollToIndex: () => {},
  }),
}));

import { CsvViewer } from "../components/csv/CsvViewer";
import { commentOnSelection } from "../components/comments/CommentPanel";
import { answerAgent } from "../lib/agentBridge";
import { MAX_CELL_ROWS, pickCells } from "../lib/cellPassage";
import { formatPrompt, parseComments, placeLabel, redactQuote } from "../lib/comments";
import { Redactor } from "../lib/redact";
import { useCommentStore } from "../stores/commentStore";
import { useCsvStore } from "../stores/csvStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import { useXlsxStore } from "../stores/xlsxStore";
import type { CsvData, XlsxCell } from "../types";

const mockInvoke = vi.mocked(invoke);
const csv: Tab = { id: "c", title: "売上.csv", filePath: "/r/売上.csv", format: "csv", isDirty: false, reloadCount: 0 };
const xlsx: Tab = { ...csv, id: "x", title: "b.xlsx", filePath: "/r/b.xlsx", format: "xlsx" };
const data = (rows: string[][]): CsvData => ({
  rows,
  headers: ["id", "店", "金額"],
  meta: { total_rows: rows.length, columns: 3, encoding: "UTF-8", delimiter: ",", headers: ["id", "店", "金額"] },
} as CsvData);
const ROWS = [["1", "東京", "100"], ["2", "大阪", "200"], ["3", "名古屋", "50"]];
let located: unknown;

beforeEach(() => {
  located = undefined;
  mockInvoke.mockReset().mockImplementation(async (cmd) => {
    if (cmd === "read_csv") return data(ROWS);
    if (cmd === "locate_rows") return located;
    return null;
  });
  useTabStore.setState({ tabs: [csv, xlsx], activeTabId: "c" });
  useCommentStore.setState({ comments: [], draft: null, draftBody: "", isOpen: false });
  useSettingsStore.setState({ redactQuotes: false });
  const { initTab, setData } = useCsvStore.getState();
  initTab("c");
  setData("c", data(ROWS));
});

const comment = async (body: string) => {
  useCommentStore.getState().setDraftBody(body);
  await act(() => useCommentStore.getState().addDraft());
  const { comments } = useCommentStore.getState();
  return comments[comments.length - 1];
};

describe("CSV のセルへのコメント", () => {
  it("並べ替えていても、元の行番号と列名と値を添える", async () => {
    const store = useCsvStore.getState();
    store.setSort("c", { columnIndex: 2, direction: "asc" });
    store.setSortedRows("c", [ROWS[2], ROWS[0], ROWS[1]], [2, 0, 1]);
    store.setSelection("c", { row: 0, col: 2 }, { row: 0, col: 2 });
    commentOnSelection();
    const one = await comment("桁がおかしい");
    expect(placeLabel(one.place)).toBe("3 行目の「金額」");
    expect(formatPrompt([one], "/r")).toContain(
      "## 1. 売上.csv の 3 行目の「金額」（行番号は見出しの行を除いて数えたもの）\n\n> 金額: 50\n\n桁がおかしい"
    );
    store.setSelection("c", { row: 1, col: 1 }, { row: 0, col: 2 });
    commentOnSelection();
    const range = await comment("確認");
    expect(range.quote).toBe("店 | 金額\n名古屋 | 50\n東京 | 100");
    expect(placeLabel(range.place)).toBe("3, 1 行目の「店」「金額」");
    expect(parseComments(JSON.parse(JSON.stringify([one, range])))).toEqual([one, range]);
    expect(parseComments([{ ...one, place: { ...one.place, values: [["1", "2"]] } }])[0].place).toEqual({ kind: "none" });
  });

  it("TSV にも付けられる", () => {
    useTabStore.setState({ tabs: [{ ...csv, filePath: "/r/a.tsv", format: "tsv" }] });
    useCsvStore.getState().setSelection("c", { row: 0, col: 1 }, null);
    commentOnSelection();
    expect(useCommentStore.getState().draft).toMatchObject({ filePath: "/r/a.tsv", quote: "店: 東京" });
  });

  it("広い範囲では先頭だけを引用し、省いたことを書く", () => {
    const many = Array.from({ length: 500 }, (_, i) => [`${i}`, "東京", "1"]);
    useCsvStore.getState().setData("c", data(many));
    const passage = pickCells(csv, { first: 10, last: 499, left: 0, right: 2 })!;
    expect(passage.quote.split("\n")).toHaveLength(MAX_CELL_ROWS + 2);
    expect(passage.quote).toMatch(/…（全 490 行）$/);
    expect(placeLabel(passage.place)).toBe("11〜30 行目など 490 行");
  });

  it("password のような列の値も伏せる", async () => {
    const secret = data([["a", "t", "Zx9" + "kQ2w"]]);
    useCsvStore.getState().setData("c", { ...secret, headers: ["id", "店", "password"] });
    useCsvStore.getState().setSelection("c", { row: 0, col: 1 }, { row: 0, col: 2 });
    commentOnSelection();
    const one = await comment("x");
    expect(redactQuote(one, new Redactor()).quote).toBe("店 | password\nt | [PASSWORD_1]");
  });

  it("行がずれたら付いていき、無くなったら知らせ、エージェントにも場所を渡す", async () => {
    useCsvStore.getState().setSelection("c", { row: 1, col: 2 }, { row: 1, col: 2 });
    commentOnSelection();
    await comment("調べて");
    located = [{ rows: [6], cols: [1], start: [0, 0] }];
    await useCommentStore.getState().refresh();
    const sent = mockInvoke.mock.calls.filter(([cmd]) => cmd === "locate_rows")[0][1];
    expect(sent).toMatchObject({ path: "/r/売上.csv", anchors: [{ marked: [2], rows: [[1, ["2", "大阪", "200"]]] }] });
    const list = () => answerAgent({ method: "list_comments", params: { folders: [], include_resolved: false } }, async () => true);
    expect(await list()).toMatchObject({ comments: [{ rows: [7], columns: ["金額"], quote: "金額: 200" }] });
    located = [null];
    expect(await list()).toMatchObject({ comments: [{ rows: [7], moved: true }] });
    located = [{ rows: [0], cols: [2], start: [0, 0] }];
    expect(await list()).toMatchObject({ comments: [{ rows: [1] }] });
    expect(useCommentStore.getState().comments[0].stale).toBe(false);
  });

  it("右クリックから、押したセルか、選んだ範囲か、行に付けられる", async () => {
    render(<CsvViewer tabId="c" filePath="/r/売上.csv" />);
    const cell = (text: string) => screen.getByText(text).closest("[data-col]")!;
    await waitFor(() => expect(cell("東京")).toBeTruthy());
    const place = () => useCommentStore.getState().draft?.place;
    fireEvent.contextMenu(cell("大阪"));
    fireEvent.click(screen.getByText("このセルにコメントを付ける"));
    expect(place()).toMatchObject({ rows: [2], columns: ["店"], whole: false });
    fireEvent.mouseDown(cell("東京"));
    fireEvent.click(cell("東京"));
    fireEvent.click(cell("200"), { shiftKey: true });
    fireEvent.contextMenu(cell("大阪"));
    fireEvent.click(screen.getByText("選んだ 4 セルにコメントを付ける"));
    expect(place()).toMatchObject({ rows: [1, 2], columns: ["店", "金額"] });
    await comment("x");
    expect(document.querySelectorAll("[data-commented-cell]")).toHaveLength(4);
    fireEvent.contextMenu(cell("名古屋"));
    fireEvent.click(screen.getByText("1 行にコメントを付ける"));
    expect(place()).toMatchObject({ rows: [3], whole: true });
  });
});

describe("Excel のセルへのコメント", () => {
  const cell = (value: string): XlsxCell => ({ value, raw: value, cell_type: "string", format_code: null }) as unknown as XlsxCell;

  it("シート名と、シートでの本当の番地を渡す", async () => {
    useTabStore.setState({ activeTabId: "x" });
    const { initTab, setSheetData, setSelection } = useXlsxStore.getState();
    initTab("x");
    setSheetData("x", {
      name: "売上", rows: [["店", "メモ"], ["東京", "a"], ["大阪", "b"]].map((r) => r.map(cell)),
      total_rows: 3, total_cols: 2, start: [2, 1], freeze_pane: { rows: 1, cols: 0 },
    }, "売上");
    setSelection("x", { row: 1, col: 1 }, null);
    commentOnSelection();
    const one = await comment("直して");
    expect(placeLabel(one.place)).toBe("売上 · 3 行目の「メモ」");
    expect(formatPrompt([one], "/r")).toContain("## 1. b.xlsx のシート「売上」の C5、 5 行目の「メモ」\n\n> メモ: b");
    located = [{ rows: [2], cols: [1], start: [2, 1] }];
    const listed = await answerAgent({ method: "list_comments", params: { folders: [], include_resolved: false } }, async () => true);
    expect(listed).toMatchObject({ comments: [{ sheet: "売上", cells: "C5", rows: [5], columns: ["メモ"] }] });
  });
});
