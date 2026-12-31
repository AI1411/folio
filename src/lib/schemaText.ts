import { sqlName, uniqueNames } from "./rowFormats";

/** データ全体で見つかった値の種類。Rust の schema_commands.rs が返す */
export interface Shape {
  null: boolean;
  boolean: boolean;
  number: boolean;
  string: boolean;
  items: Shape | null;
  fields: Array<{ name: string; optional: boolean; shape: Shape }> | null;
  map: Shape | null;
}

export interface SchemaColumn {
  name: string;
  integer: boolean;
  real: boolean;
  boolean: boolean;
  text: boolean;
  empty: boolean;
}

export interface Schema {
  shape: Shape | null;
  columns: SchemaColumn[] | null;
  no_table: string | null;
  rows: number;
  notes: string[];
}

/** ファイル名を型の名前にする。"order_items-2024" → "OrderItems2024" */
export function typeName(name: string): string {
  const words = name.normalize("NFC").match(/[\p{ID_Continue}]+/gu)?.flatMap((word) => word.split("_")) ?? [];
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  if (joined === "") return "Data";
  return /^\p{ID_Start}/u.test(joined) ? joined : `Data${joined}`;
}

function typeOf(shape: Shape, indent: string): string[] {
  const types: string[] = [];
  if (shape.string) types.push("string");
  if (shape.number) types.push("number");
  if (shape.boolean) types.push("boolean");
  if (shape.fields) types.push(objectType(shape.fields, indent));
  if (shape.map) types.push(`{ [key: string]: ${unionOf(shape.map, indent)} }`);
  if (shape.items) {
    const items = typeOf(shape.items, indent);
    // 空の配列しか無ければ、要素の型は分からない
    types.push(items.length === 0 ? "unknown[]" : items.length === 1 ? `${items[0]}[]` : `(${items.join(" | ")})[]`);
  }
  if (shape.null) types.push("null");
  return types;
}

function unionOf(shape: Shape, indent: string): string {
  return typeOf(shape, indent).join(" | ") || "unknown";
}

function objectType(fields: NonNullable<Shape["fields"]>, indent: string): string {
  if (fields.length === 0) return "{ [key: string]: unknown }";
  const inner = `${indent}  `;
  const lines = fields.map(({ name, optional, shape }) => {
    const key = /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
    return `${inner}${key}${optional ? "?" : ""}: ${unionOf(shape, inner)};`;
  });
  return `{\n${lines.join("\n")}\n${indent}}`;
}

/** 「JSON でコピー」で書き出す値と同じ型にする */
function rowShape(columns: SchemaColumn[]): Shape {
  const none = { boolean: false, number: false, string: false, null: false, items: null, fields: null, map: null };
  const names = uniqueNames(columnNames(columns), false);
  return {
    ...none,
    fields: columns.map((c, i) => {
      const number = c.integer || c.real;
      // 値の無い列は、後で入るとすれば文字とみなす
      const string = c.text || !(number || c.boolean);
      return { name: names[i], optional: false, shape: { ...none, string, number, boolean: c.boolean, null: c.empty } };
    }),
  };
}

const columnNames = (columns: SchemaColumn[]) =>
  columns.map((c, i) => (c.name.trim() ? c.name : `column_${i + 1}`));

export function toTypeScript({ shape, columns }: Schema, name: string): string {
  return `export type ${typeName(name)} = ${unionOf(shape ?? rowShape(columns ?? []), "")};\n`;
}

function sqlType(c: SchemaColumn): string {
  const number = c.integer || c.real;
  if (c.text || (c.boolean && number) || !(c.boolean || number)) return "TEXT";
  return c.real ? "REAL" : "INTEGER";
}

/** SQLite の文。表と列の名前は「INSERT 文でコピー」と同じにする */
export function toCreateTable(columns: SchemaColumn[], rows: number, name: string): string {
  const names = uniqueNames(columnNames(columns), true).map(sqlName);
  const lines = columns.map((c, i) => `  ${names[i]} ${sqlType(c)}${rows > 0 && !c.empty ? " NOT NULL" : ""}`);
  return `CREATE TABLE ${sqlName(name)} (\n${lines.join(",\n")}\n);\n`;
}
