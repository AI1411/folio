import { invoke } from "@tauri-apps/api/core";
import type { DirListing, FolderFileList } from "../types";

export const listDir = (path: string) => invoke<DirListing>("list_dir", { path });
export const listFolderFiles = (root: string) => invoke<FolderFileList>("list_folder_files", { root });
export const isDirectory = (path: string) => invoke<boolean>("is_directory", { path });
