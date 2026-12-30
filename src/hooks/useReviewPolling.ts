import { useEffect } from "react";
import { useCommentStore } from "../stores/commentStore";
import { useFolderStore } from "../stores/folderStore";
import { useReviewStore } from "../stores/reviewStore";

const INTERVAL_MS = 1500;

/** active の間、未コミットの変更を調べ直し続ける */
export function useReviewPolling(active: boolean): void {
  const root = useFolderStore((s) => s.root);
  const list = useReviewStore((s) => s.list);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      clearTimeout(timer);
      const started = performance.now();
      if (!document.hidden) await useReviewStore.getState().refresh();
      // 大きなリポジトリでは調べるのに時間がかかるので、その分だけ間隔を空ける
      const wait = Math.max(INTERVAL_MS, (performance.now() - started) * 5);
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(() => void check(), wait);
    };
    const onFocus = () => void check();
    void check();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [active, root]);

  // タブで開いていないファイルに付けたコメントも、行のずれに合わせる
  useEffect(() => {
    if (list) void useCommentStore.getState().refresh();
  }, [list]);
}
