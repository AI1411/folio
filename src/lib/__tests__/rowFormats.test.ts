import { describe, it, expect } from "vitest";
import { csvCopyTable, formatRows, xlsxCopyTable } from "../rowFormats";
import type { XlsxCell } from "../../types";

const csv = (headers: string[], rows: string[][], name = "users") => csvCopyTable(headers, rows, name);
const json = (table: Parameters<typeof formatRows>[0]) => JSON.parse(formatRows(table, "json")) as unknown;

const cell = (value: string, cell_type: XlsxCell["cell_type"] = value ? "string" : "empty", raw = value): XlsxCell => ({
  value,
  raw,
  cell_type,
  format_code: null,
});

describe("JSON", () => {
  it("1 行でもオブジェクトの配列にする", () => {
    expect(formatRows(csv(["id", "name"], [["1", "佐藤"]]), "json")).toBe(
      '[\n  {\n    "id": 1,\n    "name": "佐藤"\n  }\n]'
    );
  });

  it("引用符・改行・バックスラッシュをエスケープする", () => {
    expect(json(csv(["a"], [['x"y\n\\z']]))).toEqual([{ a: 'x"y\n\\z' }]);
  });

  it("選んだ行の列がすべて数値のときだけ数値にする", () => {
    expect(json(csv(["n", "mixed"], [["1", "1"], ["-2.5", "A2"]]))).toEqual([
      { n: 1, mixed: "1" },
      { n: -2.5, mixed: "A2" },
    ]);
  });

  it("先頭のゼロや桁の多い番号は、値が変わらないよう文字列のままにする", () => {
    expect(json(csv(["zip", "id"], [["0600001", "12345678901234567890"], ["1000001", "1"]]))).toEqual([
      { zip: "0600001", id: "12345678901234567890" },
      { zip: "1000001", id: "1" },
    ]);
  });

  it("空のセルと、列が足りない行は null にする", () => {
    expect(json(csv(["n", "s", "t"], [["1", ""], ["", "x", "y"]]))).toEqual([
      { n: 1, s: null, t: null },
      { n: null, s: "x", t: "y" },
    ]);
  });

  it("同じ名前や空の列名でも、値が失われないよう区別する", () => {
    expect(json(csv(["a", "a", "", "a_2"], [["w", "x", "y", "z"]]))).toEqual([
      { a: "w", a_2: "x", column_3: "y", a_2_2: "z" },
    ]);
  });
});

describe("Markdown の表", () => {
  it("見出しと区切り行を付ける", () => {
    expect(formatRows(csv(["id", "name"], [["1", "a"], ["2", ""]]), "markdown")).toBe(
      "| id | name |\n| --- | --- |\n| 1 | a |\n| 2 |  |"
    );
  });

  it("表を崩す文字をエスケープする", () => {
    expect(formatRows(csv(["a|b"], [["x|y\r\nz"], ["C:\\d <b>"]]), "markdown")).toBe(
      "| a\\|b |\n| --- |\n| x\\|y<br>z |\n| C:\\\\d \\<b> |"
    );
  });
});

describe("SQL の INSERT 文", () => {
  it("複数の行を 1 文にまとめ、数値と NULL は引用符で囲まない", () => {
    expect(formatRows(csv(["id", "name"], [["1", "O'Brien"], ["2", ""]]), "sql")).toBe(
      "INSERT INTO users (id, name) VALUES\n  (1, 'O''Brien'),\n  (2, NULL);"
    );
  });

  it("そのままでは使えない名前だけを引用符で囲む", () => {
    expect(formatRows(csv(["order", "氏名", 'a"b', "Id"], [["x", "x", "x", "x"]], "2026-users"), "sql")).toBe(
      `INSERT INTO "2026-users" ("order", "氏名", "a""b", "Id") VALUES\n  ('x', 'x', 'x', 'x');`
    );
  });

  it("大文字と小文字だけが違う列名も区別する", () => {
    expect(formatRows(csv(["id", "ID"], [["x", "y"]]), "sql")).toContain('(id, "ID_2")');
  });
});

describe("Excel の行", () => {
  const sheet = [
    [cell("商品"), cell("価格"), cell("発売日"), cell("在庫")],
    [cell("りんご"), cell("120", "number"), cell("2026-01-02", "date", "46024"), cell("TRUE", "boolean", "true")],
    [cell("007"), cell("#ERR:Div0", "error"), cell(""), cell("FALSE", "boolean", "false")],
  ];

  it("1 行目を列名にし、セルの型に合わせた値にする", () => {
    const table = xlsxCopyTable({ sheetRows: sheet, freezeRows: 0, rowNumbers: [2, 3], name: "Sheet1" });
    expect(table.headerRow).toBe(1);
    expect(json(table)).toEqual([
      { 商品: "りんご", 価格: 120, 発売日: "2026-01-02", 在庫: true },
      { 商品: "007", 価格: null, 発売日: null, 在庫: false },
    ]);
    expect(formatRows(table, "sql")).toContain("('りんご', 120, '2026-01-02', TRUE)");
    expect(formatRows(table, "markdown")).toContain("| 007 | #ERR:Div0 |  | FALSE |");
  });

  it("ゼロで埋めて見せている番号は、文字列にする", () => {
    const rows = [[cell("番号")], [cell("0600001", "number", "600001")]];
    const table = xlsxCopyTable({ sheetRows: rows, freezeRows: 0, rowNumbers: [2], name: "s" });
    expect(json(table)).toEqual([{ 番号: "0600001" }]);
  });

  it("固定行があれば、その最後の行を列名にする", () => {
    const rows = [[cell("売上表"), cell("")], [cell("月"), cell("2026", "number")], [cell("1月"), cell("5", "number")]];
    const table = xlsxCopyTable({ sheetRows: rows, freezeRows: 2, rowNumbers: [3], name: "s" });
    expect(table.headerRow).toBe(2);
    expect(json(table)).toEqual([{ 月: "1月", "2026": 5 }]);
  });

  it("1 行目が見出しに見えなければ、列の記号を列名にする", () => {
    const rows = [[cell("x"), cell("1", "number")], [cell("y"), cell("2", "number")]];
    const table = xlsxCopyTable({ sheetRows: rows, freezeRows: 0, rowNumbers: [1, 2], name: "s" });
    expect(table.headerRow).toBeNull();
    expect(json(table)).toEqual([{ A: "x", B: 1 }, { A: "y", B: 2 }]);
  });

  it("見出しの行も選ばれていたら、データには含めない", () => {
    const table = xlsxCopyTable({ sheetRows: sheet, freezeRows: 0, rowNumbers: [1, 2], name: "s" });
    expect(table.rows).toHaveLength(1);
  });

  it("見出しの行だけを選んだときは、その行をデータとしてコピーする", () => {
    const table = xlsxCopyTable({ sheetRows: sheet, freezeRows: 0, rowNumbers: [1], name: "s" });
    expect(table.headerRow).toBeNull();
    expect(json(table)).toEqual([{ A: "商品", B: "価格", C: "発売日", D: "在庫" }]);
  });

  it("見出しも値も無い列は省き、値だけある列は列の記号で残す", () => {
    const rows = [[cell("a"), cell(""), cell("")], [cell("x"), cell(""), cell("y")]];
    const table = xlsxCopyTable({ sheetRows: rows, freezeRows: 0, rowNumbers: [2], name: "s" });
    expect(json(table)).toEqual([{ a: "x", C: "y" }]);
  });
});
