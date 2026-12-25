import { useCallback, useEffect, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { findMentionedFile } from "../lib/dirCommands";
import { errorMessage } from "../lib/errorUtils";
import { hasCommandKey } from "../lib/keyboard";
import { linkRangeAtPoint, type PathLink } from "../lib/pathLinks";
import { supportsLine } from "../lib/quickOpen";
import { useFolderStore } from "../stores/folderStore";
import { useTabStore } from "../stores/tabStore";
import { showError, showInfo } from "../stores/toastStore";

/** line は 0 始まり */
export type OpenPath = (path: string, line: number | null) => void | Promise<void>;

const HOVER = "folio-link";

function underline(area: HTMLElement, range: Range | null): void {
  area.toggleAttribute("data-link-hover", range !== null);
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  if (range) CSS.highlights.set(HOVER, new Highlight(range));
  else CSS.highlights.delete(HOVER);
}

/**
 * 本文に書かれたパスや URL を、⌘ を押しながらのクリックで開けるようにする。
 * 戻り値は、右クリックのメニューなどから同じものを開く関数。
 */
export function usePathLinks(
  areaRef: RefObject<HTMLElement | null>,
  onOpen?: OpenPath,
  onChoose?: (input: string) => void
): (link: PathLink) => void {
  const openLink = useCallback(
    (link: PathLink) => {
      const { target } = link;
      if (target.kind === "url") {
        openUrl(target.url).catch((e) => showError(`リンクを開けませんでした: ${errorMessage(e)}`));
        return;
      }
      const { tabs, activeTabId } = useTabStore.getState();
      const from = tabs.find((t) => t.id === activeTabId)?.filePath ?? "";
      const root = useFolderStore.getState().root;
      findMentionedFile(target.path, root, from)
        .then((found) => {
          if (found.length === 1) {
            void onOpen?.(found[0], supportsLine(found[0]) ? target.line : null);
          } else if (found.length > 1) {
            const name = target.path.split(/[/\\]/).pop()!;
            onChoose?.(target.line === null ? name : `${name}:${target.line + 1}`);
          } else {
            showInfo(
              root
                ? `「${target.path}」が、開いているフォルダの中に見つかりません`
                : `「${target.path}」が見つかりません。コードのフォルダを開くと、その中から探します`
            );
          }
        })
        .catch((e) => showError(`ファイルを探せませんでした: ${errorMessage(e)}`));
    },
    [onOpen, onChoose]
  );

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    let pointer: { x: number; y: number } | null = null;
    let shown = false;
    const update = (active: boolean) => {
      const target = active && pointer ? document.elementFromPoint(pointer.x, pointer.y) : null;
      const found = target && area.contains(target) ? linkRangeAtPoint(target, pointer!.x, pointer!.y) : null;
      if (!found && !shown) return;
      shown = found !== null;
      underline(area, found?.range ?? null);
    };
    const onMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      update(hasCommandKey(e));
    };
    const onKey = (e: KeyboardEvent) => update(hasCommandKey(e));
    const clear = () => update(false);
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || !hasCommandKey(e)) return;
      const found = linkRangeAtPoint(e.target as Element, e.clientX, e.clientY);
      if (!found) return;
      e.preventDefault();
      clear();
      openLink(found.link);
    };
    area.addEventListener("pointermove", onMove);
    area.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", clear);
    return () => {
      clear();
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", clear);
    };
  }, [areaRef, openLink]);

  return openLink;
}
