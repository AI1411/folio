import { useEffect, useRef, useState } from "react";
import { useTabStore } from "../stores/tabStore";
import { CsvViewer } from "./csv/CsvViewer";
import { PdfViewer } from "./pdf/PdfViewer";
import { MarkdownViewer } from "./markdown/MarkdownViewer";
import { XlsxViewer } from "./xlsx/XlsxViewer";
import { SqliteViewer } from "./sqlite/SqliteViewer";
import { ImageViewer } from "./image/ImageViewer";
import { TextViewer } from "./text/TextViewer";
import { DiffViewer } from "./diff/DiffViewer";
import { SearchBar } from "./SearchBar";
import { useNumberMenu } from "./trace/NumberMenu";
import { UnreadBar } from "./UnreadBar";
import { TraceBar } from "./TraceBar";
import { useSearchStore } from "../stores/searchStore";
import { useTraceStore } from "../stores/traceStore";
import { useDiffStore } from "../stores/diffStore";
import { useCommentMarks } from "../hooks/useCommentMarks";
import { usePathLinks, type OpenPath } from "../hooks/usePathLinks";
import { useTraceView } from "../hooks/useTraceView";
import { isCsvTab } from "../lib/cellPassage";
import type { Tab } from "../stores/tabStore";

function renderViewer(tab: Tab, isActive: boolean) {
  const common = {
    tabId: tab.id,
    filePath: tab.filePath,
    isActive,
  };
  // 追記され続けるファイルでも読んでいる場所や選択を保てるよう、CSV・SQLite・Markdown・テキストは
  // 作り直さずに中身だけを読み直す。ほかの形式は、再読み込みのたびに作り直す

  if (isCsvTab(tab)) {
    return <CsvViewer key={tab.id} {...common} reloadCount={tab.reloadCount} />;
  }
  if (tab.format === "pdf") {
    return <PdfViewer key={`${tab.id}-${tab.reloadCount}`} {...common} />;
  }
  if (tab.format === "markdown") {
    return <MarkdownViewer key={tab.id} {...common} reloadCount={tab.reloadCount} />;
  }
  if (tab.format === "xlsx") {
    return <XlsxViewer key={`${tab.id}-${tab.reloadCount}`} {...common} />;
  }
  if (tab.format === "sqlite") {
    return <SqliteViewer key={tab.id} {...common} reloadCount={tab.reloadCount} />;
  }
  if (tab.format === "image") {
    return <ImageViewer key={`${tab.id}-${tab.reloadCount}`} tabId={tab.id} filePath={tab.filePath} />;
  }
  if (tab.format === "text") {
    return <TextViewer key={tab.id} {...common} reloadCount={tab.reloadCount} />;
  }
  return (
    <div
      className="flex-1 flex items-center justify-center text-sm"
      style={{
        color: "var(--text-secondary)",
        backgroundColor: "var(--viewer-bg)",
      }}
    >
      {tab.format} ビューアは実装予定
    </div>
  );
}

interface Props {
  /** 本文に書かれたパスのファイルを開く。line は 0 始まり */
  onOpenPath?: OpenPath;
  /** 本文に書かれたパスに当たるファイルが複数あるとき、名前で選ばせる */
  onChoosePath?: (input: string) => void;
}

export function ViewerArea({ onOpenPath, onChoosePath }: Props) {
  const activeTabId = useTabStore((s) => s.activeTabId);
  const tabs = useTabStore((s) => s.tabs);
  // 前回のタブをまとめて開き直しても起動が重くならないよう、一度も表示していないタブは読み込まない
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  if (activeTabId && !shownIds.has(activeTabId)) setShownIds(new Set([...shownIds, activeTabId]));

  const bases = useDiffStore((s) => s.bases);

  const areaRef = useRef<HTMLDivElement>(null);
  const openLink = usePathLinks(areaRef, onOpenPath, onChoosePath);
  const { onContextMenu, numberMenu } = useNumberMenu(openLink);
  const traceClickedValue = useTraceView(areaRef);
  useCommentMarks(areaRef);

  // 検索結果や行番号で移ってきたときは、行き先が見えるように差分を閉じる
  useEffect(() => {
    const close = (tabId: string | null | undefined) => {
      const store = useDiffStore.getState();
      if (tabId && store.bases[tabId]) store.close(tabId);
    };
    const stops = [
      useSearchStore.subscribe((s, prev) => {
        if (s.jumpSeq !== prev.jumpSeq) close(useTabStore.getState().activeTabId);
      }),
      useTraceStore.subscribe((s, prev) => {
        if (s.jumping && !prev.jumping) close(s.current?.tabId);
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  if (tabs.length === 0) return null;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <SearchBar />
      <div
        ref={areaRef}
        className="flex-1 relative overflow-hidden"
        onClick={traceClickedValue}
        onContextMenu={onContextMenu}
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const base = bases[tab.id];
          return (
            <div
              key={tab.id}
              data-tab-view={tab.id}
              className="absolute inset-0 flex flex-col overflow-hidden"
              style={{
                visibility: isActive ? "visible" : "hidden",
                pointerEvents: isActive ? "auto" : "none",
                zIndex: isActive ? 1 : 0,
              }}
              aria-hidden={!isActive}
            >
              {/* 差分を出している間も、編集中の内容や読んでいた位置を残しておく */}
              {shownIds.has(tab.id) && renderViewer(tab, isActive && !base)}
              {!base && <UnreadBar tabId={tab.id} isActive={isActive} />}
              {base && shownIds.has(tab.id) && <DiffViewer tab={tab} base={base} />}
            </div>
          );
        })}
      </div>
      {numberMenu}
      <TraceBar />
    </div>
  );
}
