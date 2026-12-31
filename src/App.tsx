import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { EmptyState } from "./components/EmptyState";
import { Sidebar, type SidebarMode } from "./components/Sidebar";
import type { OpenHit } from "./components/FolderSearchPanel";
import { TabBar } from "./components/TabBar";
import { TitleBar } from "./components/TitleBar";
import { ViewerArea } from "./components/ViewerArea";
import { SettingsDialog } from "./components/SettingsDialog";
import { QuickOpen } from "./components/QuickOpen";
import { RecentFilesMenu } from "./components/RecentFilesMenu";
import { openFile, showOpenDialog, showOpenFolderDialog } from "./lib/fileCommands";
import { isDirectory } from "./lib/dirCommands";
import { canGoToLine } from "./lib/quickOpen";
import { useFolderStore } from "./stores/folderStore";
import { useFolderSearchStore } from "./stores/folderSearchStore";
import { confirmCloseDirtyTabs, confirmUnsaved } from "./lib/confirmUnsaved";
import { flushSession, restoreSession, startSavingSession } from "./lib/session";
import { useSidebarStore } from "./stores/sidebarStore";
import { reloadTabFromDisk } from "./lib/tabActions";
import { createAutoReload } from "./lib/autoReload";
import { enqueueReload, nextReload, type PendingReload } from "./lib/reloadQueue";
import {
  useTabStore,
  useSettingsStore,
  useSearchStore,
  useRecentFilesStore,
  showError,
  showInfo,
} from "./stores";
import type { RecentFile } from "./stores";
import type { OpenRequest } from "./types";
import { Toast } from "./components/Toast";
import { SHORTCUT_COMMANDS, type AppCommand } from "./lib/appCommands";
import { newTabId, reopenClosedTab } from "./lib/closedTabs";
import { goBack, goForward, rememberPlace, startPlaceHistory } from "./lib/placeHistory";
import { copyPath, revealPath } from "./lib/pathMenu";
import { asQuery, selectedText } from "./lib/selectedText";
import { errorMessage } from "./lib/errorUtils";
import { dispatchMenuShortcut } from "./lib/menuShortcuts";
import { useShortcuts } from "./hooks/useShortcuts";
import { useFileWatcher } from "./hooks/useFileWatcher";
import { FileChangedDialog } from "./components/FileChangedDialog";
import { BatchConvertDialog } from "./components/image/BatchConvertDialog";
import { copySelectionRedacted } from "./lib/copyRedacted";
import { SchemaDialog } from "./components/SchemaDialog";
import { openSchema } from "./stores/schemaStore";
import { DecodeDialog } from "./components/DecodeDialog";
import { SqlPanel } from "./components/sql/SqlPanel";
import { ReviewView } from "./components/review/ReviewView";
import { TracePanel } from "./components/trace/TracePanel";
import { CommentPanel, commentOnSelection } from "./components/comments/CommentPanel";
import { traceFrom } from "./components/trace/NumberMenu";
import { pickSelectedNumber } from "./lib/pickNumber";
import type { PassagePlace } from "./lib/passage";
import { useCommentStore } from "./stores/commentStore";
import { usePdfStore } from "./stores/pdfStore";
import { useNumberTraceStore } from "./stores/numberTraceStore";
import { isTableTab, useSqlStore } from "./stores/sqlStore";
import { useTraceStore } from "./stores/traceStore";
import { isComparable, useDiffStore } from "./stores/diffStore";
import { DiffMenu } from "./components/diff/DiffMenu";
import { useReviewStore } from "./stores/reviewStore";
import { finishShown, useReviewedStore } from "./stores/reviewedStore";
import { useAgentBridge } from "./hooks/useAgentBridge";
import { isUnresolved } from "./lib/comments";
import { useReviewPolling } from "./hooks/useReviewPolling";
import { toggleChart } from "./stores/chartStore";
import { toggleSummary } from "./stores/summaryStore";
import { useTreeStore } from "./stores/treeStore";
import type { Tab } from "./stores/tabStore";
import { useImageStore } from "./stores/imageStore";
import "./App.css";

async function handleOpenPath(
  path: string,
  addTab: ReturnType<typeof useTabStore.getState>["addTab"],
  setActiveTab: ReturnType<typeof useTabStore.getState>["setActiveTab"],
  onFolderOpened?: () => void,
  /** 標準入力を保存したファイルなど、後で消えるもの。「最近のファイル」に残さない */
  { temporary = false, live = false } = {}
) {
  try {
    // フォルダなら、サイドバーにツリーとして開く
    if (await isDirectory(path)) {
      await useFolderStore.getState().openFolder(path);
      onFolderOpened?.();
      return;
    }
    const info = await openFile(path);
    const existing = useTabStore
      .getState()
      .tabs.find((t) => t.filePath === info.path);
    if (existing) {
      setActiveTab(existing.id);
    } else {
      const id = newTabId();
      addTab({
        id,
        title: info.name,
        filePath: info.path,
        format: info.format,
        isDirty: false,
        reloadCount: 0,
        temporary,
        live,
      });
      setActiveTab(id);
      // 監視が始まるまでの間に届いた出力を取りこぼさない
      if (live) setTimeout(() => useTabStore.getState().bumpReload(id), 1500);
    }
    if (temporary) return;
    useRecentFilesStore.getState().addRecentFile({
      path: info.path,
      name: info.name,
      format: info.format as RecentFile["format"],
      openedAt: new Date().toISOString(),
    });
  } catch (err) {
    showError(`ファイルを開けませんでした: ${errorMessage(err)}`);
  }
}

/** フォルダを選んで、サイドバーに開く */
async function openFolderWithDialog(onOpened: () => void) {
  try {
    const path = await showOpenFolderDialog(useFolderStore.getState().root ?? undefined);
    if (path) {
      await useFolderStore.getState().openFolder(path);
      onOpened();
    }
  } catch (err) {
    showError(`フォルダを開けませんでした: ${errorMessage(err)}`);
  }
}

function isShown(path: string): boolean {
  const { tabs, activeTabId } = useTabStore.getState();
  return tabs.find((t) => t.id === activeTabId)?.filePath === path;
}

/** ファイルを開く。開けなかったときや、開く間に別のタブへ移ったときは false を返す */
async function openAndShow(path: string): Promise<boolean> {
  const { addTab, setActiveTab } = useTabStore.getState();
  await handleOpenPath(path, addTab, setActiveTab);
  return isShown(path);
}

/** ファイルを開き、line (0 始まり) があればその行へ移動する */
async function openAtLine(path: string, line: number | null): Promise<void> {
  if ((await openAndShow(path)) && line !== null) useSearchStore.getState().goToLine(path, line);
}

/** AI エージェントに頼まれたファイルを開く。line は 1 始まり */
async function openForAgent(path: string, line: number | null): Promise<boolean> {
  if (!(await openAndShow(path))) return false;
  if (line !== null && canGoToLine(path)) useSearchStore.getState().goToLine(path, line - 1);
  return true;
}

/** コメントを付けたファイルを開き、その箇所へ移動する */
async function openPlace(path: string, place: PassagePlace): Promise<void> {
  if (place.kind === "old_lines") {
    // 変わる前の行は、今のファイルには無い。差分がまだあれば、そこで見せる
    const review = useReviewStore.getState();
    await review.setScope(place.scope ?? { kind: "working" });
    const { root, list } = useReviewStore.getState();
    const file = list?.files.find((f) => `${root}/${f.path}` === path);
    if (file) return review.show(file);
    showInfo("このコメントを付けた変更は、もう一覧にありません");
    return openAtLine(path, null);
  }
  if (place.kind === "cells") {
    if (!(await openAndShow(path))) return;
    const { rows, cols, whole, sheet } = place;
    const span: [number, number] = [cols[0], cols[cols.length - 1]];
    return useSearchStore.getState().goToLine(path, rows[0] - 1, { sheet, ...(!whole && { cols: span }) });
  }
  if (place.kind !== "page") return openAtLine(path, place.kind === "lines" ? place.from - 1 : null);
  if (!(await openAndShow(path))) return;
  const tabId = useTabStore.getState().activeTabId!;
  const pdf = usePdfStore.getState();
  rememberPlace();
  if (!pdf.tabs[tabId]) pdf.initTab(tabId);
  pdf.setCurrentPage(tabId, place.page);
}

/** フォルダ内検索の結果を開き、その箇所へ移動する */
const openSearchHit: OpenHit = async (path, hit, query, options) => {
  if (!(await openAndShow(path))) return;
  useSearchStore.getState().jumpTo({ filePath: path, place: hit.place }, query, options);
};

async function openFileWithDialog() {
  try {
    const { addTab, setActiveTab } = useTabStore.getState();
    const path = await showOpenDialog();
    if (path) await handleOpenPath(path, addTab, setActiveTab);
  } catch (err) {
    showError(`ファイルダイアログを開けませんでした: ${errorMessage(err)}`);
  }
}

function toggleSqlPanel() {
  const { isOpen, open, close } = useSqlStore.getState();
  if (isOpen) {
    close();
    return;
  }
  // 逆引きのパネルとは同じ場所に出すので、入れ替える
  if (useNumberTraceStore.getState().picked) useNumberTraceStore.getState().close();
  open();
}

const PDF_ZOOM_STEP = 0.25;

/** ⌘+ などの拡大。PDF を見ているときは、画面の文字ではなく PDF の倍率を変える */
function zoom(change: "in" | "out" | "reset"): void {
  const { tabs, activeTabId } = useTabStore.getState();
  const pdf = usePdfStore.getState();
  const view = activeTabId ? pdf.tabs[activeTabId] : undefined;
  if (activeTabId && view && tabs.find((t) => t.id === activeTabId)?.format === "pdf") {
    const next = { in: view.zoom + PDF_ZOOM_STEP, out: view.zoom - PDF_ZOOM_STEP, reset: 1 }[change];
    pdf.setZoom(activeTabId, next);
    return;
  }
  const settings = useSettingsStore.getState();
  ({ in: settings.increaseZoom, out: settings.decreaseZoom, reset: settings.resetZoom })[change]();
}

async function stepReview(delta: 1 | -1): Promise<void> {
  // 一覧を出していないときに押されても動くよう、まだ調べていなければ先に調べる
  if (!useReviewStore.getState().list) await useReviewStore.getState().refresh();
  const { list, error, step } = useReviewStore.getState();
  if (list?.files.length) step(delta);
  else showInfo(error ?? (list ? "この範囲に変更はありません" : "先にフォルダを開いてください"));
}

/** 差分を出しているファイルに確認済みの印を付け、まだ見ていない次のファイルへ移る */
function finishReview(): void {
  const { shown } = useReviewStore.getState();
  if (!shown) return showInfo("変更の一覧でファイルを選んでから押してください");
  if (!finishShown()) showInfo("この範囲の変更は、すべて確認しました");
}

function activeTab() {
  const { tabs, activeTabId } = useTabStore.getState();
  return tabs.find((t) => t.id === activeTabId);
}

/** 表として見せているか */
const isShownAsTable = (tab: Tab | undefined) =>
  tab !== undefined &&
  (["csv", "tsv", "parquet", "xlsx"].includes(tab.format ?? "") || useTreeStore.getState().tabs[tab.id]?.shown === "table");

const { setTheme } = useSettingsStore.getState();
/** ショートカットの無い機能。path を使うものは、ファイルを表示しているときだけ出す */
const OTHER_COMMANDS: AppCommand[] = [
  { label: "選んだ文字を伏せてコピー", words: "redact mask secret 秘密 マスク", run: copySelectionRedacted },
  { label: "テーマをライトにする", words: "theme light", run: () => setTheme("light") },
  { label: "テーマをダークにする", words: "theme dark", run: () => setTheme("dark") },
  { label: "テーマをシステムに合わせる", words: "theme system", run: () => setTheme("system") },
];
const FILE_COMMANDS: AppCommand[] = [
  { label: "TypeScript の型と CREATE TABLE を作る", words: "schema type sql ddl 定義", run: () => { const t = activeTab(); if (t) void openSchema(t); } },
  { label: "列の要約を開閉", words: "summary profile column 空欄 分布 統計", run: () => { if (isShownAsTable(activeTab())) toggleSummary(); else showInfo("列の要約は、CSV、TSV、Excel、JSON、Parquet の表で使えます"); } },
  { label: "表とグラフを切り替え", words: "chart graph 折れ線 棒", run: () => { const t = activeTab(); if (t && isShownAsTable(t)) toggleChart(t.id); else showInfo("グラフは、CSV、TSV、Excel、JSON、Parquet の表で使えます"); } },
  { label: "表示中のファイルのパスをコピー", words: "copy path", run: () => { const t = activeTab(); if (t) copyPath(t.filePath); } },
  { label: "表示中のファイルを Finder で表示", words: "reveal finder", run: () => { const t = activeTab(); if (t) revealPath(t.filePath); } },
];

function runCommand({ combo, run }: AppCommand): void {
  // 閉じた画面がフォーカスと選択を元に戻してから実行する
  setTimeout(() => {
    if (run) run();
    else if (combo) dispatchMenuShortcut(combo);
  });
}

const { setOpen: setSidebarOpen, toggle: toggleSidebar } = useSidebarStore.getState();

function App() {
  const sidebarOpen = useSidebarStore((state) => state.isOpen);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recentMenuOpen, setRecentMenuOpen] = useState(false);
  /** 開いていれば、最初に入れておく文字 */
  const [quickOpen, setQuickOpen] = useState<string | null>(null);
  const [reloadQueue, setReloadQueue] = useState<PendingReload[]>([]);
  const activeTabId = useTabStore((state) => state.activeTabId);
  const sqlOpen = useSqlStore((state) => state.isOpen);
  const tracing = useNumberTraceStore((state) => state.picked !== null);
  const canCompare = useTabStore((state) => isComparable(state.tabs.find((t) => t.id === state.activeTabId)));
  const [diffMenu, setDiffMenu] = useState<{ x: number; y: number } | null>(null);
  const commentsOpen = useCommentStore((state) => state.isOpen);
  const hasComments = useCommentStore((state) => state.comments.length > 0);
  const commentCount = useCommentStore((state) => state.comments.filter(isUnresolved).length);
  const hasTable = useTabStore((state) => state.tabs.some(isTableTab));
  const batchOpen = useImageStore((state) => state.batchPaths !== null);
  const openTabIds = useTabStore((state) => state.tabs.map((t) => t.id).join("\n"));
  const pendingReload = nextReload(reloadQueue, openTabIds.split("\n"));
  const finishReload = (tabId: string) => setReloadQueue((q) => q.filter((p) => p.tabId !== tabId));
  const reviewRoot = useReviewStore((state) => state.root);
  const reviewed = useReviewStore((state) => state.shown);
  useReviewPolling((sidebarOpen && sidebarMode === "changes") || reviewed !== null);
  const theme = useSettingsStore((state) => state.theme);
  const zoomLevel = useSettingsStore((state) => state.zoomLevel);
  const fontFamily = useSettingsStore((state) => state.fontFamily);

  const autoReloadRef = useRef<ReturnType<typeof createAutoReload> | null>(null);
  useEffect(() => {
    const findTab = (tabId: string) => useTabStore.getState().tabs.find((t) => t.id === tabId);
    const autoReload = createAutoReload({
      // 表や PDF は読み直しに時間がかかるので、間隔を長めに空ける
      intervalOf: (tabId) => (["text", "markdown"].includes(findTab(tabId)?.format ?? "") ? 1000 : 2000),
      onReload: (tabId) => {
        const tab = findTab(tabId);
        if (!tab) return;
        // 未保存の編集があるときだけ、捨ててよいかを尋ねる
        if (tab.isDirty) setReloadQueue((q) => enqueueReload(q, { tabId, filePath: tab.filePath }));
        else reloadTabFromDisk(tabId);
      },
    });
    autoReloadRef.current = autoReload;
    return () => autoReload.dispose();
  }, []);
  const handleFileChanged = useCallback((tabId: string) => autoReloadRef.current?.notify(tabId), []);

  useFileWatcher(handleFileChanged);

  // 起動時に、ディスクから設定と最近のファイルを読み込み、前回開いていたものを開き直す
  const startupRef = useRef<Promise<void> | null>(null);
  const [ready, setReady] = useState(false);
  useAgentBridge(ready, openForAgent);
  useEffect(() => {
    void useRecentFilesStore.getState().loadFromDisk();
    void useReviewedStore.getState().loadFromDisk();
    const comments = useCommentStore.getState().loadFromDisk();
    startupRef.current ??= useSettingsStore.getState().loadFromDisk().then(restoreSession);
    let stop: (() => void) | undefined;
    let cancelled = false;
    void startupRef.current.then(() => {
      if (!cancelled) stop = startSavingSession();
    });
    void Promise.all([comments, startupRef.current]).then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  useEffect(startPlaceHistory, []);

  // 起動時に更新チェック
  useEffect(() => {
    check()
      .then((update) => {
        if (!update) return;
        showInfo(`新しいバージョン ${update.version} が利用可能です。`, {
          durationMs: 0,
          action: {
            label: "更新して再起動",
            onClick: async () => {
              try {
                await update.downloadAndInstall();
                await relaunch();
              } catch (err) {
                showError(`更新に失敗しました: ${errorMessage(err)}`);
              }
            },
          },
        });
      })
      .catch(() => {
        // 更新チェック失敗は無視（オフライン等）
      });
  }, []);

  // ウィンドウ状態の保存/復元は tauri-plugin-window-state が担当

  // Cmd+Q はウィンドウの close を経由しないため、Rust 側でメニューの「終了」を
  // quit-requested イベントに差し替えている。未保存の変更を確認してから閉じる
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen("quit-requested", async () => {
      const dirtyTitles = useTabStore
        .getState()
        .tabs.filter((t) => t.isDirty)
        .map((t) => t.title);
      if (!(await confirmCloseDirtyTabs(dirtyTitles))) return;
      await flushSession();
      await getCurrentWindow().destroy();
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // メニューバーの項目を、同じ働きのショートカットとして実行する
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<string>("menu-shortcut", (event) => dispatchMenuShortcut(event.payload)).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // テーマを data-theme 属性に反映
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", theme);
    }
  }, [theme]);

  // ズームレベルをフォントサイズに反映
  useEffect(() => {
    document.documentElement.style.fontSize = `${zoomLevel}px`;
  }, [zoomLevel]);

  // フォントファミリーをCSS変数に反映
  useEffect(() => {
    document.documentElement.style.setProperty("--app-font-family", fontFamily);
  }, [fontFamily]);

  // キーボードショートカット
  useShortcuts({
    // ファイル
    "cmd+o": () => {
      void openFileWithDialog();
    },
    "cmd+shift+o": () => {
      void openFolderWithDialog(() => setSidebarOpen(true));
    },
    "cmd+p": () => setQuickOpen((prev) => (prev === null ? "" : null)),
    "cmd+shift+p": () => setQuickOpen((prev) => (prev === null ? ">" : null)),
    "cmd+[": () => { void goBack(); },
    "cmd+]": () => { void goForward(); },
    "cmd+shift+t": () => { void reopenClosedTab(); },
    "cmd+shift+r": () => {
      setSidebarOpen(true);
      setSidebarMode("changes");
    },
    "cmd+alt+arrowdown": () => stepReview(1),
    "cmd+alt+arrowup": () => stepReview(-1),
    "cmd+alt+enter": finishReview,
    "cmd+shift+d": () => {
      if (useReviewStore.getState().shown) return useReviewStore.getState().hide();
      const { tabs, activeTabId: id } = useTabStore.getState();
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return;
      const { bases, show, close } = useDiffStore.getState();
      if (bases[tab.id]) close(tab.id);
      else if (isComparable(tab)) show(tab.id, { kind: "commit" });
      else showInfo("差分を見られるのは、CSV、TSV、Markdown、テキストです");
    },
    // 設定
    "cmd+,": () => setSettingsOpen((prev) => !prev),
    // タブ操作
    "cmd+w": async () => {
      if (useReviewStore.getState().shown) return useReviewStore.getState().hide();
      const { activeTabId: aid, removeTab, tabs } = useTabStore.getState();
      if (!aid) return;
      const tab = tabs.find((t) => t.id === aid);
      if (tab?.isDirty) {
        const ok = await confirmUnsaved(tab.title);
        if (!ok) return;
      }
      removeTab(aid);
    },
    "ctrl+tab": () => {
      const { tabs, activeTabId: aid, setActiveTab } = useTabStore.getState();
      if (tabs.length < 2) return;
      const idx = tabs.findIndex((t) => t.id === aid);
      const next = tabs[(idx + 1) % tabs.length];
      setActiveTab(next.id);
    },
    "ctrl+shift+tab": () => {
      const { tabs, activeTabId: aid, setActiveTab } = useTabStore.getState();
      if (tabs.length < 2) return;
      const idx = tabs.findIndex((t) => t.id === aid);
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      setActiveTab(prev.id);
    },
    // タブ番号切り替え (Cmd+1〜9)
    "cmd+1": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[0]) setActiveTab(tabs[0].id); },
    "cmd+2": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[1]) setActiveTab(tabs[1].id); },
    "cmd+3": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[2]) setActiveTab(tabs[2].id); },
    "cmd+4": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[3]) setActiveTab(tabs[3].id); },
    "cmd+5": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[4]) setActiveTab(tabs[4].id); },
    "cmd+6": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[5]) setActiveTab(tabs[5].id); },
    "cmd+7": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[6]) setActiveTab(tabs[6].id); },
    "cmd+8": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[7]) setActiveTab(tabs[7].id); },
    "cmd+9": () => { const { tabs, setActiveTab } = useTabStore.getState(); if (tabs[8]) setActiveTab(tabs[8].id); },
    // UI
    "cmd+b": toggleSidebar,
    // ズーム
    // "+" の打ち方は配列で違う (US は Shift+=、JIS は Shift+;)。Shift を押しても
    // key が "=" や ";" のままになる環境があるので、それも受ける
    "cmd++": () => zoom("in"),
    "cmd+shift++": () => zoom("in"),
    "cmd+=": () => zoom("in"),
    "cmd+shift+=": () => zoom("in"),
    "cmd+shift+;": () => zoom("in"),
    "cmd+-": () => zoom("out"),
    "cmd+0": () => zoom("reset"),
    "cmd+f": () => {
      if (useReviewStore.getState().shown) return showInfo("差分の中は検索できません。「ファイルを開く」で開くと検索できます");
      const { options, setQuery, focusSearch } = useSearchStore.getState();
      const text = selectedText();
      if (text) setQuery(asQuery(text, options.useRegex));
      focusSearch();
    },
    "cmd+shift+f": () => {
      const { options, setQuery } = useFolderSearchStore.getState();
      const text = selectedText();
      if (text) setQuery(asQuery(text, options.useRegex));
      setSidebarOpen(true);
      setSidebarMode("search");
      setSearchFocusSeq((n) => n + 1);
    },
    "cmd+shift+e": toggleSqlPanel,
    "cmd+shift+m": commentOnSelection,
    "cmd+shift+l": () => traceFrom(pickSelectedNumber()),
    "cmd+g": () => {
      const { isOpen, nextMatch } = useSearchStore.getState();
      if (isOpen) nextMatch();
      else useTraceStore.getState().step(1);
    },
    "cmd+shift+g": () => {
      const { isOpen, prevMatch } = useSearchStore.getState();
      if (isOpen) prevMatch();
      else useTraceStore.getState().step(-1);
    },
  });

  // 子のビューアが新しい一致を入れた後に消してしまわないよう、それより先に走る useLayoutEffect で消す
  useLayoutEffect(() => {
    const store = useSearchStore.getState();
    store.setCellMatches([]);
    store.setPdfMatches([]);
    store.setMatchCount(0);
  }, [activeTabId]);

  useEffect(() => {
    // ドラッグ&ドロップ
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled) return;
        if (event.payload.type === "drop") {
          const paths = event.payload.paths ?? [];
          const { addTab, setActiveTab } = useTabStore.getState();
          for (const path of paths) {
            handleOpenPath(path, addTab, setActiveTab, () => setSidebarOpen(true));
          }
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Finder / `open -a` / folio コマンド経由のファイルオープン（起動時バッファ＋実行中イベント）
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    // 指定した順にタブを並べ、最後のものを表示する
    const openRequests = async (requests: OpenRequest[]) => {
      const { addTab, setActiveTab } = useTabStore.getState();
      for (const { path, line, temporary, live } of requests) {
        await handleOpenPath(path, addTab, setActiveTab, () => setSidebarOpen(true), { temporary, live });
        if (line !== null && canGoToLine(path) && isShown(path)) {
          useSearchStore.getState().goToLine(path, Math.max(line - 1, 0));
        }
      }
    };

    (async () => {
      try {
        const un = await listen<OpenRequest[]>("open-paths", (event) => {
          if (cancelled) return;
          void openRequests(event.payload ?? []);
        });
        if (cancelled) {
          un();
          return;
        }
        unlisten = un;
        // 前回のタブを開き直してから ready を通知し、起動時に指定されたファイルを最後に表示する
        await startupRef.current;
        if (cancelled) return;
        await invoke("frontend_ready");
      } catch (err) {
        console.error("Failed to wire file-open associations:", err);
      }
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  return (
    <div
      className="flex flex-col h-full"
      style={{ color: "var(--text-primary)" }}
    >
      <TitleBar
        onSidebarClick={toggleSidebar}
        sidebarOpen={sidebarOpen}
        onSettingsClick={() => setSettingsOpen(true)}
        onRecentClick={() => setRecentMenuOpen((prev) => !prev)}
        onSqlClick={hasTable || sqlOpen ? toggleSqlPanel : undefined}
        onDiffClick={canCompare ? (x, y) => setDiffMenu({ x, y }) : undefined}
        onCommentsClick={
          hasComments || commentsOpen ? () => useCommentStore.getState().setOpen(!commentsOpen) : undefined
        }
        commentCount={commentCount}
      >
        <TabBar onNewTab={() => { void openFileWithDialog(); }} />
      </TitleBar>
      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          isOpen={sidebarOpen}
          onOpenFile={(path) => {
            const { addTab, setActiveTab } = useTabStore.getState();
            void handleOpenPath(path, addTab, setActiveTab);
          }}
          onPickFolder={() => { void openFolderWithDialog(() => setSidebarOpen(true)); }}
          mode={sidebarMode}
          onModeChange={(mode) => {
            setSidebarMode(mode);
            if (mode === "search") setSearchFocusSeq((n) => n + 1);
          }}
          onOpenHit={openSearchHit}
          searchFocusSeq={searchFocusSeq}
        />
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden">
            {activeTabId ? (
              <ViewerArea onOpenPath={openAtLine} onChoosePath={setQuickOpen} />
            ) : (
              <EmptyState
                onOpenFolder={() => { void openFolderWithDialog(() => setSidebarOpen(true)); }}
                onOpenFile={async (path) => {
                  const { addTab, setActiveTab } = useTabStore.getState();
                  await handleOpenPath(path, addTab, setActiveTab);
                }}
              />
            )}
            {reviewed && reviewRoot && (
              <div className="absolute inset-0 z-30">
                <ReviewView key={reviewed.path} root={reviewRoot} file={reviewed} onOpenFile={(path) => { void openAndShow(path); }} onFinish={finishReview} />
              </div>
            )}
          </div>
          {sqlOpen && <SqlPanel onOpenPath={(path) => void openAndShow(path)} />}
          {tracing && <TracePanel />}
        </main>
        {commentsOpen && <CommentPanel onJump={(path, place) => { void openPlace(path, place); }} />}
      </div>
      {diffMenu && <DiffMenu {...diffMenu} onClose={() => setDiffMenu(null)} />}
      {pendingReload && (
        <FileChangedDialog
          filePath={pendingReload.filePath}
          hasUnsavedChanges={
            useTabStore.getState().tabs.find((t) => t.id === pendingReload.tabId)?.isDirty ?? false
          }
          onReload={() => {
            reloadTabFromDisk(pendingReload.tabId);
            finishReload(pendingReload.tabId);
          }}
          onDismiss={() => finishReload(pendingReload.tabId)}
        />
      )}
      {quickOpen !== null && (
        <QuickOpen
          onOpen={(path, line) => { void openAtLine(path, line); }}
          onClose={() => setQuickOpen(null)}
          initialInput={quickOpen}
          commands={activeTabId ? [...SHORTCUT_COMMANDS, ...FILE_COMMANDS, ...OTHER_COMMANDS] : [...SHORTCUT_COMMANDS, ...OTHER_COMMANDS]}
          onRun={runCommand}
        />
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      <DecodeDialog />
      <SchemaDialog />
      {batchOpen && <BatchConvertDialog />}
      {recentMenuOpen && (
        <RecentFilesMenu
          onOpen={async (file) => {
            const { addTab, setActiveTab } = useTabStore.getState();
            await handleOpenPath(file.path, addTab, setActiveTab);
          }}
          onClose={() => setRecentMenuOpen(false)}
        />
      )}
      <Toast />
    </div>
  );
}

export default App;
