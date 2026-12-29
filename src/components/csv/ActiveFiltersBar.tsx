import { exportCsv } from "../../lib/exportCsv";
import { needsValue } from "../../lib/cellFilter";
import type { FilterCondition } from "../../types";

const FILTER_TYPE_LABELS: Record<FilterCondition["filter_type"], string> = {
  exact: "=",
  not_equal: "≠",
  empty: "空欄",
  not_empty: "空欄以外",
  contains: "含む",
  starts_with: "前方",
  regex: "正規表現",
  gt: ">",
  lt: "<",
  gte: ">=",
  lte: "<=",
  eq_num: "=数",
};

interface ActiveFiltersBarProps {
  filters: FilterCondition[];
  filePath: string;
  /** Settings default delimiter; null means auto-detect. */
  delimiter?: string | null;
  onClearFilter: (filter: FilterCondition) => void;
  onClearAll: () => void;
  onExport?: () => Promise<void>;
}

export function ActiveFiltersBar({
  filters,
  filePath,
  delimiter = null,
  onClearFilter,
  onClearAll,
  onExport,
}: ActiveFiltersBarProps) {
  if (filters.length === 0) return null;

  const handleExport = async () => {
    if (onExport) {
      await onExport();
      return;
    }
    await exportCsv(filePath, delimiter, filters);
  };

  return (
    <div
      className="flex items-center gap-2 px-3 flex-wrap flex-shrink-0"
      style={{
        minHeight: 32,
        paddingTop: 4,
        paddingBottom: 4,
        borderBottom: "1px solid var(--border-color)",
        backgroundColor: "var(--tabbar-bg)",
      }}
    >
      <span className="text-xs flex-shrink-0" style={{ color: "var(--text-secondary)" }}>
        フィルタ:
      </span>
      {filters.map((f, i) => (
        <div
          key={i}
          className="flex items-center gap-1 text-xs rounded px-2 py-0.5"
          style={{
            border: "1px solid var(--accent)",
            color: "var(--accent)",
            backgroundColor: "color-mix(in srgb, var(--accent) 12%, transparent)",
            flexShrink: 0,
          }}
        >
          <span className="max-w-32 truncate">
            {f.column} <span style={{ opacity: 0.7 }}>{FILTER_TYPE_LABELS[f.filter_type]}</span>
            {needsValue(f.filter_type) && <> &quot;{f.value}&quot;</>}
          </span>
          <button
            className="ml-0.5 hover:opacity-60"
            onClick={() => onClearFilter(f)}
            aria-label={`${f.column} フィルタを削除`}
          >
            ×
          </button>
        </div>
      ))}
      <div className="flex items-center gap-2 ml-auto flex-shrink-0">
        <button
          className="text-xs px-2 py-0.5 rounded border"
          style={{ borderColor: "var(--border-color)", color: "var(--text-secondary)" }}
          onClick={onClearAll}
        >
          全てクリア
        </button>
        <button
          className="text-xs px-2 py-0.5 rounded font-medium"
          style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          onClick={handleExport}
        >
          CSVエクスポート
        </button>
      </div>
    </div>
  );
}
