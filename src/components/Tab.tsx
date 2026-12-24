import { useEffect, useRef } from "react";
import type { Tab } from "../stores/tabStore";
import { useTraceStore } from "../stores/traceStore";
import { FileTypeIcon } from "./FileTypeIcon";

interface TabProps {
  tab: Tab;
  /** 同じ名前のタブがあるときに添える、親フォルダの名前 */
  folder?: string;
  isActive: boolean;
  index: number;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: React.MouseEvent, tabId: string) => void;
  onDragStart: (e: React.DragEvent, tabId: string) => void;
  onDragOver: (e: React.DragEvent, index: number) => void;
  onDrop: (e: React.DragEvent, index: number) => void;
}

export function Tab({
  tab,
  folder,
  isActive,
  index,
  onActivate,
  onClose,
  onContextMenu,
  onDragStart,
  onDragOver,
  onDrop,
}: TabProps) {
  const traced = useTraceStore((s) => s.files[tab.id]);
  const tabRef = useRef<HTMLDivElement>(null);

  // タブが多くて画面の外にあるときも、選んだタブが見えるようにする
  useEffect(() => {
    if (isActive) tabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [isActive]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1) {
      // ミドルクリックで閉じる（isDirty チェックは onClose 側で実施）
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      ref={tabRef}
      className="relative flex items-center h-8 px-3 gap-2 cursor-pointer select-none shrink-0 group rounded-lg transition-colors"
      style={{
        maxWidth: folder ? "20rem" : "14.5rem",
        minWidth: "80px",
        backgroundColor: isActive ? "var(--bg-hover)" : "transparent",
        color: isActive ? "var(--text-active)" : "var(--text-secondary)",
        boxShadow: isActive ? "inset 0 -2px 0 var(--accent)" : "none",
      }}
      title={tab.filePath}
      draggable
      onClick={onActivate}
      onMouseDown={handleMouseDown}
      onContextMenu={(e) => onContextMenu(e, tab.id)}
      onDragStart={(e) => onDragStart(e, tab.id)}
      onDragOver={(e) => onDragOver(e, index)}
      onDrop={(e) => onDrop(e, index)}
    >
      {/* ファイルアイコン */}
      <FileTypeIcon filePath={tab.filePath} />

      {/* ファイル名 */}
      <span className="text-xs truncate flex-1">
        {tab.title}
        {folder && <span className="ml-1.5 opacity-70">{folder}</span>}
      </span>

      {/* 追っている値が見つかった数 */}
      {traced && traced.places.length > 0 && (
        <span className="trace-count shrink-0" title="同じ値がある箇所の数">
          {traced.places.length}
          {traced.truncated && "+"}
        </span>
      )}

      {/* 未保存ドット */}
      {tab.isDirty && (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: "var(--accent)" }}
          aria-label="未保存"
        />
      )}

      {/* 閉じるボタン */}
      <button
        className="w-4 h-4 flex items-center justify-center rounded text-xs opacity-0 group-hover:opacity-100 shrink-0 hover:bg-[var(--border-color)]"
        style={{ color: "var(--text-secondary, #858585)" }}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label="タブを閉じる"
      >
        ×
      </button>
    </div>
  );
}
