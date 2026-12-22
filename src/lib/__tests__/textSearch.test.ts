import { describe, expect, it } from "vitest";
import { markTextMatches } from "../textSearch";
import { clearSearchMarks } from "../searchHighlight";

const plain = { useRegex: false, caseSensitive: false };

function body(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("markTextMatches", () => {
  it("色付けで分かれた文字をまたぐ一致にも目印を付け、消すと元に戻る", () => {
    const html = '<span class="line"><i>"na</i><b>me"</b>: 1</span>\n<span class="line">name</span>';
    const el = body(html);
    const matches = markTextMatches(el, 'name": 1', plain);
    expect(matches.map((m) => m.line)).toEqual([0]);
    expect(matches[0].marks.map((m) => m.textContent)).toEqual(["na", 'me"', ": 1"]);
    clearSearchMarks(el);
    expect(el.innerHTML).toBe(html);
  });

  it("1 行に複数ある一致を順に返す", () => {
    const el = body('<span class="line">aXbxc</span>\n<span class="line">x</span>');
    const matches = markTextMatches(el, "x", plain);
    expect(matches.map((m) => [m.line, m.marks[0].textContent])).toEqual([[0, "X"], [0, "x"], [1, "x"]]);
    expect(el.textContent).toBe("aXbxc\nx");
  });

  it("空の一致や誤った正規表現では目印を付けない", () => {
    const el = body('<span class="line">abc</span>');
    expect(markTextMatches(el, "z*", { ...plain, useRegex: true })).toEqual([]);
    expect(markTextMatches(el, "(", { ...plain, useRegex: true })).toEqual([]);
  });
});
