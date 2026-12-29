import { describe, expect, it } from "vitest";
import type { FilterCondition } from "../../types";
import { cellFilterItems, putFilter } from "../cellFilter";

const filter = (column_index: number, filter_type: FilterCondition["filter_type"], value: string): FilterCondition => ({
  column: "city",
  column_index,
  filter_type,
  value,
});

function choose(value: string, index: number, filters: FilterCondition[]) {
  let changed: FilterCondition[] = [];
  const items = cellFilterItems({ column: "city", columnIndex: 0, value }, filters, (next) => (changed = next));
  items[index].onClick();
  return { label: items[index].label, changed };
}

describe("cellFilterItems", () => {
  // 名前の同じ別の列
  const other = filter(1, "contains", "x");

  it("「だけ」は同じ列の条件と入れ替え、「除く」は重ねる", () => {
    const before = [filter(0, "not_equal", "大阪"), other];
    expect(choose("東京", 0, before)).toEqual({ label: "「東京」の行だけを表示", changed: [other, filter(0, "exact", "東京")] });
    expect(choose("東京", 1, before).changed).toEqual([...before, filter(0, "not_equal", "東京")]);
    expect(choose("大阪", 1, before).changed).toEqual([other, filter(0, "not_equal", "大阪")]);
  });

  it("空白だけのセルは空欄として扱い、長い値は短く見せる", () => {
    expect(choose(" ", 0, [])).toEqual({ label: "空欄の行だけを表示", changed: [filter(0, "empty", "")] });
    expect(choose("", 1, []).changed).toEqual([filter(0, "not_empty", "")]);
    const long = "あ".repeat(30);
    expect(choose(long, 0, [])).toEqual({ label: `「${"あ".repeat(24)}…」の行だけを表示`, changed: [filter(0, "exact", long)] });
  });

  it("putFilter は、編集した条件を元の位置に置く", () => {
    const [a, b] = [filter(0, "gt", "1"), filter(0, "lt", "9")];
    expect(putFilter([a, b], filter(0, "gt", "2"), a)).toEqual([filter(0, "gt", "2"), b]);
  });
});
