import { invoke } from "@tauri-apps/api/core";
import { useCsvStore } from "../stores/csvStore";
import { useFolderStore } from "../stores/folderStore";
import { useMarkdownStore } from "../stores/markdownStore";
import { usePdfStore } from "../stores/pdfStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useSidebarStore } from "../stores/sidebarStore";
import { useSqlStore, writtenSql } from "../stores/sqlStore";
import { useSqliteStore } from "../stores/sqliteStore";
import { useTabStore } from "../stores/tabStore";
import { showInfo } from "../stores/toastStore";
import { useXlsxStore } from "../stores/xlsxStore";
import { isDirectory } from "./dirCommands";
import { openFile } from "./fileCommands";
import { onScrollKept } from "./scrollMemory";
import { parseSavedTab, saveTab, seedTab, type SavedTab } from "./tabSnapshot";
import { onTextViewKept } from "./textView";

const STORAGE_KEY = "session";
const SAVE_DELAY_MS = 1000;
const MAX_TABS = 100;
/** 復元を終えてからこの時間を無事に過ごしたら、次回も復元してよいとみなす */
const SETTLE_MS = 3000;

export interface Session {
  folder: string | null;
  expanded: string[];
  sidebarOpen: boolean;
  tabs: SavedTab[];
  activePath: string | null;
  /** 書きかけの SQL */
  sql?: string;
  /** 復元の途中で付ける印。残っていたら、前回は復元中に落ちている */
  restoring?: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** 保存された内容を項目ごとに検査し、不正なものは捨てる */
export function parseSession(value: unknown): Session | null {
  if (!isObject(value)) return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const tabs = (Array.isArray(value.tabs) ? value.tabs : []).flatMap((t: unknown) => parseSavedTab(t) ?? []);
  return {
    folder: typeof value.folder === "string" ? value.folder : null,
    expanded: strings(value.expanded),
    sidebarOpen: value.sidebarOpen === true,
    tabs: tabs.slice(0, MAX_TABS),
    activePath: typeof value.activePath === "string" ? value.activePath : null,
    sql: typeof value.sql === "string" ? value.sql : undefined,
    restoring: value.restoring === true,
  };
}

export function currentSession(): Session {
  const { tabs, activeTabId } = useTabStore.getState();
  const { root, expanded } = useFolderStore.getState();
  const kept = tabs.filter((t) => !t.temporary);
  return {
    folder: root,
    expanded: Object.keys(expanded).filter((path) => expanded[path]),
    sidebarOpen: useSidebarStore.getState().isOpen,
    tabs: kept.map(saveTab),
    activePath: kept.find((t) => t.id === activeTabId)?.filePath ?? null,
    sql: writtenSql(),
  };
}

async function restoreFolder({ folder, expanded }: Session): Promise<void> {
  if (!folder || !(await isDirectory(folder).catch(() => false))) return;
  await useFolderStore.getState().openFolder(folder);
  // 上の階層から順に開く
  for (const path of expanded.filter((p) => p !== folder).sort((a, b) => a.length - b.length)) {
    await useFolderStore.getState().toggle(path);
  }
}

async function restoreTabs({ tabs, activePath }: Session): Promise<void> {
  const infos = await Promise.all(tabs.map((t) => openFile(t.path).catch(() => null)));
  infos.forEach((info, i) => {
    if (!info) return;
    const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    seedTab(id, info.format, tabs[i]);
    useTabStore.getState().addTab({
      id,
      title: info.name,
      filePath: info.path,
      format: info.format,
      isDirty: false,
      reloadCount: 0,
    });
  });
  const opened = useTabStore.getState().tabs;
  const active = opened.find((t) => t.filePath === activePath) ?? opened[0];
  if (active) useTabStore.getState().setActiveTab(active.id);
  const missing = infos.filter((info) => info === null).length;
  if (missing > 0) showInfo(`前回開いていたファイルのうち ${missing} 件は、見つからないため開きませんでした`);
}

let lastSaved = "";
async function write(session: Session | null): Promise<void> {
  const value = JSON.stringify(session);
  if (value === lastSaved) return;
  lastSaved = value;
  await invoke("save_app_data", { key: STORAGE_KEY, value });
}

let saving = false;

/** 今の状態をすぐに保存する。アプリを閉じる前にも呼ぶ */
export async function flushSession(): Promise<void> {
  // 復元が済む前に保存すると、前回の内容を空の状態で上書きしてしまう
  if (!saving) return;
  try {
    await write(useSettingsStore.getState().restoreSession ? currentSession() : null);
  } catch (err) {
    // 次回に開き直せないだけなので、作業の邪魔はしない
    console.warn("Failed to save session:", err);
  }
}

/** 前回のファイルとフォルダを開き直す。設定を読み込んだ後に呼ぶ */
export async function restoreSession(): Promise<void> {
  if (!useSettingsStore.getState().restoreSession) return;
  try {
    const raw = await invoke<string | null>("load_app_data", { key: STORAGE_KEY });
    const session = raw ? parseSession(JSON.parse(raw)) : null;
    if (!session || (session.tabs.length === 0 && !session.folder && !session.sql)) return;
    // 開くと落ちるファイルがあっても、次の起動では開かずに済むようにする
    if (session.restoring) {
      showInfo("前回は起動の途中で終了したため、開いていたファイルを復元しませんでした");
      return;
    }
    await write({ ...session, restoring: true });
    useSidebarStore.getState().setOpen(session.sidebarOpen);
    if (session.sql) useSqlStore.getState().setQuery(session.sql);
    await Promise.all([restoreFolder(session), restoreTabs(session)]);
  } catch (err) {
    console.warn("Failed to restore session:", err);
  }
}

/** 開いているものや読んでいる位置が変わるたびに、少し待ってから保存する。戻り値を呼ぶとやめる */
export function startSavingSession(): () => void {
  saving = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settledAt = Date.now() + SETTLE_MS;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void flushSession(), Math.max(SAVE_DELAY_MS, settledAt - Date.now()));
  };
  schedule();
  const stops = [
    useTabStore.subscribe(schedule),
    useFolderStore.subscribe(schedule),
    useSidebarStore.subscribe(schedule),
    useCsvStore.subscribe(schedule),
    useXlsxStore.subscribe(schedule),
    useSqliteStore.subscribe(schedule),
    usePdfStore.subscribe(schedule),
    useMarkdownStore.subscribe(schedule),
    useSqlStore.subscribe(schedule),
    useSettingsStore.subscribe(schedule),
    onScrollKept(schedule),
    onTextViewKept(schedule),
  ];
  return () => {
    saving = false;
    clearTimeout(timer);
    stops.forEach((stop) => stop());
  };
}
