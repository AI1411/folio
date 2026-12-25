import { invoke } from "@tauri-apps/api/core";
import type { DirListing, FolderFileList } from "../types";

export const listDir = (path: string) => invoke<DirListing>("list_dir", { path });
export const listFolderFiles = (root: string) => invoke<FolderFileList>("list_folder_files", { root });
/** ログなどに書かれたパスが指すファイル。同じくらい合うものが複数あれば、すべて返す */
export const findMentionedFile = (text: string, root: string | null, from: string) =>
  invoke<string[]>("find_mentioned_file", { text, root, from });
export const isDirectory = (path: string) => invoke<boolean>("is_directory", { path });
