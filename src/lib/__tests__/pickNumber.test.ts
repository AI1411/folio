import { afterEach, describe, expect, it } from "vitest";
import { numberIn, pickNumber } from "../pickNumber";

const found = (text: string, part: string) => {
  const start = text.indexOf(part);
  const hit = numberIn(text, start, start + part.length);
  return hit && text.slice(hit.start, hit.end).trim();
};

describe("numberIn", () => {
  it("一部だけを選んでも、符号と単位まで広げる", () => {
    expect(found("売上は 1,284 万円だった", "284")).toBe("1,284 万円");
    expect(found("総額1億2,345万円。", "2,345")).toBe("1億2,345万円");
    expect(found("前年差は▲500件", "500")).toBe("▲500件");
    expect(found("revenue of $3.4M in", "3.4")).toBe("$3.4M");
    expect(found("total was 1,234 many", "1,234")).toBe("1,234");
    expect(found("比率は12.3％です", "12")).toBe("12.3％");
  });

  it("日付や、2 つ以上の数字は選ばない", () => {
    expect(found("2026年11月の", "11")).toBeNull();
    expect(found("10件と20件", "10件と20件")).toBeNull();
    expect(found("数字なし", "数字")).toBeNull();
  });

  it("クリックした位置の数字を選ぶ", () => {
    expect(numberIn("計 120 円、", 4, 4)).toEqual({ start: 1, end: 7 });
    expect(numberIn("計 120 円、残り", 9, 9)).toBeNull();
  });
});

describe("pickNumber", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  const pick = (html: string, selector: string) => {
    document.body.innerHTML = html;
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(selector)!);
    return pickNumber(range);
  };

  it("直前の見出しと、前後の文を添える", () => {
    const picked = pick(
      `<div class="markdown-body"><h2>10月</h2><p>x</p><h2>11月の実績</h2><p>東京は<b>1,284</b> 万円、大阪は 5</p><h2>12月</h2></div>`,
      "b"
    );
    expect(picked?.text).toBe("1,284 万円");
    expect(picked?.before).toBe("11月の実績\n東京は");
    expect(picked?.after).toBe("、大阪は 5");
  });

  it("表の中では、列と行の見出しを添える", () => {
    const picked = pick(
      `<div class="markdown-body"><table><tr><th>店舗</th><th>10月</th><th>11月</th></tr>
       <tr><td>東京</td><td>100</td><td id="t">8,410</td></tr></table></div>`,
      "#t"
    );
    expect(picked).toEqual({ text: "8,410", before: "11月、東京", after: "" });
  });

  it("PDF では、分かれた文字のかたまりをつないで読む", () => {
    const picked = pick(
      `<div class="textLayer"><span>11</span><span>月の売上は</span><br><span id="n">1,2</span><span>84 \u2f08</span></div>`,
      "#n"
    );
    expect(picked).toEqual({ text: "1,284 人", before: "11月の売上は", after: "" });
  });
});
