import { useCallback, useMemo } from "react";
import type { ChangeKind, TableDiff } from "../../types";
import { SqlResultTable } from "../sql/SqlResultTable";

const LABEL: Record<ChangeKind, string> = { same: "", changed: "変更", added: "追加", removed: "削除" };
const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
const STYLE: Record<"changed" | "added" | "removed", React.CSSProperties> = {
  changed: { backgroundColor: tint("var(--warn)", 26) },
  added: { backgroundColor: tint("var(--unread)", 18) },
  removed: { backgroundColor: tint("var(--danger)", 14), textDecoration: "line-through" },
};
const NO_STYLE: React.CSSProperties = {};

/** 変わった行だけの表。変わったセルは「前 → 後」と書いて色を付ける */
export function DiffTable({ table }: { table: TableDiff }) {
  const result = useMemo(
    () => ({
      columns: ["違い", ...table.columns.map(({ name, change }) => (change === "same" ? name : `${name}（${LABEL[change]}）`))],
      rows: table.rows.map(({ change, cells }) => [
        LABEL[change],
        ...cells.map(({ value, before }) =>
          before === undefined ? value : `${before || "(空)"} → ${value || "(空)"}`
        ),
      ]),
      truncated: false,
      elapsed_ms: 0,
    }),
    [table]
  );
  const numbers = useMemo(() => table.rows.map((row) => row.number), [table.rows]);

  const styleOf = useCallback(
    (row: number, col: number): React.CSSProperties => {
      const { change, cells } = table.rows[row] ?? {};
      if (change === "added" || change === "removed") return STYLE[change];
      if (col > 0 && cells?.[col - 1]?.before !== undefined) return STYLE.changed;
      const column = table.columns[col - 1]?.change;
      return column === "added" || column === "removed" ? STYLE[column] : NO_STYLE;
    },
    [table]
  );

  return <SqlResultTable result={result} name="diff" rowNumbers={numbers} styleOf={styleOf} />;
}
