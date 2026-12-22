import { describe, expect, it } from "vitest";
import { findMarkForLine } from "../searchJump";
import { highlightTextNodes } from "../searchHighlight";

const options = { useRegex: false, caseSensitive: false };

function find(html: string, source: string, line: number, query: string): string | null {
  const root = document.createElement("div");
  root.innerHTML = html;
  const marks = highlightTextNodes(root, query, options);
  const index = findMarkForLine(marks, root, source, line, query, options);
  if (index < 0) return null;
  marks[index].id = "found";
  return root.innerHTML.replace(/<mark data-search-match="true">(.*?)<\/mark>/g, "$1");
}

describe("findMarkForLine", () => {
  it("強調などの記号があっても、前後の文字から該当箇所を選ぶ", () => {
    const html = "<ul><li><strong>東京</strong> の会議 A</li><li><strong>東京</strong> の会議 B</li></ul>";
    expect(find(html, "- **東京** の会議 A\n- **東京** の会議 B", 1, "東京")).toMatch(/A<\/li>.*id="found"/);
  });

  it("同じ内容の行が並ぶときは、上からの順番で選ぶ", () => {
    const html = "<ul><li>TODO</li><li>TODO</li><li>TODO</li></ul>";
    const found = find(html, "- TODO\n- TODO\n- TODO", 1, "TODO");
    expect(found?.split("<li>").findIndex((s) => s.includes("found"))).toBe(2);
  });

  it("リンク先の URL など、プレビューに出ない箇所は見つからない扱いにする", () => {
    const html = '<p><a href="https://example.com/">地図</a></p><p>example です</p>';
    expect(find(html, "[地図](https://example.com/)\n\nexample です", 0, "example")).toBeNull();
  });
});
