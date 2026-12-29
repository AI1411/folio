import { useEffect, useLayoutEffect, useMemo, useRef, useCallback, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { dirname, join } from "@tauri-apps/api/path";
import { openUrl } from "@tauri-apps/plugin-opener";
import mermaid from "mermaid";
import "katex/dist/katex.min.css";
import { openFile } from "../../lib/fileCommands";
import { useSearchStore } from "../../stores/searchStore";
import { useTabStore, useRecentFilesStore, showError } from "../../stores";
import type { RecentFile } from "../../stores";
import { buildRegex, highlightTextNodes, clearSearchMarks, applyMarkStyles } from "../../lib/searchHighlight";
import { rememberPlace } from "../../lib/placeHistory";
import { findMarkForLine, jumpPlace, notifyJumpMissed } from "../../lib/searchJump";
import { markOfRow, positionsOfRows } from "../../lib/readMarks";
import { adoptLineMarkers, blocksByLine, isLineOnScreen } from "../../lib/unreadBlocks";
import { useMarkViewport } from "../../hooks/useMarkViewport";
import type { MarkdownMarks } from "./markdownMarks";
import { errorMessage } from "../../lib/errorUtils";
import { getHighlighter } from "../../lib/highlighter";

mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });

async function openMarkdownInNewTab(path: string): Promise<void> {
  try {
    const info = await openFile(path);
    const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { addTab, setActiveTab } = useTabStore.getState();
    addTab({
      id,
      title: info.name,
      filePath: info.path,
      format: info.format,
      isDirty: false,
      reloadCount: 0,
    });
    setActiveTab(id);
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

/** pulldown-cmark は href / src の非 ASCII 文字や空白を %XX にするので、ファイル名や見出し id と照合する前に戻す */
function decodeUrlPart(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Exported for tests: classify markdown link hrefs. */
export function classifyMarkdownHref(href: string): {
  kind: "anchor" | "external" | "markdown" | "other";
  value: string;
} {
  const trimmed = href.trim();
  if (trimmed.startsWith("#")) {
    return { kind: "anchor", value: trimmed.slice(1) };
  }
  if (
    /^https?:/i.test(trimmed) ||
    /^mailto:/i.test(trimmed)
  ) {
    return { kind: "external", value: trimmed };
  }
  // Strip hash/query for extension check
  const pathOnly = trimmed.split(/[?#]/)[0] ?? trimmed;
  if (/\.(md|markdown)$/i.test(pathOnly) && !/^[a-z][a-z0-9+.-]*:/i.test(pathOnly)) {
    return { kind: "markdown", value: trimmed };
  }
  return { kind: "other", value: trimmed };
}

interface RenderedViewProps {
  html: string;
  filePath: string;
  /** html の元になった Markdown。フォルダ内検索で選んだ行を探すのに使う */
  source?: string;
  isActive?: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  /** 最初に表示するスクロール位置を返す */
  readInitialScroll?: () => number;
  /** 前回読んだ後の変化の印。html が比べた内容と違う間は渡さない */
  marks?: MarkdownMarks | null;
}

export function RenderedView({ html, filePath, source = "", isActive = true, containerRef, onScroll, readInitialScroll, marks = null }: RenderedViewProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const [postProcessKey, setPostProcessKey] = useState(0);
  const searchMarksRef = useRef<HTMLElement[]>([]);
  const searchedRef = useRef<{ key: string; html: string } | null>(null);
  // React 19 は dangerouslySetInnerHTML に渡すオブジェクトが変わるたびに innerHTML を入れ直す。
  // 後処理 (色付け・数式・画像のパス) は最後に再描画を起こすので、html が同じ間は同じ
  // オブジェクトを渡さないと、書き換えた本文が元の HTML に戻ってしまう
  const content = useMemo(() => ({ __html: html }), [html]);

  // 後処理が要素を差し替える前に、行の目印を要素の属性に移しておく
  useLayoutEffect(() => {
    if (innerRef.current) adoptLineMarkers(innerRef.current);
  }, [content]);

  const postProcess = useCallback(async () => {
    const el = innerRef.current;
    if (!el) return;

    // ブロック数・文字数の制限
    const MERMAID_MAX_BLOCKS = 20;
    const CODE_MAX_CHARS = 500_000;
    const MATH_MAX_CHARS = 200_000;

    // 1. Mermaid（先に処理してコードブロックをSVGに置換）
    const mermaidEls = Array.from(
      el.querySelectorAll<HTMLElement>("code.language-mermaid")
    ).slice(0, MERMAID_MAX_BLOCKS);
    await Promise.all(
      mermaidEls.map(async (codeEl, i) => {
        const pre = codeEl.parentElement;
        if (!pre) return;
        const code = codeEl.textContent ?? "";
        const id = `mermaid-${Date.now()}-${i}`;
        try {
          const { svg } = await mermaid.render(id, code);
          const div = document.createElement("div");
          div.className = "mermaid-diagram";
          div.style.overflowX = "auto";
          div.innerHTML = svg;
          div.dataset.lines = pre.dataset.lines ?? "";
          pre.replaceWith(div);
        } catch {
          // Mermaid パースエラーは無視してコードブロックのまま表示
        }
      })
    );

    // 2. Shiki シンタックスハイライト
    try {
      const highlighter = await getHighlighter();
      const loadedLangs = highlighter.getLoadedLanguages();

      for (const codeEl of Array.from(
        el.querySelectorAll<HTMLElement>("pre > code[class]")
      )) {
        const match = codeEl.className.match(/language-(\w+)/);
        if (!match) continue;
        const lang = match[1];
        const code = codeEl.textContent ?? "";
        if (code.length > CODE_MAX_CHARS) continue;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const safeLang = loadedLangs.includes(lang as any) ? (lang as any) : "text";
        const highlighted = highlighter.codeToHtml(code, {
          lang: safeLang,
          // 両方の配色を CSS 変数で持たせ、テーマの切り替えには App.css で追従する
          themes: { light: "github-light", dark: "github-dark" },
          defaultColor: false,
        });
        const wrapper = document.createElement("div");
        wrapper.innerHTML = highlighted;
        const shikiPre = wrapper.firstElementChild as HTMLElement | null;
        if (shikiPre && codeEl.parentElement) {
          shikiPre.style.borderRadius = "6px";
          shikiPre.style.margin = "0.75rem 0";
          shikiPre.style.padding = "1rem";
          shikiPre.style.overflowX = "auto";
          shikiPre.style.fontSize = "0.875em";
          shikiPre.dataset.lines = codeEl.parentElement.dataset.lines ?? "";
          codeEl.parentElement.replaceWith(shikiPre);
        }
      }
    } catch {
      // Shiki 失敗は無視
    }

    // 3. KaTeX 数式レンダリング
    try {
      if ((el.textContent?.length ?? 0) > MATH_MAX_CHARS) {
        // 数式が多すぎる場合はスキップ
      } else {
        const { default: renderMathInElement } = await import("katex/contrib/auto-render");
        renderMathInElement(el, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true },
          ],
          throwOnError: false,
        });
      }
    } catch {
      // KaTeX 失敗は無視
    }

    // 4. ローカル画像パス解決
    try {
      const dir = await dirname(filePath);
      for (const img of Array.from(el.querySelectorAll<HTMLImageElement>("img"))) {
        const src = img.getAttribute("src");
        if (
          src &&
          !src.startsWith("http") &&
          !src.startsWith("data:") &&
          !src.startsWith("asset:")
        ) {
          const abs = await join(dir, decodeUrlPart(src));
          img.src = convertFileSrc(abs);
        }
      }
    } catch {
      // パス解決失敗は無視
    }

    setPostProcessKey((k) => k + 1);
  }, [filePath]);

  useEffect(() => {
    // Re-run when html content changes (DOM is updated via dangerouslySetInnerHTML).
    void html;
    postProcess();
  }, [html, postProcess]);

  // 図や画像が入るまでは本文が短く、目的の位置まで動かせないことがある。後処理が済んだ時点で合わせ直す
  const [initialScroll] = useState(() => readInitialScroll?.() ?? 0);
  const reachedScrollRef = useRef(0);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || initialScroll === 0 || postProcessKey > 1 || jumpPlace(filePath, "line")) return;
    // 待つ間に利用者が動かしていたら、引き戻さない
    if (container.scrollTop !== reachedScrollRef.current) return;
    container.scrollTop = initialScroll;
    reachedScrollRef.current = container.scrollTop;
  }, [initialScroll, postProcessKey, containerRef, filePath]);

  // 前回読んだ後の変化の印。後処理で差し替わった要素にも付け直す
  useEffect(() => {
    const el = innerRef.current;
    if (!el || !marks) return;
    const blocks = blocksByLine(el, marks.lineCount);
    marks.lineOfUnit.forEach((line, unit) => {
      const kind = markOfRow(marks.unread, unit);
      const block = kind && blocks[line];
      // 同じ段落に増えた行と消えた行があれば、増えた方の印にする
      if (block && block.getAttribute("data-unread") !== "changed") block.setAttribute("data-unread", kind);
    });
    return () => el.querySelectorAll("[data-unread]").forEach((block) => block.removeAttribute("data-unread"));
  }, [marks, content, postProcessKey]);

  useMarkViewport(
    marks?.tabId ?? "",
    marks
      ? {
          visible: () => {
            const [el, container] = [innerRef.current, containerRef.current];
            if (!el || !container) return [];
            const view = container.getBoundingClientRect();
            const blocks = blocksByLine(el, marks.lineCount);
            const units: number[] = [];
            marks.lineOfUnit.forEach((line, unit) => {
              if (markOfRow(marks.unread, unit) && blocks[line] && isLineOnScreen(blocks[line], line, view)) units.push(unit);
            });
            return positionsOfRows(marks.unread, units);
          },
          idOf: marks.idOf,
          reveal: (position) => {
            const el = innerRef.current;
            if (el) blocksByLine(el, marks.lineCount)[marks.lineAt(position)]?.scrollIntoView({ block: "center" });
          },
        }
      : null
  );

  const handleClick = useCallback(
    async (e: React.MouseEvent<HTMLDivElement>) => {
      const target = (e.target as HTMLElement | null)?.closest?.("a[href]");
      if (!target) return;

      const href = target.getAttribute("href");
      if (!href) return;

      // Always stop WebView navigation so custom title bar can't strand the user
      e.preventDefault();
      e.stopPropagation();

      const classified = classifyMarkdownHref(href);
      const container = containerRef.current;

      if (classified.kind === "anchor") {
        if (!container || !classified.value) return;
        const el = container.querySelector<HTMLElement>(
          `#${CSS.escape(decodeUrlPart(classified.value))}`
        );
        if (!el) return;
        rememberPlace();
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }

      if (classified.kind === "external") {
        try {
          await openUrl(classified.value);
        } catch (err) {
          showError(`リンクを開けませんでした: ${errorMessage(err)}`);
        }
        return;
      }

      if (classified.kind === "markdown") {
        try {
          const pathOnly = classified.value.split(/[?#]/)[0] ?? classified.value;
          const dir = await dirname(filePath);
          const abs = await join(dir, decodeUrlPart(pathOnly));
          await openMarkdownInNewTab(abs);
        } catch (err) {
          showError(`Markdown を開けませんでした: ${errorMessage(err)}`);
        }
      }
    },
    [containerRef, filePath]
  );

  // 検索ハイライト（postProcess 完了後に適用）
  const searchIsOpen = useSearchStore((s) => s.isOpen);
  const searchQuery = useSearchStore((s) => s.isOpen ? s.query : "");
  const searchUseRegex = useSearchStore((s) => s.options.useRegex);
  const searchCaseSensitive = useSearchStore((s) => s.options.caseSensitive);
  const currentMatchIndex = useSearchStore((s) => s.currentMatchIndex);
  const jumpSeq = useSearchStore((s) => s.jumpSeq);

  const showCurrentMark = useCallback(() => {
    const marks = searchMarksRef.current;
    if (marks.length === 0) return;
    const idx = useSearchStore.getState().currentMatchIndex % marks.length;
    applyMarkStyles(marks, idx);
    marks[idx].scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  useEffect(() => {
    const el = innerRef.current;
    // 裏のタブが件数を書き換えると、表示中のタブの検索結果が壊れる
    if (!el || !isActive) return;
    clearSearchMarks(el);
    searchMarksRef.current = [];

    if (!searchIsOpen || !searchQuery) {
      searchedRef.current = null;
      useSearchStore.getState().setMatchCount(0);
      return;
    }

    const options = { useRegex: searchUseRegex, caseSensitive: searchCaseSensitive };
    const marks = highlightTextNodes(el, searchQuery, options);
    searchMarksRef.current = marks;

    // ファイルの読み直しや編集で中身が変わっただけなら、指している一致も読んでいる場所も変えない
    const key = JSON.stringify([searchQuery, options, jumpSeq]);
    const sameSearch = searchedRef.current?.key === key;
    if (!sameSearch) searchedRef.current = { key, html };
    let index = sameSearch
      ? Math.max(0, Math.min(useSearchStore.getState().currentMatchIndex, marks.length - 1))
      : 0;
    const place = jumpPlace(filePath, "line");
    if (place) {
      const found = findMarkForLine(marks, el, source, place.line, buildRegex(searchQuery, options));
      index = Math.max(found, 0);
      // 数式や図の描画が済むまでは、見つからなくても確定しない
      if (found < 0 && postProcessKey > 0) {
        notifyJumpMissed("プレビューには出ない箇所です。「ソース」に切り替えると確認できます");
      }
    }
    useSearchStore.getState().setMatchCount(marks.length, index);
    if (searchedRef.current?.html === html) showCurrentMark();
    else if (marks.length > 0) applyMarkStyles(marks, index);
  }, [
    postProcessKey, isActive, searchIsOpen, searchQuery, searchUseRegex, searchCaseSensitive,
    jumpSeq, filePath, source, html, showCurrentMark,
  ]);

  useEffect(() => {
    if (isActive) showCurrentMark();
  }, [isActive, currentMatchIndex, showCurrentMark]);

  return (
    <div
      ref={containerRef}
      data-place-scroll
      className="flex-1 overflow-y-auto"
      style={{ backgroundColor: "var(--viewer-bg)" }}
      onScroll={() => onScroll?.()}
      onClick={handleClick}
    >
      <div
        ref={innerRef}
        data-trace="text"
        className="markdown-body max-w-4xl mx-auto px-8 py-6"
        dangerouslySetInnerHTML={content}
      />
    </div>
  );
}
