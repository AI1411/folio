import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, type Node as YamlNode, type Pair } from "yaml";
import type { SearchOptions } from "../stores/searchStore";
import { buildRegex } from "./searchHighlight";
import { extensionOf } from "./textFormats";

/** 検索で見つける数の上限 */
export const MAX_TREE_MATCHES = 5_000;
/** 再帰で読むため、これより深い入れ子はスタックがあふれる前に断る */
const MAX_DEPTH = 1_000;

export type DataKind = "object" | "array" | "string" | "number" | "boolean" | "null" | "alias";

export interface DataNode {
  kind: DataKind;
  /** 1 行で見せる値。object と array では件数 */
  display: string;
  /** コピーする値。object と array では null */
  scalar: string | null;
  children: DataChild[];
  /** エイリアス (*name) の参照先 */
  target?: DataNode;
}

export interface DataChild {
  label: string;
  /** 兄弟の中で重ならない名前 */
  seg: string;
  /** 場所の 1 段分。YAML の << で取り込む値は、取り込み先と同じ場所なので null */
  step: string | number | null;
  node: DataNode;
}

/** 最上位の値。jsonl や複数文書の YAML では 2 つ以上になる */
export interface DataRoot {
  label: string;
  node: DataNode;
}

export interface TreeView {
  /** この深さより浅い行は開いておく */
  defaultDepth: number;
  /** 個別に開閉した行 (id → 開いているか) */
  overrides: Record<string, boolean>;
}

export interface TreeRow {
  id: string;
  label: string;
  step: string | number | null;
  node: DataNode;
  depth: number;
  parent: TreeRow | null;
  expandable: boolean;
  open: boolean;
}

export interface TreeMatch {
  id: string;
  /** 上の階層の行 (最上位から順) */
  ancestors: string[];
}

const YAML_EXTENSIONS = ["yaml", "yml"];
const JSON_LINES_EXTENSIONS = ["jsonl", "ndjson"];

export function isTreePath(filePath: string): boolean {
  return ["json", "jsonc", ...JSON_LINES_EXTENSIONS, ...YAML_EXTENSIONS].includes(extensionOf(filePath));
}

/** 読み取れないときは、行番号の入ったメッセージで投げる */
export function parseTree(filePath: string, text: string): DataRoot[] {
  const ext = extensionOf(filePath);
  let roots: DataRoot[];
  try {
    if (YAML_EXTENSIONS.includes(ext)) roots = parseYaml(text);
    else if (JSON_LINES_EXTENSIONS.includes(ext)) roots = parseJsonLines(text);
    else roots = [{ label: "", node: new JsonParser(text, ext === "jsonc").parse() }];
  } catch (e) {
    throw e instanceof RangeError ? new Error(TOO_DEEP) : e;
  }
  if (roots.length === 0) throw new Error("データがありません");
  return roots;
}

/** YAML は読み取りに時間がかかり (100 万文字で 1〜2 秒)、その間は画面が止まるため、上限を置く */
const MAX_YAML_CHARS = 1_000_000;
const TOO_DEEP = "入れ子が深すぎるため、ツリーで表示できません";

function scalarNode(kind: DataKind, display: string, scalar: string): DataNode {
  return { kind, display, scalar, children: [] };
}

const stringNode = (value: string) => scalarNode("string", JSON.stringify(value), value);

function containerNode(kind: "object" | "array", children: DataChild[]): DataNode {
  const display = `${children.length.toLocaleString()} ${kind === "object" ? "項目" : "件"}`;
  return { kind, display, scalar: null, children };
}

const itemChild = (index: number, node: DataNode): DataChild => ({
  label: String(index),
  seg: String(index),
  step: index,
  node,
});

/** 同じキーが何度も出てきても区別できる seg を付ける */
function keyNamer(): (key: string) => string {
  const seen = new Map<string, number>();
  return (key) => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 ? JSON.stringify(key) : `${JSON.stringify(key)}#${n}`;
  };
}

// ── JSON ──
// JSON.parse は大きな整数を丸め、数字のキーを並べ替えてしまう。ファイルに書かれたとおりに見せるため、自前で読む

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
// eslint-disable-next-line no-control-regex
const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
const WORD = /true|false|null/y;
const SPACE = /[ \t\r\n]*/y;
const SPACE_OR_COMMENT = /(?:[ \t\r\n]|\/\/[^\n]*|\/\*[^]*?\*\/)*/y;

class JsonParser {
  private pos = 0;
  private depth = 0;

  constructor(
    private readonly text: string,
    private readonly lenient: boolean,
    private readonly firstLine = 1,
  ) {}

  parse(): DataNode {
    if (this.text.startsWith("\uFEFF")) this.pos = 1;
    this.skip();
    const node = this.value();
    if (this.pos < this.text.length) this.fail();
    return node;
  }

  private fail(): never {
    const line = this.firstLine + this.text.slice(0, this.pos).split("\n").length - 1;
    throw new Error(`${line} 行目を JSON として読み取れません`);
  }

  private take(pattern: RegExp): string | null {
    pattern.lastIndex = this.pos;
    const found = pattern.exec(this.text);
    if (!found) return null;
    this.pos = pattern.lastIndex;
    return found[0];
  }

  private skip(): void {
    this.take(this.lenient ? SPACE_OR_COMMENT : SPACE);
  }

  /** 次の文字が ch なら読み進める */
  private accept(ch: string): boolean {
    if (this.text[this.pos] !== ch) return false;
    this.pos++;
    this.skip();
    return true;
  }

  private string(): string {
    const source = this.take(STRING);
    if (source === null) this.fail();
    return JSON.parse(source) as string;
  }

  private value(): DataNode {
    const node = this.bareValue();
    this.skip();
    return node;
  }

  private bareValue(): DataNode {
    const ch = this.text[this.pos];
    if (ch === "{") return this.container("}", () => this.object());
    if (ch === "[") return this.container("]", () => this.array());
    if (ch === '"') return stringNode(this.string());
    const word = this.take(WORD);
    if (word) return scalarNode(word === "null" ? "null" : "boolean", word, word);
    const number = this.take(NUMBER);
    if (number) return scalarNode("number", number, number);
    return this.fail();
  }

  private container(close: string, read: () => DataNode): DataNode {
    if (++this.depth > MAX_DEPTH) throw new Error(TOO_DEEP);
    this.pos++;
    this.skip();
    const node = read();
    if (this.text[this.pos] !== close) this.fail();
    this.pos++;
    this.depth--;
    return node;
  }

  /** 閉じ括弧の手前まで、カンマ区切りの要素を読む */
  private items(close: string, read: () => void): void {
    if (this.text[this.pos] === close) return;
    do {
      if (this.lenient && this.text[this.pos] === close) return;
      read();
    } while (this.accept(","));
  }

  private object(): DataNode {
    const children: DataChild[] = [];
    const segFor = keyNamer();
    this.items("}", () => {
      const key = this.string();
      this.skip();
      if (!this.accept(":")) this.fail();
      children.push({ label: key, seg: segFor(key), step: key, node: this.value() });
    });
    return containerNode("object", children);
  }

  private array(): DataNode {
    const children: DataChild[] = [];
    this.items("]", () => children.push(itemChild(children.length, this.value())));
    return containerNode("array", children);
  }
}

function parseJsonLines(text: string): DataRoot[] {
  const roots: DataRoot[] = [];
  text.replace(/^\uFEFF/, "").split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    roots.push({ label: `${i + 1} 行目`, node: new JsonParser(line, false, i + 1).parse() });
  });
  return roots;
}

// ── YAML ──

function parseYaml(text: string): DataRoot[] {
  if (text.length > MAX_YAML_CHARS) throw new Error("YAML が大きすぎるため、ツリーで表示できません");
  const docs = parseAllDocuments(text, { uniqueKeys: false, logLevel: "silent" });
  const roots: DataRoot[] = [];
  for (const doc of docs) {
    const error = doc.errors[0];
    if (error) {
      const line = error.linePos?.[0].line;
      throw new Error(`${line ? `${line} 行目を ` : ""}YAML として読み取れません`);
    }
    // コメントだけの文書
    if (doc.contents === null && docs.length === 1) return [];
    roots.push({ label: "", node: convertYaml(doc.contents, new Map()) });
  }
  if (roots.length > 1) roots.forEach((root, i) => (root.label = `文書 ${i + 1}`));
  return roots;
}

/** anchors は、ここまでに出てきた &name。同じ名前が付け直されたら、後の方が使われる */
function convertYaml(source: YamlNode | null, anchors: Map<string, DataNode>): DataNode {
  if (source === null) return scalarNode("null", "null", "null");
  if (isAlias(source)) {
    const target = anchors.get(source.source);
    const name = `*${source.source}`;
    const isValue = target !== undefined && target.scalar !== null;
    return {
      kind: "alias",
      display: isValue ? `${name} → ${target.display}` : name,
      scalar: target?.scalar ?? null,
      children: [],
      target,
    };
  }

  let node: DataNode;
  if (isMap(source) || isSeq(source)) {
    node = containerNode(isMap(source) ? "object" : "array", []);
    // 中から自分自身を指せるよう、子を読む前に登録する
    if (source.anchor) anchors.set(source.anchor, node);
    if (isMap(source)) {
      const segFor = keyNamer();
      for (const pair of source.items as Pair<YamlNode, YamlNode | null>[]) {
        node.children.push(convertPair(pair, segFor, anchors));
      }
    } else {
      source.items.forEach((item, i) => node.children.push(itemChild(i, convertYaml(item as YamlNode, anchors))));
    }
    node.display = containerNode(node.kind as "object" | "array", node.children).display;
  } else {
    node = convertScalar(source);
    if (source.anchor) anchors.set(source.anchor, node);
  }
  // CloudFormation の !Ref のような独自のタグは、値の意味を変えるので見せる
  if (source.tag?.startsWith("!")) node.display = `${source.tag} ${node.display}`;
  return node;
}

function convertScalar(source: YamlNode): DataNode {
  const value = isScalar(source) ? source.value : null;
  if (typeof value === "string") return stringNode(value);
  if (value === null || value === undefined) return scalarNode("null", "null", "null");
  // 0x1F や 1.50 を、書かれたとおりに見せる
  const written = (isScalar(source) && source.source) || String(value);
  return scalarNode(typeof value === "boolean" ? "boolean" : "number", written, written);
}

function convertPair(
  pair: Pair<YamlNode, YamlNode | null>,
  segFor: (key: string) => string,
  anchors: Map<string, DataNode>,
): DataChild {
  const key = yamlKey(pair.key);
  const node = convertYaml(pair.value ?? null, anchors);
  const isMerge = key === "<<" && isScalar(pair.key) && pair.key.type === "PLAIN" && node.scalar === null;
  if (isMerge) node.children.forEach((child) => node.kind === "array" && (child.step = null));
  return { label: key, seg: segFor(key), step: isMerge ? null : key, node };
}

function yamlKey(key: YamlNode | null): string {
  if (isScalar(key)) return typeof key.value === "string" ? key.value : (key.source || String(key.value));
  return key === null ? "null" : String(key);
}

// ── 表示する行 ──

const rootId = (index: number) => String(index);
const childId = (parent: string, child: DataChild) => `${parent}/${child.seg}`;
const childrenOf = (node: DataNode) => node.target?.children ?? node.children;

/** 開いている行だけを、上から順に並べる */
export function flattenTree(roots: DataRoot[], view: TreeView): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (row: Omit<TreeRow, "expandable" | "open">) => {
    const children = childrenOf(row.node);
    const expandable = children.length > 0;
    // エイリアスは同じ中身の繰り返しで、自分自身を指すこともあるため、選んだときだけ開く
    const openByDefault = row.node.kind !== "alias" && row.depth < view.defaultDepth;
    const open = expandable && (view.overrides[row.id] ?? openByDefault);
    const added: TreeRow = { ...row, expandable, open };
    rows.push(added);
    if (!open) return;
    for (const child of children) {
      add({
        id: childId(row.id, child),
        label: child.label,
        step: child.step,
        node: child.node,
        depth: row.depth + 1,
        parent: added,
      });
    }
  };
  roots.forEach((root, i) => add({ id: rootId(i), label: root.label, step: null, node: root.node, depth: 0, parent: null }));
  return rows;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 行の場所を jq の書き方で返す (.items[0].id など) */
export function jqPath(row: TreeRow): string {
  const steps: Array<string | number> = [];
  for (let r: TreeRow | null = row; r; r = r.parent) if (r.step !== null) steps.unshift(r.step);
  const path = steps
    .map((step) => {
      if (typeof step === "number") return `[${step}]`;
      return IDENTIFIER.test(step) ? `.${step}` : `[${JSON.stringify(step)}]`;
    })
    .join("");
  return path.startsWith(".") ? path : `.${path}`;
}

/** 閉じている行も含めて、キーか値に当てはまる行を上から順に返す */
export function searchTree(roots: DataRoot[], query: string, options: SearchOptions): TreeMatch[] {
  const regex = buildRegex(query, options);
  if (!regex) return [];
  const hit = (text: string) => {
    regex.lastIndex = 0;
    const found = regex.exec(text);
    return found !== null && found[0] !== "";
  };
  const matches: TreeMatch[] = [];
  const visit = (id: string, key: string | null, node: DataNode, ancestors: string[]) => {
    if (matches.length >= MAX_TREE_MATCHES) return;
    const isContainer = node.kind === "object" || node.kind === "array";
    if ((key !== null && hit(key)) || (!isContainer && hit(node.display))) matches.push({ id, ancestors });
    if (node.children.length === 0) return;
    const path = [...ancestors, id];
    const isArray = node.kind === "array";
    for (const child of node.children) visit(childId(id, child), isArray ? null : child.label, child.node, path);
  };
  roots.forEach((root, i) => visit(rootId(i), null, root.node, []));
  return matches;
}
