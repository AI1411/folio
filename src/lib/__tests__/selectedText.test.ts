import { afterEach, describe, expect, it } from "vitest";
import { asQuery, selectedText } from "../selectedText";

function select(html: string) {
  document.body.innerHTML = html;
  window.getSelection()!.selectAllChildren(document.body.firstElementChild!);
}
afterEach(() => (document.body.innerHTML = ""));

describe("selectedText", () => {
  it("選んだ 1 行の文字を、前後の空白を除いて返す", () => {
    select("<p> ORD-1042 </p>");
    expect(selectedText()).toBe("ORD-1042");
  });

  it("複数の行や長い文章、入力欄の中の選択は使わない", () => {
    select("<pre>a\nb</pre>");
    expect(selectedText()).toBeNull();
    select(`<p>${"a".repeat(201)}</p>`);
    expect(selectedText()).toBeNull();
    select("<p>本文</p>");
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    expect(selectedText()).toBeNull();
  });

  it("編集中のソースで選んだ文字を返す", () => {
    document.body.innerHTML = "<textarea>foo bar</textarea>";
    const area = document.querySelector("textarea")!;
    area.focus();
    area.setSelectionRange(4, 7);
    expect(selectedText()).toBe("bar");
  });

  it("正規表現の検索中は、記号をそのまま探せるようにする", () => {
    expect(asQuery("f(x)[0]", true)).toBe("f\\(x\\)\\[0\\]");
    expect(asQuery("f(x)", false)).toBe("f(x)");
  });
});
