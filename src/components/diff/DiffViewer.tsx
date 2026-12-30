import { useCallback } from "react";
import { diffFile } from "../../lib/diffCommands";
import { useDiffStore } from "../../stores/diffStore";
import { useTabStore, type Tab } from "../../stores/tabStore";
import type { DiffBase } from "../../types";
import { DiffPane, diffButtonClass, diffButtonStyle } from "./DiffPane";

/** 表示中のファイルと、前回のコミットや別のファイルとの違い */
export function DiffViewer({ tab, base }: { tab: Tab; base: DiffBase }) {
  // 比べる相手もタブで開いていれば、そちらが変わったときも比べ直す
  const basePath = base.kind === "file" ? base.path : null;
  const version = useTabStore((s) =>
    s.tabs
      .filter((t) => t.id === tab.id || t.filePath === basePath)
      .map((t) => t.reloadCount)
      .join()
  );
  const load = useCallback(
    (key: string | null, asText: boolean) =>
      diffFile(tab.filePath, basePath === null ? { kind: "commit" } : { kind: "file", path: basePath }, key, asText),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version が変わったら読み直す
    [tab.filePath, basePath, version]
  );

  return (
    <DiffPane
      label="差分"
      load={load}
      canCompareTable={tab.format === "csv" || tab.format === "tsv"}
      places={{ path: tab.filePath, otherPath: basePath, oldPath: null }}
      rightName={tab.title}
      unchangedText="違いはありません。"
      notice={tab.isDirty ? "まだ保存していない編集は、差分に入っていません。" : null}
      controls={
        <button onClick={() => useDiffStore.getState().close(tab.id)} className={diffButtonClass} style={diffButtonStyle}>
          差分を閉じる
        </button>
      }
    />
  );
}
