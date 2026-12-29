import { useMarkdownStore } from "../stores/markdownStore";
import { usePdfStore } from "../stores/pdfStore";
import { useSearchStore } from "../stores/searchStore";
import { useSqliteStore } from "../stores/sqliteStore";
import { useTabStore, type Tab } from "../stores/tabStore";
import { showError, showInfo } from "../stores/toastStore";
import { useTraceStore } from "../stores/traceStore";
import { useXlsxStore } from "../stores/xlsxStore";
import type { ScrollPosition } from "../types";
import { openSavedTab } from "./closedTabs";
import { errorMessage } from "./errorUtils";
import { saveTab, type SavedTab } from "./tabSnapshot";

const MAX_PLACES = 100;
/** ファイルを開いてから行へ移るような、1 回の操作の中での続けての移動を 1 つに数える時間 (ミリ秒) */
const SAME_MOVE_MS = 300;
/** 表示の準備ができるのを待つ上限 */
const SETTLE_MS = 3000;
/** 位置を合わせた後、ほかの処理に動かされないかを見ておく時間 */
const HOLD_MS = 250;

/** 読んでいた場所。saved は、閉じたファイルを開き直すときに使う */
interface Place {
  tabId: string;
  saved: SavedTab;
  scroll: (ScrollPosition & { height: number }) | null;
}

let back: Place[] = [];
let forward: Place[] = [];
let recordedAt = 0;
/** 戻る・進むの途中。この間の移動は控えない */
let moving = 0;

const scrollerOf = (tabId: string) =>
  document.querySelector<HTMLElement>(`[data-tab-view="${CSS.escape(tabId)}"] [data-place-scroll]`);

function placeOf(tab: Tab): Place {
  const el = scrollerOf(tab.id);
  const scroll = el && { top: el.scrollTop, left: el.scrollLeft, height: el.scrollHeight };
  const saved = saveTab(tab);
  // 控えてある位置は、スクロールが止まるまで更新されないことがある
  return { tabId: tab.id, scroll, saved: scroll && saved.scroll ? { ...saved, scroll } : saved };
}

function currentPlace(): Place | null {
  const { tabs, activeTabId } = useTabStore.getState();
  const tab = tabs.find((t) => t.id === activeTabId);
  return tab ? placeOf(tab) : null;
}

function isSamePlace(a: Place, b: Place): boolean {
  return (
    a.saved.path === b.saved.path &&
    a.saved.sheet === b.saved.sheet &&
    a.saved.page === b.saved.page &&
    Math.abs((a.scroll?.top ?? 0) - (b.scroll?.top ?? 0)) < 2
  );
}

function record(place: Place | null): void {
  if (!place || moving > 0) return;
  const now = Date.now();
  if (now - recordedAt < SAME_MOVE_MS) return;
  recordedAt = now;
  forward = [];
  const last = back[back.length - 1];
  if (last && isSamePlace(last, place)) return;
  back = [...back, place].slice(-MAX_PLACES);
}

/** 目次やリンクで同じファイルの中を移る前に呼ぶ */
export function rememberPlace(): void {
  record(currentPlace());
}

/** ファイルや場所を移るたびに、移る前の場所を控える。戻り値を呼ぶとやめる */
export function startPlaceHistory(): () => void {
  // 通知は画面を描き直す前に届くので、移る前のスクロール位置を読める
  const stops = [
    useTabStore.subscribe((s, prev) => {
      if (s.activeTabId === prev.activeTabId) return;
      // 閉じたことで隣のタブへ移ったときは、控えない
      const left = s.tabs.find((t) => t.id === prev.activeTabId);
      if (left) record(placeOf(left));
    }),
    useSearchStore.subscribe((s, prev) => {
      if (s.jumpSeq !== prev.jumpSeq) rememberPlace();
    }),
    useTraceStore.subscribe((s, prev) => {
      if (s.jumpSeq !== prev.jumpSeq) rememberPlace();
    }),
  ];
  return () => {
    stops.forEach((stop) => stop());
    back = [];
    forward = [];
    recordedAt = 0;
  };
}

/** 表示中のタブを、控えた見せ方に合わせる */
function showPart(tabId: string, { sheet, page, markdown }: SavedTab): void {
  const xlsx = useXlsxStore.getState();
  if (sheet && xlsx.tabs[tabId] && xlsx.tabs[tabId].activeSheetName !== sheet) xlsx.wantSheet(tabId, sheet);
  const sqlite = useSqliteStore.getState();
  if (sheet && sqlite.tables[tabId] && sqlite.tables[tabId] !== sheet) sqlite.setTable(tabId, sheet);
  const pdf = usePdfStore.getState();
  // 続けて表示しているときは、スクロール位置だけで決まる
  if (page && pdf.tabs[tabId]?.displayMode === "single") pdf.setCurrentPage(tabId, page);
  const md = useMarkdownStore.getState();
  if (markdown && md.tabs[tabId] && md.tabs[tabId].viewMode !== markdown) md.setViewMode(tabId, markdown);
}

/** 表示の準備ができるまで待ちながら、スクロール位置を合わせる。利用者が動かしたらやめる */
function scrollBack(place: Place, tabId: string): Promise<void> {
  const target = place.scroll;
  if (!target) return Promise.resolve();
  const isPdf = usePdfStore.getState().tabs[tabId] !== undefined;
  return new Promise((resolve) => {
    let stopped = false;
    const stop = () => (stopped = true);
    const events = ["wheel", "pointerdown", "keydown"] as const;
    for (const type of events) window.addEventListener(type, stop, { capture: true, passive: true });
    const started = Date.now();
    let reachedAt: number | null = null;
    const step = () => {
      const now = Date.now();
      const el = scrollerOf(tabId);
      const wantedSheet = place.saved.sheet;
      const shownSheet = useXlsxStore.getState().tabs[tabId]?.activeSheetName ?? wantedSheet;
      if (!stopped && el && shownSheet === wantedSheet) {
        // PDF は倍率を変えていると高さも変わる
        const top = isPdf && target.height > 0 ? (target.top * el.scrollHeight) / target.height : target.top;
        if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top;
        if (Math.abs(el.scrollLeft - target.left) >= 1) el.scrollLeft = target.left;
        if (Math.abs(el.scrollTop - top) < 2) reachedAt ??= now;
      }
      if (stopped || now - started > SETTLE_MS || (reachedAt !== null && now - reachedAt > HOLD_MS)) {
        for (const type of events) window.removeEventListener(type, stop, { capture: true });
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    step();
  });
}

async function moveTo(place: Place): Promise<void> {
  // 検索欄を開いたままだと、移った先でも一致した箇所へ動いてしまう
  useSearchStore.getState().close();
  const { tabs, setActiveTab } = useTabStore.getState();
  const open = tabs.find((t) => t.id === place.tabId) ?? tabs.find((t) => t.filePath === place.saved.path);
  if (!open) {
    // 開き直したタブは、控えた位置から表示される
    await openSavedTab(place.saved);
    return;
  }
  setActiveTab(open.id);
  showPart(open.id, place.saved);
  await scrollBack(place, open.id);
}

async function step(from: "back" | "forward"): Promise<void> {
  const here = currentPlace();
  const source = from === "back" ? back : forward;
  let place = source.pop();
  while (place && here && isSamePlace(place, here)) place = source.pop();
  if (!place) {
    showInfo(from === "back" ? "これより前の場所はありません" : "これより先の場所はありません");
    return;
  }
  if (here) (from === "back" ? forward : back).push(here);
  moving++;
  try {
    await moveTo(place);
  } catch (e) {
    showError(`ファイルを開けませんでした: ${errorMessage(e)}`);
  } finally {
    moving--;
  }
}

/** 前にいた場所へ戻る */
export const goBack = () => step("back");
/** 戻る前の場所へ進む */
export const goForward = () => step("forward");
