import { describe, it, expect } from "vitest";
import { getHighlighter } from "../highlighter";

describe("folio テーマ", () => {
  it("JSON のキー・文字列・数値・真偽値が別々の色になる", async () => {
    const hl = await getHighlighter();
    const html = hl.codeToHtml('{"a": "x", "n": 1, "b": true}', { lang: "json", theme: "folio-dark" });
    const colors = new Set(Array.from(html.matchAll(/color:(#[0-9A-Fa-f]{6})/g), (m) => m[1].toLowerCase()));
    for (const c of ["#fbbf24", "#86efac", "#93c5fd", "#c4b5fd"]) expect(colors.has(c)).toBe(true);
  });
});
