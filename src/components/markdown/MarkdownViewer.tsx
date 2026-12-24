import { useCallback, useEffect, useRef, useState } from "react";
import { useMarkdownStore } from "../../stores/markdownStore";
import { useTabStore } from "../../stores/tabStore";
import { showError, showWarning } from "../../stores/toastStore";
import { errorMessage } from "../../lib/errorUtils";
import { readMarkdown, saveMarkdown, renderMarkdownString } from "../../lib/markdownCommands";
import { useSearchStore } from "../../stores/searchStore";
import { jumpPlace } from "../../lib/searchJump";
import { keepScroll, keptScroll } from "../../lib/scrollMemory";
import { buildRegex } from "../../lib/searchHighlight";
import { useShortcuts } from "../../hooks/useShortcuts";
import { useSourceSearch } from "../../hooks/useSourceSearch";
import { RenderedView } from "./RenderedView";
import { TocSidebar } from "./TocSidebar";
import { SourceEditor } from "./SourceEditor";
import { SplitView } from "./SplitView";
import { useMarkdownMarks } from "./markdownMarks";
import type { ViewMode } from "../../types";

interface MarkdownViewerProps {
  tabId: string;
  filePath: string;
  isActive?: boolean;
  /** 増えるたびに、ファイルを読み直す */
  reloadCount?: number;
}

/** offset の文字がある行の下端までの高さ。折り返しで行の高さがそろわないので、同じ幅の入力欄に入れて測る */
function heightBefore(el: HTMLTextAreaElement, offset: number): number {
  const probe = el.cloneNode() as HTMLTextAreaElement;
  probe.value = el.value.slice(0, offset);
  probe.style.cssText += `;position:absolute;visibility:hidden;overflow:hidden;height:0;width:${el.clientWidth}px`;
  el.after(probe);
  const height = probe.scrollHeight;
  probe.remove();
  return height;
}

export function MarkdownViewer({ tabId, filePath, isActive = true, reloadCount = 0 }: MarkdownViewerProps) {
  const tab = useMarkdownStore((s) => s.tabs[tabId]);
  const containerRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const isSavingRef = useRef(false);
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null);
  const [liveHtml, setLiveHtml] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // プレビューの描画要求の通し番号。遅れて返ってきた古い結果で新しい結果を上書きしない
  const previewSeqRef = useRef(0);
  const renderPreview = (content: string) => {
    const seq = ++previewSeqRef.current;
    renderMarkdownString(content)
      .then((result) => {
        if (seq === previewSeqRef.current) setLiveHtml(result.html);
      })
      .catch(() => {}); // preview failure is non-fatal
  };

  useEffect(() => {
    const { initTab, setData, setLoading, setError } = useMarkdownStore.getState();
    initTab(tabId);
    // ストアのエントリはアンマウント後も残るので、前回の読込エラーをここで消す
    setError(tabId, null);
    // 読み直す間も今の内容を出しておき、読んでいる場所を保つ
    const refreshing = Boolean(useMarkdownStore.getState().tabs[tabId]?.data);
    if (!refreshing) setLoading(tabId, true);
    let cancelled = false;
    readMarkdown(filePath)
      .then((result) => {
        if (cancelled) return;
        // 読み直す間に編集を始めていたら、編集中の内容を優先する
        if (refreshing && useMarkdownStore.getState().tabs[tabId]?.isDirty) {
          showWarning("このファイルは外部でも変更されています。保存すると、その変更を上書きします");
          return;
        }
        setData(tabId, result);
        // 未保存の編集が無ければ、エディタをディスクの最新内容に合わせる
        if (!useMarkdownStore.getState().tabs[tabId]?.isDirty) {
          useMarkdownStore.getState().discardEdits(tabId);
        }
        setLoading(tabId, false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (refreshing) {
          showWarning(`最新の内容を読み込めませんでした: ${errorMessage(err)}`);
          return;
        }
        setError(tabId, String(err));
        setLoading(tabId, false);
      });
    return () => {
      cancelled = true;
    };
  }, [tabId, filePath, reloadCount]);

  // split モード時: editContent が変わるたびデバウンス 300ms でライブプレビュー更新
  useEffect(() => {
    const viewMode = useMarkdownStore.getState().tabs[tabId]?.viewMode ?? "preview";
    if (viewMode !== "split") return;
    const content = tab?.editContent ?? tab?.data?.raw;
    if (content == null) return;

    const timer = setTimeout(() => renderPreview(content), 300);
    return () => clearTimeout(timer);
  }, [tab?.editContent, tab?.data?.raw, tab?.viewMode, tabId]);

  // 自分で編集して保存した所には、前回読んだ後の変化の印を付けない
  const savedRef = useRef<string | null>(null);
  const takeOwnEdit = useCallback((raw: string) => {
    const own = savedRef.current === raw;
    savedRef.current = null;
    return own;
  }, []);
  const marks = useMarkdownMarks(tabId, filePath, tab?.data?.raw ?? null, takeOwnEdit);

  const jumpSeq = useSearchStore((s) => s.jumpSeq);
  const selectedSeqRef = useRef(0);
  const loaded = Boolean(tab?.data) && !tab?.isLoading;
  const sourceShown = tab?.viewMode === "source" && loaded;

  const sourceMatches = useSourceSearch(tab?.editContent ?? tab?.data?.raw ?? "", isActive && sourceShown);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);

  // フォルダ内検索で選んだ箇所や指定した行を選択状態にする
  useEffect(() => {
    const el = sourceRef.current;
    if (!isActive || !sourceShown || !el || selectedSeqRef.current === jumpSeq) return;
    selectedSeqRef.current = jumpSeq;
    const place = jumpPlace(filePath, "line");
    if (!place) return;
    const lines = el.value.split("\n");
    const line = Math.min(place.line, lines.length - 1);
    const { query, options } = useSearchStore.getState();
    const found = buildRegex(query, options)?.exec(lines[line]);
    const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + (found?.index ?? 0);
    el.focus();
    el.setSelectionRange(start, start + (query ? (found?.[0].length ?? 0) : lines[line].length));
    el.scrollTop = heightBefore(el, start) - el.clientHeight / 2;
    // 残しておくと、プレビューに戻した後の再読み込みで、またソース表示に切り替わる
    if (!query) useSearchStore.setState({ jump: null });
  }, [isActive, sourceShown, jumpSeq, filePath]);

  function handleScroll() {
    if (!containerRef.current) return;
    keepScroll(tabId, { top: containerRef.current.scrollTop, left: 0 });
    if (!tab?.data?.toc) return;
    const container = containerRef.current;
    const containerRect = container.getBoundingClientRect();

    let active = tab.data.toc[0]?.anchor ?? null;
    for (const item of tab.data.toc) {
      const el = container.querySelector<HTMLElement>(`#${CSS.escape(item.anchor)}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.top - containerRect.top <= 80) {
          active = item.anchor;
        }
      }
    }
    setActiveAnchor(active);
  }

  function handleViewModeChange(mode: ViewMode) {
    const { setEditContent, setViewMode } = useMarkdownStore.getState();
    const state = useMarkdownStore.getState().tabs[tabId];
    if (mode !== "preview" && state?.editContent === null && state?.data) {
      setEditContent(tabId, state.data.raw);
    }
    // split に切り替わったらすぐ初期 liveHtml を設定
    if (mode === "split") {
      const content = state?.editContent ?? state?.data?.raw;
      if (content) renderPreview(content);
    }
    setViewMode(tabId, mode);
  }

  // プレビューには行番号がないので、行番号で開いたときはソース表示に切り替える
  useEffect(() => {
    if (!isActive || !loaded || sourceShown || useSearchStore.getState().query) return;
    if (jumpPlace(filePath, "line")) handleViewModeChange("source");
  });

  function handleContentChange(content: string) {
    const { setEditContent, setDirty } = useMarkdownStore.getState();
    const { setDirty: setTabDirty } = useTabStore.getState();
    setEditContent(tabId, content);
    const raw = useMarkdownStore.getState().tabs[tabId]?.data?.raw ?? null;
    const dirty = raw !== null && content !== raw;
    setDirty(tabId, dirty);
    setTabDirty(tabId, dirty);
  }

  useShortcuts(
    {
      "cmd+s": () => {
        const { setData, setDirty } = useMarkdownStore.getState();
        const { setDirty: setTabDirty } = useTabStore.getState();
        const state = useMarkdownStore.getState().tabs[tabId];
        if (!state?.isDirty || state.editContent === null || isSavingRef.current) return;
        const content = state.editContent;
        const encoding = state.data?.encoding;
        isSavingRef.current = true;
        setIsSaving(true);
        saveMarkdown(filePath, content, encoding)
          .then(() => renderMarkdownString(content))
          .then((result) => {
            savedRef.current = content;
            setData(tabId, {
              ...result,
              // preserve file encoding; render_markdown_string always reports UTF-8
              encoding: encoding ?? result.encoding,
            });
            setLiveHtml(result.html);
            // 保存中に続けて入力された分は未保存のまま残す
            const latest = useMarkdownStore.getState().tabs[tabId]?.editContent;
            const dirty = latest != null && latest !== content;
            setDirty(tabId, dirty);
            setTabDirty(tabId, dirty);
          })
          .catch((err: unknown) => {
            showError(`保存に失敗しました: ${String(err)}`);
          })
          .finally(() => {
            isSavingRef.current = false;
            setIsSaving(false);
          });
      },
    },
    isActive
  );

  if (!tab || tab.isLoading) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-sm"
        style={{ color: "var(--text-secondary)", backgroundColor: "var(--viewer-bg)" }}
      >
        読み込み中...
      </div>
    );
  }

  if (tab.error) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-sm"
        style={{ color: "var(--danger)", backgroundColor: "var(--viewer-bg)" }}
      >
        エラー: {tab.error}
      </div>
    );
  }

  if (!tab.data) return null;

  const viewMode = tab.viewMode ?? "preview";
  const editValue = tab.editContent ?? tab.data.raw;

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--viewer-bg)" }}
    >
      {/* ビューモードツールバー */}
      <div
        className="flex items-center justify-between px-3 py-1 shrink-0 border-b"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        <div className="flex gap-1">
          {(["preview", "split", "source"] as ViewMode[]).map((mode) => (
            <button
              key={mode}
              onClick={() => handleViewModeChange(mode)}
              className={[
                "px-3 py-0.5 text-xs rounded transition-opacity",
                viewMode === mode
                  ? "opacity-100 font-medium"
                  : "opacity-60 hover:opacity-100",
              ].join(" ")}
              style={{ color: "var(--text-primary)" }}
            >
              {mode === "preview" ? "プレビュー" : mode === "source" ? "ソース" : "分割"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {isSaving && (
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
              保存中...
            </span>
          )}
          {!isSaving && tab.isDirty && (
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
              未保存
            </span>
          )}
        </div>
      </div>

      {/* メインコンテンツ */}
      <div className="flex flex-1 overflow-hidden">
        {viewMode === "preview" && (
          <>
            <TocSidebar
              toc={tab.data.toc}
              activeAnchor={activeAnchor}
              containerRef={containerRef}
            />
            <RenderedView
              html={tab.data.html}
              filePath={filePath}
              source={tab.data.raw}
              isActive={isActive}
              containerRef={containerRef}
              onScroll={() => handleScroll()}
              readInitialScroll={() => keptScroll(tabId)?.top ?? 0}
              marks={marks}
            />
          </>
        )}

        {viewMode === "source" && (
          <SourceEditor
            tabId={tabId}
            content={editValue}
            onChange={handleContentChange}
            containerRef={sourceRef}
            matches={sourceMatches}
            currentMatch={currentMatchIndex}
            marks={tab.isDirty ? null : marks}
          />
        )}

        {viewMode === "split" && (
          <SplitView
            content={editValue}
            html={liveHtml ?? tab.data.html}
            filePath={filePath}
            isActive={isActive}
            onChange={handleContentChange}
            marks={tab.isDirty ? null : marks}
          />
        )}
      </div>
    </div>
  );
}
