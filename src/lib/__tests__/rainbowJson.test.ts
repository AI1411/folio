import { describe, it, expect } from "vitest";
import { getHighlighter } from "../highlighter";
import { rainbowTransformer, RAINBOW_DARK } from "../rainbowJson";

async function colorsOf(json: string) {
  const hl = await getHighlighter();
  const html = hl.codeToHtml(json, { lang: "json", theme: "folio-dark", transformers: [rainbowTransformer(true)] });
  return Array.from(html.matchAll(/<span style="color:(#[0-9A-Fa-f]{6})[^"]*">([^<]*)<\/span>/g), (m) => [m[2], m[1].toLowerCase()]);
}

describe("rainbowJson", () => {
  it("括弧とキーが深さごとに違う色になり、対応する括弧は同じ色", async () => {
    const t = await colorsOf('{\n  "a": {\n    "b": [1]\n  }\n}');
    const colorOf = (text: string, nth = 0) => t.filter(([c]) => c === text)[nth][1];
    const keyColor = (name: string) => t.find(([c]) => c === name)![1];
    const [c0, c1, c2] = RAINBOW_DARK;
    expect(colorOf("{", 0)).toBe(c0);
    expect(colorOf("}", 1)).toBe(c0); // 最後の } が外側
    expect(keyColor("a")).toBe(c0); // キーは入っている括弧と同じ色
    expect(colorOf("{", 1)).toBe(c1);
    expect(keyColor("b")).toBe(c1);
    expect(colorOf("[")).toBe(c2);
    expect(c2).not.toBe(c1);
  });

  it("文字列の中の括弧は深さに数えない", async () => {
    const t = await colorsOf('{"a": "x{[", "b": 1}');
    const keyB = t.find(([c]) => c === "b")!;
    expect(keyB[1]).toBe(RAINBOW_DARK[0]);
  });

  it("表示する文字は元のまま", async () => {
    const src = '{"a": [1, {"b": "c"}], "d": null}';
    const t = await colorsOf(src);
    expect(t.map(([c]) => c).join("")).toBe(src);
  });
});
