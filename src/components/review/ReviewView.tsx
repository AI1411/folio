import { useCallback } from "react";
import { diffChange } from "../../lib/diffCommands";
import { shownIndex, useReviewStore } from "../../stores/reviewStore";
import { useReviewedStore } from "../../stores/reviewedStore";
import type { ChangedFile } from "../../types";
import { DiffPane, diffButtonClass, diffButtonStyle } from "../diff/DiffPane";
import { ChangeBadge } from "./changeLabel";

/** 変更の一覧で選んだファイルの差分。タブの上に重ねる */
export function ReviewView({ root, file, onOpenFile, onFinish }: {
  root: string;
  file: ChangedFile;
  onOpenFile: (path: string) => void;
  /** 確認済みにして、次のファイルへ移る */
  onFinish: () => void;
}) {
  const { hide, step } = useReviewStore.getState();
  const index = useReviewStore(shownIndex);
  const count = useReviewStore((s) => s.list?.files.length ?? 0);
  const commit = useReviewStore((s) => s.list?.commit);
  const scope = useReviewStore((s) => s.scope);
  const reviewed = useReviewedStore((s) => s.isReviewed(root, file));
  const path = `${root}/${file.path}`;
  const { path: relative, from, change, id } = file;
  const load = useCallback(
    // id と commit は、中身やコミットが変わったときに比べ直すために見る
    (key: string | null, asText: boolean) =>
      diffChange(root, scope, { path: relative, from, change, id, added: null, removed: null }, key, asText),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [root, relative, from, change, id, commit, scope]
  );
  const gone = index < 0;
  const exists = change !== "deleted" && !gone;
  const after = scope.kind === "commit" ? `コミット ${scope.short}` : undefined;

  return (
    <DiffPane
      label="変更のレビュー"
      load={load}
      title={
        <span className="flex items-center gap-2 min-w-0">
          <ChangeBadge change={change} />
          <span className="text-xs font-semibold truncate" title={path}>
            {from ? `${from} → ${relative}` : relative}
          </span>
        </span>
      }
      canCompareTable={/\.(csv|tsv)$/i.test(relative) && change !== "deleted" && change !== "added" && change !== "untracked"}
      places={{ path, otherPath: null, oldPath: from ? `${root}/${from}` : null, after, scope }}
      rightName={change === "deleted" ? "（削除）" : after ? after : relative.split("/").pop()!}
      unchangedText={change === "renamed" ? "名前だけが変わりました。内容は同じです。" : "内容に違いはありません。"}
      notice={gone ? "この変更は一覧から無くなりました。コミットしたか、元に戻しています。" : null}
      errorHint={exists && !after ? "今の内容は「ファイルを開く」で見られます。" : null}
      controls={
        <>
          <span className="flex items-center gap-1 text-xs shrink-0" style={{ color: "var(--text-secondary)" }}>
            <button aria-label="前のファイル" title="前のファイル (⌥⌘↑)" disabled={index === 0} className={diffButtonClass} style={diffButtonStyle} onClick={() => step(-1)}>
              ↑
            </button>
            {gone ? "–" : index + 1} / {count}
            <button aria-label="次のファイル" title="次のファイル (⌥⌘↓)" disabled={index === count - 1} className={diffButtonClass} style={diffButtonStyle} onClick={() => step(1)}>
              ↓
            </button>
          </span>
          {!gone && (
            <button
              className={diffButtonClass}
              style={diffButtonStyle}
              title={reviewed ? undefined : "確認済みにして、次のファイルへ移る (⌥⌘↩)"}
              onClick={() => (reviewed ? useReviewedStore.getState().set(root, file, false) : onFinish())}
            >
              {reviewed ? "確認済みを外す" : "確認済みにして次へ"}
            </button>
          )}
          {exists && (
            <button className={diffButtonClass} style={diffButtonStyle} onClick={() => onOpenFile(path)}>ファイルを開く</button>
          )}
          <button className={diffButtonClass} style={diffButtonStyle} title="レビューを閉じる (⌘W)" onClick={hide}>閉じる</button>
        </>
      }
    />
  );
}
