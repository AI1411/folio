import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ContextMenuItem } from "../components/ContextMenu";
import { showError } from "../stores/toastStore";
import { copyText } from "./clipboard";
import { errorMessage } from "./errorUtils";

export function copyPath(path: string): void {
  copyText(path).catch((e) => showError(`パスをコピーできませんでした: ${errorMessage(e)}`));
}

export function revealPath(path: string): void {
  revealItemInDir(path).catch((e) => showError(`Finder で表示できませんでした: ${errorMessage(e)}`));
}

/** ファイルやフォルダを右クリックしたときの項目。root は、サイドバーに開いているフォルダ */
export function pathMenuItems(path: string, root: string | null): ContextMenuItem[] {
  const base = root === null || root.endsWith("/") ? root : `${root}/`;
  return [
    { label: "パスをコピー", onClick: () => copyPath(path) },
    ...(base && path.startsWith(base)
      ? [{ label: "相対パスをコピー", onClick: () => copyPath(path.slice(base.length)) }]
      : []),
    { label: "Finder で表示", onClick: () => revealPath(path) },
  ];
}
