import { useEffect, useMemo, useState } from "react";
import { useReviewStore } from "../../stores/reviewStore";
import type { CommitInfo } from "../../types";

const muted = { color: "var(--text-secondary)" };
const inputStyle = { borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" };
const inputClass = "w-full h-6 px-1 rounded border text-xs outline-none";

/** 変更を見る範囲を選ぶ欄 */
export function ScopeBar() {
  const { scope, picking, revisions, list } = useReviewStore();
  const { setScope, startPicking, loadRevisions } = useReviewStore.getState();
  const inBranch = scope.kind === "branch" && !picking;
  useEffect(() => {
    if (inBranch) void loadRevisions();
  }, [inBranch, list?.commit, loadRevisions]);

  const branches = revisions?.branches ?? [];
  const base = scope.kind === "branch" ? scope.base : null;
  const auto = revisions?.default_branch;
  return (
    <div className="flex flex-col gap-1.5 px-3 pb-2 shrink-0">
      <select
        aria-label="変更を見る範囲"
        className={inputClass}
        style={inputStyle}
        value={picking ? "commit" : scope.kind}
        onChange={(e) => {
          const kind = e.target.value;
          if (kind === "commit") startPicking();
          else void setScope(kind === "branch" ? { kind, base: null } : { kind: "working" });
        }}
      >
        <option value="working">コミットしていない変更</option>
        <option value="branch">ブランチ全体</option>
        <option value="commit">コミット 1 つ</option>
      </select>
      {inBranch && (
        <label className="flex items-center gap-1.5 text-xs" style={muted}>
          <span className="shrink-0">元のブランチ</span>
          <select
            className={`${inputClass} min-w-0`}
            style={inputStyle}
            value={base ?? ""}
            onChange={(e) => void setScope({ kind: "branch", base: e.target.value || null })}
          >
            <option value="">{auto ? `自動 (${auto})` : "選んでください"}</option>
            {base !== null && !branches.includes(base) && <option value={base}>{base}</option>}
            {branches.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {scope.kind === "commit" && !picking && (
        <div className="flex items-start gap-2 text-xs">
          <span className="flex-1 min-w-0 break-words">
            {scope.subject} <span style={muted}>{scope.short}</span>
            {scope.is_merge && <span className="block" style={muted}>マージコミットのため、取り込んだ変更を出しています。</span>}
          </span>
          <button className="shrink-0 hover:underline" style={{ color: "var(--accent)" }} onClick={startPicking}>選び直す</button>
        </div>
      )}
    </div>
  );
}

const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

function matches({ id, subject, author }: CommitInfo, words: string[]): boolean {
  const text = `${id} ${subject} ${author}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** 見るコミットを選ぶ一覧 */
export function CommitPicker() {
  const { revisions, error } = useReviewStore();
  const { setScope } = useReviewStore.getState();
  const [query, setQuery] = useState("");
  const commits = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return revisions?.commits.filter((c) => matches(c, words)) ?? [];
  }, [revisions, query]);
  const message = !revisions
    ? (error ?? "調べています…")
    : revisions.commits.length === 0
      ? "まだコミットがありません。"
      : commits.length === 0
        ? "当てはまるコミットがありません。"
        : null;
  return (
    <>
      <div className="px-3 pb-1.5 shrink-0">
        <input
          autoFocus
          aria-label="コミットを絞り込む"
          placeholder="説明、作者、ハッシュで絞り込む"
          className={inputClass}
          style={inputStyle}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {message && <div role={error && !revisions ? "alert" : "status"} className="px-3 py-2 text-xs" style={muted}>{message}</div>}
      <ul aria-label="コミット" className="flex-1 overflow-y-auto pb-2">
        {commits.map((commit) => {
          const { id, short, subject, author, time, is_merge } = commit;
          return (
            <li key={id}>
              <button
                className="block w-full px-3 py-1 text-left hover:bg-[var(--bg-hover)]"
                title={subject}
                onClick={() => void setScope({ kind: "commit", id, short, subject, is_merge })}
              >
                <span className="block truncate text-[0.929rem]">{subject || "（説明なし）"}</span>
                <span className="block truncate text-xs" style={muted}>
                  {short} · {author} · {formatTime(time)}{is_merge && " · マージ"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {revisions && revisions.commits.length >= 500 && (
        <div className="px-3 py-1.5 text-xs shrink-0" style={muted}>新しい 500 件から選べます。</div>
      )}
    </>
  );
}
