import { describe, it, expect } from "vitest";
import {
  flattenTree,
  isTreePath,
  jqPath,
  parseTree,
  searchTree,
  type TreeRow,
  type TreeView,
} from "../dataTree";

const ALL: TreeView = { defaultDepth: Infinity, overrides: {} };

const rowsOf = (file: string, text: string, view: TreeView = ALL): TreeRow[] => flattenTree(parseTree(file, text), view);
/** 「jq の書き方の場所 = 表示する値」の一覧 */
const dump = (file: string, text: string, view?: TreeView) =>
  rowsOf(file, text, view).map((r) => `${jqPath(r)} = ${r.node.display}`);

describe("isTreePath", () => {
  it("JSON と YAML の仲間だけを対象にする", () => {
    for (const f of ["a.json", "a.jsonc", "a.jsonl", "a.ndjson", "a.yaml", "A.YML"]) expect(isTreePath(f)).toBe(true);
    for (const f of ["a.json5", "a.toml", "a.txt", "yaml"]) expect(isTreePath(f)).toBe(false);
  });
});

describe("JSON", () => {
  it("入れ子の値の場所を jq の書き方で表す", () => {
    expect(dump("a.json", '{"items":[{"id":1,"ok":true}],"n":null}')).toEqual([
      ". = 2 項目",
      ".items = 1 件",
      ".items[0] = 2 項目",
      ".items[0].id = 1",
      ".items[0].ok = true",
      ".n = null",
    ]);
  });

  it("識別子にできないキーは引用符で囲む", () => {
    const paths = rowsOf("a.json", '{"a-b":{"x y":1,"1st":2,"日本":3,"q\\"\\\\":4,"":5},"_ok1":6}').map(jqPath);
    expect(paths).toEqual([
      ".", '.["a-b"]', '.["a-b"]["x y"]', '.["a-b"]["1st"]', '.["a-b"]["日本"]', '.["a-b"]["q\\"\\\\"]', '.["a-b"][""]', "._ok1",
    ]);
  });

  it("最上位が配列でも jq で使える形になる", () => {
    expect(dump("a.json", "[[1]]")).toEqual([". = 1 件", ".[0] = 1 件", ".[0][0] = 1"]);
  });

  it("大きな整数や小数の書き方、キーの順番を変えない", () => {
    expect(dump("a.json", '{"b":12345678901234567890,"2":1.0,"1":1e3}').slice(1)).toEqual([
      ".b = 12345678901234567890", '.["2"] = 1.0', '.["1"] = 1e3',
    ]);
  });

  it("文字列は引用符つきで 1 行に表示し、コピー用には元の文字を持つ", () => {
    const row = rowsOf("a.json", '"a\\n\\u3042\\/"')[0];
    expect(row.node.display).toBe('"a\\nあ/"');
    expect(row.node.scalar).toBe("a\nあ/");
  });

  it("空の入れ物は開けない", () => {
    expect(rowsOf("a.json", '{"a":[],"b":{}}').map((r) => r.expandable)).toEqual([true, false, false]);
  });

  it("jsonc のコメントと末尾のカンマを読み飛ばす", () => {
    expect(dump("a.jsonc", '// c\n{"a": 1, /* x */ "u": "http://x",}').slice(1)).toEqual([".a = 1", '.u = "http://x"']);
  });

  it("json ではコメントと末尾のカンマをエラーにする", () => {
    expect(() => parseTree("a.json", '{"a":1,}')).toThrow(/1 行目/);
    expect(() => parseTree("a.json", "{}//")).toThrow(/1 行目/);
  });

  it("壊れた JSON は行番号つきのエラーにする", () => {
    expect(() => parseTree("a.json", '{\n"a": 1\n"b": 2}')).toThrow(/3 行目/);
    for (const bad of ["", "{", "[1", '"a', "01", "tru", "1 2", '{"a"}', '"\\x"', '"a\nb"', "-", "1."]) {
      expect(() => parseTree("a.json", bad), bad).toThrow(/行目/);
    }
  });

  it("深すぎる入れ子は落ちずにエラーにする", () => {
    expect(() => parseTree("a.json", "[".repeat(200_000))).toThrow(/深すぎ/);
  });

  it("jsonl は 1 行ごとに分け、場所は行の中で数える", () => {
    const rows = rowsOf("a.jsonl", '{"id":1}\n\n{"id":2}\n');
    expect(rows.map((r) => [r.label, jqPath(r), r.node.display])).toEqual([
      ["1 行目", ".", "1 項目"], ["id", ".id", "1"], ["3 行目", ".", "1 項目"], ["id", ".id", "2"],
    ]);
  });
});

describe("YAML", () => {
  it("値の種類を見分け、引用符の要らない文字列も文字列として出す", () => {
    expect(dump("a.yaml", 'a: hello\nb: 0x1F\nc: "12"\nd: true\ne:\nf: [x, 1.50]\n')).toEqual([
      ". = 6 項目", '.a = "hello"', ".b = 0x1F", '.c = "12"', ".d = true", ".e = null", ".f = 2 件", '.f[0] = "x"', ".f[1] = 1.50",
    ]);
  });

  it("文字列でないキーも、jq で使えるよう文字列にする", () => {
    expect(rowsOf("a.yml", "1: a\ntrue: b\n").map(jqPath)).toEqual([".", '.["1"]', ".true"]);
  });

  it("複数の文書は分けて並べる", () => {
    expect(rowsOf("a.yaml", "a: 1\n---\na: 2\n").map((r) => [r.label, jqPath(r)])).toEqual([
      ["文書 1", "."], ["a", ".a"], ["文書 2", "."], ["a", ".a"],
    ]);
  });

  it("エイリアスは閉じておき、開くと参照先の中身を出す", () => {
    const text = "base: &b\n  x: 1\nuse: *b\n";
    expect(dump("a.yaml", text)).toEqual([". = 2 項目", ".base = 1 項目", ".base.x = 1", ".use = *b"]);
    const use = rowsOf("a.yaml", text).slice(-1)[0];
    expect(dump("a.yaml", text, { ...ALL, overrides: { [use.id]: true } }).slice(-1)[0]).toBe(".use.x = 1");
  });

  it("<< で取り込んだ値の場所は、取り込み先のキーになる", () => {
    const text = "base: &b\n  x: 1\nuse:\n  <<: *b\n";
    const merge = rowsOf("a.yaml", text).slice(-1)[0];
    const opened = rowsOf("a.yaml", text, { ...ALL, overrides: { [merge.id]: true } });
    expect(opened.slice(-2).map((r) => [r.label, jqPath(r)])).toEqual([["<<", ".use"], ["x", ".use.x"]]);
  });

  it("自分自身を指すエイリアスがあっても、すべて開ける", () => {
    expect(dump("a.yaml", "a: &a\n  self: *a\n")).toEqual([". = 1 項目", ".a = 1 項目", ".a.self = *a"]);
  });

  it("壊れた YAML は行番号つきのエラーにする", () => {
    expect(() => parseTree("a.yaml", "a: 1\nb: [1\n")).toThrow(/行目/);
  });

  it("大きすぎる YAML は、画面が固まる前に断る", () => {
    expect(() => parseTree("a.yaml", "a: 1\n".repeat(300_000))).toThrow(/大きすぎ/);
  });

  it("独自のタグを値の前に出す", () => {
    expect(dump("a.yaml", "a: !Ref Foo\n")[1]).toBe('.a = !Ref "Foo"');
  });

  it("中身が無ければエラーにする", () => {
    expect(() => parseTree("a.yaml", "# only comment\n")).toThrow(/データがありません/);
  });
});

describe("開閉", () => {
  const text = '{"a":{"b":{"c":1}}}';
  it("深さの既定値より浅いところだけ開き、個別の開閉を優先する", () => {
    expect(rowsOf("a.json", text, { defaultDepth: 1, overrides: {} }).map((r) => r.label)).toEqual(["", "a"]);
    const a = rowsOf("a.json", text, { defaultDepth: 1, overrides: {} })[1];
    expect(rowsOf("a.json", text, { defaultDepth: 1, overrides: { [a.id]: true } })).toHaveLength(3);
    expect(rowsOf("a.json", text, { ...ALL, overrides: { [a.id]: false } })).toHaveLength(2);
  });

  it("同じキーが 2 回出ても、別の行として開閉する", () => {
    const ids = rowsOf("a.json", '{"a":[1],"a":[2]}').map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("searchTree", () => {
  const plain = { useRegex: false, caseSensitive: false };
  it("閉じている中も含めて、キーと値から上から順に探す", () => {
    const roots = parseTree("a.json", '{"user":{"name":"Bob"},"list":["bob"],"bob":1}');
    const hits = searchTree(roots, "bob", plain);
    const byId = new Map(flattenTree(roots, ALL).map((r) => [r.id, jqPath(r)]));
    expect(hits.map((h) => byId.get(h.id))).toEqual([".user.name", ".list[0]", ".bob"]);
    expect(hits[0].ancestors.map((id) => byId.get(id))).toEqual([".", ".user"]);
    expect(searchTree(roots, "bob", { ...plain, caseSensitive: true })).toHaveLength(2);
  });

  it("件数の表示や空の一致には当てない", () => {
    const roots = parseTree("a.json", '{"a":[1]}');
    expect(searchTree(roots, "件", plain)).toEqual([]);
    expect(searchTree(roots, "x*", { ...plain, useRegex: true })).toEqual([]);
    expect(searchTree(roots, "[", { ...plain, useRegex: true })).toEqual([]);
  });
});
