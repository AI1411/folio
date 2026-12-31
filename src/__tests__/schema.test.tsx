import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, copied } = vi.hoisted(() => ({ invoke: vi.fn(), copied: [] as string[] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: async (t: string) => void copied.push(t) }));

import { SchemaDialog } from "../components/SchemaDialog";
import { csvCopyTable, formatRows } from "../lib/rowFormats";
import { toCreateTable, toTypeScript, typeName, type Schema, type SchemaColumn, type Shape } from "../lib/schemaText";
import createTableSql from "./fixtures/createTable.sql?raw";
import { closeSchema, openSchema } from "../stores/schemaStore";
import { useToastStore } from "../stores/toastStore";

const shape = (over: Partial<Shape> = {}): Shape => ({
  null: false, boolean: false, number: false, string: false, items: null, fields: null, map: null, ...over,
});
const field = (name: string, s: Partial<Shape>, optional = false) => ({ name, optional, shape: shape(s) });
const column = (name: string, over: Partial<SchemaColumn> = {}): SchemaColumn => ({
  name, integer: false, real: false, boolean: false, text: false, empty: false, ...over,
});
const schema = (over: Partial<Schema>): Schema => ({ shape: null, columns: null, no_table: null, rows: 1, notes: [], ...over });

/** strict で型を調べ、エラーの文を返す */
function errorsOf(source: string): string[] {
  const options: ts.CompilerOptions = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2020, types: [] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (name, version) =>
    name === "t.ts" ? ts.createSourceFile(name, source, version) : read.call(host, name, version);
  return ts
    .getPreEmitDiagnostics(ts.createProgram(["t.ts"], options, host))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
}

const nested = schema({
  shape: shape({
    items: shape({
      fields: [
        field("id", { number: true }),
        field("郵便番号", { string: true, null: true }),
        field("class", { boolean: true }, true),
        field('a"b\n', { string: true, number: true }),
        field("tags", { items: shape({ string: true, null: true }) }),
        field("empty", { items: shape() }),
        field("user", { null: true, fields: [field("geo", { items: shape({ fields: [field("lat", { number: true })] }) }, true)] }),
        field("any", { fields: [] }),
        field("byId", { map: shape({ fields: [field("v", { number: true })] }) }),
      ],
    }),
  }),
});

describe("TypeScript の型", () => {
  it("入れ子、配列、省略できるキー、null を書き分け、元のデータに合う型になる", () => {
    const text = toTypeScript(nested, "order_items-2024");
    expect(text).toBe(`export type OrderItems2024 = {
  id: number;
  "郵便番号": string | null;
  class?: boolean;
  "a\\"b\\n": string | number;
  tags: (string | null)[];
  empty: unknown[];
  user: {
    geo?: {
      lat: number;
    }[];
  } | null;
  any: { [key: string]: unknown };
  byId: { [key: string]: {
    v: number;
  } };
}[];
`);
    const rest = '"a\\"b\\n": 1, tags: ["x", null], empty: [], any: {}, byId: { x: { v: 1 } }';
    const value = `[{ id: 1, "郵便番号": null, class: true, user: null, ${rest} }, { id: 2, "郵便番号": "0600001", user: { geo: [{ lat: 1 }] }, ${rest} }]`;
    expect(errorsOf(`${text}const data: OrderItems2024 = ${value};`)).toEqual([]);
    expect(errorsOf(`${text}const data: OrderItems2024 = [{ id: "1" }];`)).not.toEqual([]);
  }, 30_000);

  it("CSV は 1 行分の型。同じ名前と空の名前の列も区別する", () => {
    const columns = [
      column("id", { integer: true }),
      column("price", { integer: true, real: true, empty: true }),
      column("zip", { text: true }),
      column("zip", { empty: true }),
      column(""),
      column("ok", { boolean: true, text: true }),
    ];
    const text = toTypeScript(schema({ columns }), "売上");
    expect(text).toBe(
      "export type 売上 = {\n  id: number;\n  price: number | null;\n  zip: string;\n  zip_2: string | null;\n  column_5: string;\n  ok: string | boolean;\n};\n"
    );
    expect(ts.transpileModule(text, { reportDiagnostics: true }).diagnostics).toEqual([]);
  });

  it.each([
    ["users", "Users"],
    ["2024-売上 (確定)", "Data2024売上確定"],
    ["class", "Class"],
    ["---", "Data"],
    ["a.b_c", "ABC"],
    ["😀", "Data"],
  ])("%s を型の名前にする", (name, expected) => {
    expect(typeName(name)).toBe(expected);
    const source = `export type ${typeName(name)} = string;`;
    expect(ts.transpileModule(source, { reportDiagnostics: true }).diagnostics).toEqual([]);
  });
});

it("CREATE TABLE は INSERT 文と同じ名前を使う。SQLite での実行は schema_commands.rs で確かめる", () => {
  const columns = [
    column("id", { integer: true }),
    column("郵便 番号", { text: true }),
    column("order", { integer: true, real: true, empty: true }),
    column("ID", { text: true, empty: true }),
    column('a"b;--', { integer: true, empty: true }),
    column("", { empty: true }),
  ];
  const name = '2024-売上 "確定"';
  const rows = [["1", "0600001", "1.5", "x", "1", ""], ["2", "1000001", "", "", "", ""]];
  const insert = formatRows(csvCopyTable(columns.map((c) => c.name), rows, name), "sql");
  const statements = `${toCreateTable(columns, 2, name)}${insert}\n${toCreateTable([column("from")], 0, "select")}`;
  expect(statements).toBe(createTableSql);
});

describe("画面", () => {
  beforeEach(() => {
    invoke.mockReset();
    copied.length = 0;
    closeSchema();
    useToastStore.setState({ toasts: [] });
  });

  it("結果を見せてから、選んだ方をコピーする", async () => {
    invoke.mockResolvedValue(schema({ columns: [column("id", { integer: true })], rows: 3 }));
    render(<SchemaDialog />);
    await openSchema({ id: "t", filePath: "/a/users.csv" });
    expect(invoke).toHaveBeenCalledWith("read_schema", { path: "/a/users.csv", delimiter: null, sheet: null });
    expect(await screen.findByText(/export type Users/)).toBeTruthy();
    expect(copied).toEqual([]);
    fireEvent.click(screen.getByText("CREATE TABLE"));
    expect(screen.getByText(/3 行すべてを調べ/)).toBeTruthy();
    fireEvent.click(screen.getByText("コピー"));
    await waitFor(() => expect(copied).toEqual(["CREATE TABLE users (\n  id INTEGER NOT NULL\n);\n"]));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("表にできない JSON では理由を示す。読んでいる間に閉じたら、開き直さない", async () => {
    invoke.mockResolvedValue({ ...nested, no_table: "オブジェクトの配列がありません" });
    const { unmount } = render(<SchemaDialog />);
    await openSchema({ id: "t", filePath: "/a/x.json" });
    fireEvent.click(await screen.findByText("CREATE TABLE"));
    expect(screen.getByText("オブジェクトの配列がありません")).toBeTruthy();
    expect((screen.getByText("コピー") as HTMLButtonElement).disabled).toBe(true);
    unmount();
    const reading = openSchema({ id: "t", filePath: "/a/x.json" });
    closeSchema();
    await reading;
    render(<SchemaDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("対象でないファイルでは知らせるだけ", async () => {
    await openSchema({ id: "t", filePath: "/a/x.md" });
    expect(invoke).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0].message).toContain("JSON、CSV、TSV、Excel");
  });
});
