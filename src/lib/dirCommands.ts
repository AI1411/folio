import { invoke } from "@tauri-apps/api/core";
import type { DirListing } from "../types";

export const listDir = (path: string) => invoke<DirListing>("list_dir", { path });
export const isDirectory = (path: string) => invoke<boolean>("is_directory", { path });
