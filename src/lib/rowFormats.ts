import type { XlsxCell } from "../types";
import { columnLetter } from "./columnLetter";

export type RowFormat = "json" | "markdown" | "sql";

/** label は「〜でコピー」に続く形。英字で終わるものは後ろに空白を入れる */
export const ROW_FORMATS: Array<{ id: RowFormat; label: string }> = [
  { id: "json", label: "JSON " },
  { id: "markdown", label: "Markdown の表" },
  { id: "sql", label: "SQL の INSERT 文" },
];

interface CopyCell {
  /** 画面に出ている文字列 */
  text: string;
  /** JSON と SQL での値。literal は引用符で囲まずに書く数値と真偽値 */
  value: { kind: "null" } | { kind: "literal" | "string"; text: string };
}

export interface CopyTable {
  /** SQL のテーブル名 */
  name: string;
  /** 空の列名は、呼び出し元で代わりの名前にしておく */
  columns: string[];
  rows: CopyCell[][];
  /** 列名に使った行の番号 (1 始まり)。ファイルの見出しか列の記号を使ったときは null */
  headerRow: number | null;
}

const NULL_VALUE = { kind: "null" } as const;

/**
 * 数値として書いても値が変わらない表記か。
 * 先頭にゼロが付く郵便番号や、倍精度で表せない桁数の ID は文字列のままにする。
 */
function isSafeNumber(text: string): boolean {
  if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)) return false;
  return text.replace(/\D/g, "").replace(/^0+/, "").length <= 15;
}

/** CSV には型が無いので、選んだ行の空でない値がすべて数値の列だけを数値として扱う */
export function csvCopyTable(headers: string[], rows: string[][], name: string): CopyTable {
  const numeric = headers.map((_, c) => rows.every((row) => !row[c] || isSafeNumber(row[c])));
  return {
    name,
    columns: headers.map((h, c) => (h.trim() ? h : `column_${c + 1}`)),
    rows: rows.map((row) =>
      headers.map((_, c) => {
        const text = row[c] ?? "";
        if (text === "") return { text, value: NULL_VALUE };
        return { text, value: { kind: numeric[c] ? "literal" : "string", text } };
      })
    ),
    headerRow: null,
  };
}

function xlsxCopyCell(cell: XlsxCell | undefined): CopyCell {
  if (!cell || cell.value === "") return { text: "", value: NULL_VALUE };
  const text = cell.value;
  switch (cell.cell_type) {
    case "number":
    case "integer":
      // 0600001 のように見せている番号は、数値にするとゼロが消える
      if (/^-?0\d/.test(text)) return { text, value: { kind: "string", text } };
      return { text, value: { kind: "literal", text: cell.raw } };
    case "boolean":
      return { text, value: { kind: "literal", text: cell.raw } };
    case "error":
      return { text, value: NULL_VALUE };
    default:
      return { text, value: { kind: "string", text } };
  }
}

/** 列名の行。固定行があればその最後の行、無ければ文字列だけが並ぶ 1 行目 */
export function findHeaderRow(sheetRows: XlsxCell[][], freezeRows: number): number | null {
  const index = freezeRows > 0 ? freezeRows - 1 : 0;
  const filled = (sheetRows[index] ?? []).filter((c) => c.value !== "");
  if (filled.length === 0) return null;
  if (freezeRows === 0 && filled.some((c) => c.cell_type !== "string")) return null;
  return index + 1;
}

interface XlsxCopySource {
  /** 固定行も含む、シートの全行 */
  sheetRows: XlsxCell[][];
  freezeRows: number;
  /** コピーする行の番号 (1 始まり)。並べ替えと絞り込みをした表示順で渡す */
  rowNumbers: number[];
  name: string;
}

export function xlsxCopyTable({ sheetRows, freezeRows, rowNumbers, name }: XlsxCopySource): CopyTable {
  let headerRow = findHeaderRow(sheetRows, freezeRows);
  let dataRows = rowNumbers.filter((n) => n !== headerRow);
  if (dataRows.length === 0) {
    headerRow = null;
    dataRows = rowNumbers;
  }
  const header = headerRow === null ? [] : sheetRows[headerRow - 1];
  const width = sheetRows.reduce((max, row) => Math.max(max, row.length), 0);
  // 書式だけが付いた空の列は省く
  const columns = Array.from({ length: width }, (_, c) => c).filter((c) => sheetRows.some((row) => row[c]?.value));
  return {
    name,
    columns: columns.map((c) => (header[c]?.value.trim() ? header[c].value : columnLetter(c))),
    rows: dataRows.map((n) => columns.map((c) => xlsxCopyCell(sheetRows[n - 1]?.[c]))),
    headerRow,
  };
}

/** 同じ名前の列に番号を付けて区別する */
export function uniqueNames(names: string[], ignoreCase: boolean): string[] {
  const keyOf = (name: string) => (ignoreCase ? name.toLowerCase() : name);
  const used = new Set<string>();
  return names.map((name) => {
    let unique = name;
    for (let n = 2; used.has(keyOf(unique)); n++) unique = `${name}_${n}`;
    used.add(keyOf(unique));
    return unique;
  });
}

function toJson({ columns, rows }: CopyTable): string {
  const keys = uniqueNames(columns, false).map((name) => JSON.stringify(name));
  const objects = rows.map((row) => {
    const fields = row.map(({ value }, c) => {
      if (value.kind === "null") return `    ${keys[c]}: null`;
      return `    ${keys[c]}: ${value.kind === "literal" ? value.text : JSON.stringify(value.text)}`;
    });
    return `  {\n${fields.join(",\n")}\n  }`;
  });
  return `[\n${objects.join(",\n")}\n]`;
}

function toMarkdown({ columns, rows }: CopyTable): string {
  const escape = (text: string) => text.replace(/[\\|<]/g, "\\$&").replace(/\r\n|\r|\n/g, "<br>");
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(columns.map(escape)),
    line(columns.map(() => "---")),
    ...rows.map((row) => line(row.map((cell) => escape(cell.text)))),
  ].join("\n");
}

// 列名やテーブル名によく使われる語のうち、主なデータベースで予約語になっているもの
const SQL_RESERVED = new Set(
  ("add all alter and any as asc between by case check collate column constraint create cross current_date " +
    "current_time current_timestamp current_user default delete desc distinct drop else end except exists false " +
    "fetch for foreign from full grant group groups having if in index inner insert intersect interval into is " +
    "join key keys left like limit natural not null offset on or order outer primary range rank references " +
    "right row rows select session_user set some system table then to trigger true union unique update user " +
    "using values when where window with")
    .split(" ")
);

/** 小文字の英数字だけの名前は、どのデータベースでも通るよう引用符を付けない */
export function sqlName(name: string): string {
  if (/^[a-z_][a-z0-9_]*$/.test(name) && !SQL_RESERVED.has(name)) return name;
  return `"${name.replace(/"/g, '""')}"`;
}

function toSql({ name, columns, rows }: CopyTable): string {
  const names = uniqueNames(columns, true).map(sqlName);
  const tuples = rows.map((row) => {
    const values = row.map(({ value }) => {
      if (value.kind === "null") return "NULL";
      return value.kind === "literal" ? value.text.toUpperCase() : `'${value.text.replace(/'/g, "''")}'`;
    });
    return `  (${values.join(", ")})`;
  });
  return `INSERT INTO ${sqlName(name)} (${names.join(", ")}) VALUES\n${tuples.join(",\n")};`;
}

export function formatRows(table: CopyTable, format: RowFormat): string {
  switch (format) {
    case "json":
      return toJson(table);
    case "markdown":
      return toMarkdown(table);
    case "sql":
      return toSql(table);
  }
}
