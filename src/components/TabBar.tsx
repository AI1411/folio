import { useCallback, useMemo, useState } from "react";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { Tab } from "./Tab";
import { confirmCloseDirtyTabs, confirmUnsaved } from "../lib/confirmUnsaved";
import { duplicateTabFolders } from "../lib/tabLabels";
import { pathMenuItems } from "../lib/pathMenu";
import { useTabStore } from "../stores";
import { useFolderStore } from "../stores/folderStore";

async function closeTabSafely(tabId: string, removeTab: (id: string) => void) {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (tab?.isDirty) {
    const ok = await confirmUnsaved(tab.title);
    if (!ok) return;
  }
  removeTab(tabId);
}

async function closeOtherTabsSafely(
  tabId: string,
  closeOtherTabs: (id: string) => void
) {
  const dirtyTitles = useTabStore
    .getState()
    .tabs.filter((t) => t.id !== tabId && t.isDirty)
    .map((t) => t.title);
  const ok = await confirmCloseDirtyTabs(dirtyTitles);
  if (!ok) return;
  closeOtherTabs(tabId);
}

async function closeTabsToRightSafely(
  tabId: string,
  closeTabsToRight: (id: string) => void
) {
  const { tabs } = useTabStore.getState();
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const dirtyTitles = tabs
    .slice(idx + 1)
    .filter((t) => t.isDirty)
    .map((t) => t.title);
  const ok = await confirmCloseDirtyTabs(dirtyTitles);
  if (!ok) return;
  closeTabsToRight(tabId);
}

interface ContextMenuState {
  x: number;
  y: number;
  tabId: string;
}

interface TabBarProps {
  onNewTab?: () => void;
}

export function TabBar({ onNewTab }: TabBarProps) {
  const {
    tabs,
    activeTabId,
    setActiveTab,
    removeTab,
    reorderTabs,
    closeOtherTabs,
    closeTabsToRight,
  } = useTabStore();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const folders = useMemo(() => duplicateTabFolders(tabs), [tabs]);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, tabId: string) => {
    e.dataTransfer.setData("text/plain", tabId);
    e.dataTransfer.effectAllowed = "move";
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverIndex(index);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, toIndex: number) => {
      e.preventDefault();
      const dragId = e.dataTransfer.getData("text/plain");
      if (dragId) {
        reorderTabs(dragId, toIndex);
      }
      setDragOverIndex(null);
    },
    [reorderTabs]
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, tabId: string) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, tabId });
    },
    []
  );

  const contextMenuItems: ContextMenuItem[] = contextMenu
    ? buildContextMenuItems(
        contextMenu.tabId,
        tabs,
        removeTab,
        closeOtherTabs,
        closeTabsToRight
      )
    : [];

  return (
    <div
      data-tauri-drag-region
      className="flex-1 min-w-0 h-full flex items-center gap-1"
      onDragLeave={() => setDragOverIndex(null)}
    >
      {/* 「+」はタブが多くても隠れないよう、スクロールする範囲の外に置く */}
      <div data-tauri-drag-region className="min-w-0 h-full flex items-center gap-1 overflow-x-auto no-scrollbar">
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className="flex items-center h-8 shrink-0"
            style={{
              opacity: dragOverIndex === index ? 0.5 : 1,
            }}
          >
            <Tab
              tab={tab}
              folder={folders[tab.id]}
              isActive={tab.id === activeTabId}
              index={index}
              onActivate={() => setActiveTab(tab.id)}
              onClose={() => {
                void closeTabSafely(tab.id, removeTab);
              }}
              onContextMenu={handleContextMenu}
              onDragStart={handleDragStart}
              onDragOver={handleDragOver}
              onDrop={handleDrop}
            />
          </div>
        ))}
      </div>

      <button
        type="button"
        className="w-7 h-7 shrink-0 flex items-center justify-center rounded-lg text-lg leading-none opacity-60 hover:opacity-100 hover:bg-[var(--bg-hover)] transition-colors"
        style={{ color: "var(--text-secondary, #858585)" }}
        aria-label="新しいタブ"
        onClick={onNewTab}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverIndex(tabs.length);
        }}
        onDrop={(e) => handleDrop(e, tabs.length)}
      >
        +
      </button>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

function buildContextMenuItems(
  tabId: string,
  tabs: Array<{ id: string; filePath: string }>,
  removeTab: (id: string) => void,
  closeOtherTabs: (id: string) => void,
  closeTabsToRight: (id: string) => void
): ContextMenuItem[] {
  const tabIndex = tabs.findIndex((t) => t.id === tabId);
  const path = tabs[tabIndex]?.filePath;
  const hasOthers = tabs.length > 1;
  const hasRight = tabIndex < tabs.length - 1;

  return [
    {
      label: "閉じる",
      onClick: () => {
        void closeTabSafely(tabId, removeTab);
      },
    },
    { separator: true, label: "", onClick: () => {} },
    {
      label: "他を全て閉じる",
      onClick: () => {
        void closeOtherTabsSafely(tabId, closeOtherTabs);
      },
      disabled: !hasOthers,
    },
    {
      label: "右側を全て閉じる",
      onClick: () => {
        void closeTabsToRightSafely(tabId, closeTabsToRight);
      },
      disabled: !hasRight,
    },
    ...(path
      ? [
          { separator: true, label: "", onClick: () => {} },
          ...pathMenuItems(path, useFolderStore.getState().root),
        ]
      : []),
  ];
}
