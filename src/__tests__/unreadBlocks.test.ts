import { describe, expect, it } from "vitest";
import { adoptLineMarkers, blocksByLine, linesOf } from "../lib/unreadBlocks";

const mark = (lines: string) => `<span data-lines="${lines}"></span>`;

function render(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  adoptLineMarkers(root);
  return root;
}

describe("プレビューの要素と行の対応", () => {
  it("目印を段落、表の行、コードブロックの属性に移す", () => {
    const root = render(
      `<p>${mark("0-1")}a</p>\n${mark("2-5")}\n<pre><code>x</code></pre>\n` +
        `<table><tbody><tr><td>${mark("6-7")}1</td><td>2</td></tr></tbody></table>`
    );
    expect(root.querySelectorAll("span")).toHaveLength(0);
    const found = Array.from(root.querySelectorAll("[data-lines]")).map((el) => [el.tagName, linesOf(el)]);
    expect(found).toEqual([["P", [0, 1]], ["PRE", [2, 5]], ["TR", [6, 7]]]);
  });

  it("コメントのように表示されない所の目印は、次の段落の行を変えない", () => {
    const root = render(`${mark("0-1")}\n<p>${mark("2-3")}a</p>`);
    expect(linesOf(root.querySelector("p")!)).toEqual([2, 3]);
  });

  it("コードブロックだけの箇条書きでは、両方に範囲を付ける", () => {
    const root = render(`<ul><li>${mark("0-3")}${mark("0-3")}\n<pre>x</pre></li></ul>`);
    expect(Array.from(root.querySelectorAll("[data-lines]")).map((e) => e.tagName)).toEqual(["LI", "PRE"]);
  });

  it("入れ子では内側の要素、表示されない行では次の要素を選ぶ", () => {
    const root = render(
      `<ul><li id="a">${mark("2-5")}一<ul><li id="b">${mark("3-4")}二</li></ul></li></ul><p id="c">${mark("6-7")}三</p>`
    );
    expect(blocksByLine(root, 9).map((el) => el.id)).toEqual(["a", "a", "a", "b", "a", "c", "c", "c", "c"]);
    expect(blocksByLine(render("<div></div>"), 3)).toEqual([]);
  });
});
