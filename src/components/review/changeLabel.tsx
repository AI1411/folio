import type { ChangedFile, FileChange } from "../../types";

const CHANGES: Record<FileChange, { label: string; color: string }> = {
  modified: { label: "変更", color: "var(--warn)" },
  added: { label: "追加", color: "var(--unread)" },
  untracked: { label: "未追跡", color: "var(--unread)" },
  deleted: { label: "削除", color: "var(--danger)" },
  renamed: { label: "名前", color: "var(--info)" },
};
const HINTS: Record<FileChange, string> = {
  modified: "内容が変わったファイル",
  added: "Git に加えた、新しいファイル",
  untracked: "まだ Git に加えていない、新しいファイル",
  deleted: "消えたファイル",
  renamed: "名前か場所が変わったファイル",
};

export function ChangeBadge({ change }: { change: FileChange }) {
  const { label, color } = CHANGES[change];
  return (
    <span title={HINTS[change]} className="shrink-0 w-10 whitespace-nowrap text-center text-[0.714rem] rounded" style={{ color, border: `1px solid ${color}` }}>
      {label}
    </span>
  );
}

export function LineCounts({ added, removed }: Pick<ChangedFile, "added" | "removed">) {
  if (added === null || removed === null) return null;
  return (
    <span className="shrink-0 text-xs tabular-nums">
      <span style={{ color: "var(--unread)" }}>+{added.toLocaleString()}</span>{" "}
      <span style={{ color: "var(--danger)" }}>−{removed.toLocaleString()}</span>
    </span>
  );
}
