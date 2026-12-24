import { describe, expect, it } from "vitest";
import { toTsv } from "../cellCopy";
import { fitColumnWidth, initialColumnLayout } from "../columnWidth";

describe("initialColumnLayout", () => {
  const long = "オーガニックコットン長袖Tシャツ ".repeat(5);

  it("中身に合わせた幅にし、長い文章の列は上限で止める", () => {
    const { widths } = initialColumnLayout(["数", "商品名", "備考"], [["1", "オーガニックコットン長袖Tシャツ", long]]);
    expect(widths[0]).toBeLessThan(80);
    expect(widths[1]).toBeGreaterThan(160);
    expect(widths[2]).toBe(320);
    expect(fitColumnWidth("備考", [[long]], 0)).toBeGreaterThan(320);
  });

  it("数値の列だけを右に寄せ、先頭にゼロが付く番号と日付は寄せない", () => {
    const { numeric } = initialColumnLayout(
      ["金額", "番号", "日付", "名前"],
      [["1,200", "0001", "2026-12-01", "a"], ["", "0002", "2026-12-02", "b"], ["-3.5", "0003", "", "4"]]
    );
    expect(numeric).toEqual([true, false, false, false]);
  });
});

describe("toTsv", () => {
  it("タブ、改行、引用符を含むセルだけを引用符で囲む", () => {
    expect(toTsv([["a", 'b"c'], ["1\n2", ""]])).toBe('a\t"b""c"\n"1\n2"\t');
  });
});
