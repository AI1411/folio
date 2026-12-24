import { describe, expect, it } from "vitest";
import type { Tab } from "../../stores/tabStore";
import { readTextFlow } from "../textFlow";
import { findInPages } from "../traceSearch";
import { allMarks, placeCell, placeRanges, valueAtPoint } from "../traceView";

const tab = (format: Tab["format"]): Tab => ({
  id: "t", title: "a", filePath: "/a", format, isDirty: false, reloadCount: 0,
});

function dom(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("光らせる範囲", () => {
  it("色付けで分かれた値を 1 つとして扱い、隣のセルの文字とはつなげない", () => {
    const root = dom(
      '<div data-trace="text"><p><b>ORD</b>-<i>1042</i></p><table><tbody><tr><td>ORD-1042</td><td>7</td></tr></tbody></table></div>'
    );
    expect(allMarks(root, "ORD-1042").ranges.map(String)).toEqual(["ORD-1042", "ORD-1042"]);
  });

  it("PDF の行末は改行として読み、次の行とつなげない", () => {
    const root = dom('<div data-trace="text"><span>ORD-1042</span><br><span>99</span></div>');
    expect(readTextFlow(root.firstChild!).text).toBe("ORD-1042\n99\n");
    expect(allMarks(root, "ORD-1042").ranges).toHaveLength(1);
  });

  it("セル、行、PDF のページ内の順番から、指している箇所を選ぶ", () => {
    const cells = dom('<div data-trace="cell" data-trace-pos="4:0">C-12</div><div data-trace="cell" data-trace-pos="5:0">C-12</div>');
    const place = { kind: "cell", row: 5, col: 0, column: "", sheet: null } as const;
    expect(placeCell(cells, tab("csv"), place)).toBe(cells.lastChild);
    expect(allMarks(cells, "C-12")).toEqual({ ranges: [], cells: Array.from(cells.children) });

    const lines = dom('<div data-trace="text" data-trace-lines="true"><span class="line">C-12</span>\n<span class="line">x C-12</span></div>');
    const line = placeRanges(lines, tab("text"), { kind: "line", line: 1 }, "C-12");
    expect(line.map((r) => r.startOffset)).toEqual([2]);

    const page = dom('<div data-pdf-page="2"><div data-trace="text"><span>C-12</span><span> C-12</span></div></div>');
    const found = placeRanges(page, tab("pdf"), { kind: "page", pageIndex: 2, matchIndexOnPage: 1 }, "C-12");
    expect(found.map((r) => r.startOffset)).toEqual([1]);
  });
});

describe("valueAtPoint", () => {
  it("値が 1 つのセルは、どこを押しても選べる", () => {
    const root = dom('<div data-trace="cell" data-trace-pos="3:1">備考 ORD-1042</div>');
    expect(valueAtPoint(root.firstElementChild!, 0, 0, tab("csv"))).toEqual({
      value: "ORD-1042",
      place: { kind: "cell", row: 3, col: 1, column: "", sheet: null },
    });
  });

  it("ID のないセルや、本文の余白では何も選ばない", () => {
    const root = dom('<div data-trace="cell">東京</div><div data-trace="text"><p>ORD-1042</p></div>');
    expect(valueAtPoint(root.children[0], 0, 0, tab("csv"))).toBeNull();
    expect(valueAtPoint(root.children[1], 0, 0, tab("markdown"))).toBeNull();
  });
});

it("PDF はページごとに出てきた順で数える", () => {
  expect(findInPages(["C-12 C-123", "", "C-12\nC-12"], "C-12").places).toEqual([
    { kind: "page", pageIndex: 0, matchIndexOnPage: 0 },
    { kind: "page", pageIndex: 2, matchIndexOnPage: 0 },
    { kind: "page", pageIndex: 2, matchIndexOnPage: 1 },
  ]);
});
