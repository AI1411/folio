import type { ContextMenuItem } from "../components/ContextMenu";
import type { FilterCondition } from "../types";

/** 比べる値の要る条件か */
export const needsValue = (type: FilterCondition["filter_type"]) => type !== "empty" && type !== "not_empty";

const isColumn = (a: FilterCondition, b: FilterCondition) =>
  a.column_index !== undefined && b.column_index !== undefined
    ? a.column_index === b.column_index
    : a.column === b.column;

const isSame = (a: FilterCondition, b: FilterCondition) =>
  isColumn(a, b) && a.filter_type === b.filter_type && a.value === b.value;

/** edited の条件を next に置き換える。edited が無ければ足す。同じ条件は重ねない */
export function putFilter(
  filters: FilterCondition[],
  next: FilterCondition,
  edited: FilterCondition | null
): FilterCondition[] {
  const kept = filters.filter((f) => f !== edited && !isSame(f, next));
  const at = edited ? filters.indexOf(edited) : -1;
  return at < 0 ? [...kept, next] : [...kept.slice(0, at), next, ...kept.slice(at)];
}

const MAX_LABEL_CHARS = 24;

/**
 * セルを右クリックしたときの、その値での絞り込み。
 * 「だけ」は同じ列の条件と入れ替え、「除く」は今の条件に重ねる
 */
export function cellFilterItems(
  cell: { column: string; columnIndex: number; value: string },
  filters: FilterCondition[],
  onChange: (filters: FilterCondition[]) => void
): ContextMenuItem[] {
  const { column, columnIndex, value } = cell;
  const blank = value.trim() === "";
  const line = value.replace(/\s+/g, " ").trim();
  const label = blank ? "空欄" : `「${line.length > MAX_LABEL_CHARS ? `${line.slice(0, MAX_LABEL_CHARS)}…` : line}」`;
  const condition = (filter_type: FilterCondition["filter_type"]): FilterCondition => ({
    column,
    column_index: columnIndex,
    filter_type,
    value: blank ? "" : value,
  });
  const only = condition(blank ? "empty" : "exact");
  const except = condition(blank ? "not_empty" : "not_equal");
  return [
    {
      label: `${label}の行だけを表示`,
      onClick: () => onChange([...filters.filter((f) => !isColumn(f, only)), only]),
    },
    { label: `${label}の行を除く`, onClick: () => onChange(putFilter(filters, except, null)) },
  ];
}
