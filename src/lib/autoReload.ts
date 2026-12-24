/** 書き込みの途中を読まないよう、変更が届いてから少し待つ */
const FIRST_DELAY_MS = 300;

interface AutoReloadOptions {
  /** 同じタブを続けて読み直すときに空ける時間 */
  intervalOf: (tabId: string) => number;
  onReload: (tabId: string) => void;
}

/**
 * ファイルの変更通知をまとめて、タブごとに間隔を空けて読み直す。
 * 追記され続けるログでは通知が 1 秒に何度も届くが、通知のたびに待ち直すと
 * 書き込みが止まるまで更新されないので、待っている間の通知は同じ 1 回に含める。
 */
export function createAutoReload({ intervalOf, onReload }: AutoReloadOptions) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastAt = new Map<string, number>();
  return {
    notify(tabId: string) {
      if (timers.has(tabId)) return;
      const last = lastAt.get(tabId);
      const rest = last === undefined ? 0 : last + intervalOf(tabId) - Date.now();
      timers.set(
        tabId,
        setTimeout(() => {
          timers.delete(tabId);
          lastAt.set(tabId, Date.now());
          onReload(tabId);
        }, Math.max(FIRST_DELAY_MS, rest))
      );
    },
    dispose() {
      timers.forEach(clearTimeout);
      timers.clear();
    },
  };
}
