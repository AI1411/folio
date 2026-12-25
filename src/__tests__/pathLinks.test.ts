import { describe, expect, it } from "vitest";
import { findPathLinks } from "../lib/pathLinks";

const files = (text: string) =>
  findPathLinks(text).map(({ target }) => (target.kind === "file" ? [target.path, target.line] : [target.url]));

describe("本文に書かれたパス", () => {
  it.each<[string, (string | number | null)[][]]>([
    ["  --> src/main.rs:12:5", [["src/main.rs", 11]]],
    ["src/app.ts(12,3): error TS2322", [["src/app.ts", 11]]],
    ["    at handler (/app/src/a-b.js:3:14)", [["/app/src/a-b.js", 2]]],
    ["    at async file:///work/x.mjs:9:1", [["/work/x.mjs", 8]]],
    ["at f (webpack:///./src/App.tsx?:4)", [["./src/App.tsx", null]]],
    ['  File "/srv/my app/main.py", line 7, in <module>', [["/srv/my app/main.py", 6]]],
    ["\tat com.example.Foo.bar(Foo.java:42)", [["Foo.java", 41]]],
    ["main.go:34 +0x1d", [["main.go", 33]]],
    ["app/(shop)/items/[id]/page.tsx:8", [["app/(shop)/items/[id]/page.tsx", 7]]],
    ["[src/a.ts:3] ok", [["src/a.ts", 2]]],
    ["設定は「docs/設計.md」と config.yaml を見る。", [["docs/設計.md", null], ["config.yaml", null]]],
    ["docs/a.md#L10", [["docs/a.md", 9]]],
    ["C:\\work\\a.ts:3", [["C:\\work\\a.ts", 2]]],
    ["+++ b/src/x.rs", [["b/src/x.rs", null]]],
    ["2026-12-25 10:00:01.123 v1.2.3 took 3.5s, e.g. foo.bar and obj.method()", []],
  ])("%s", (text, expected) => {
    expect(files(text)).toEqual(expected);
  });

  it("URL は、後ろの句読点や括弧を除いて読む", () => {
    expect(files("(see https://example.com/a_(b)?x=1#L2).")).toEqual([["https://example.com/a_(b)?x=1#L2"]]);
    expect(files("詳細は https://example.com/a、または http://localhost:3000/x.js:1")).toEqual([
      ["https://example.com/a"],
      ["http://localhost:3000/x.js:1"],
    ]);
  });

  it("とても長い行でも止まらない", () => {
    const started = performance.now();
    findPathLinks(`${"a".repeat(2000)} ${"a/".repeat(1000)} ${"a.b".repeat(600)}!`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
