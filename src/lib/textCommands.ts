import { invoke } from "@tauri-apps/api/core";
import type { TextResult } from "../types";

/** tail なら、大きいファイルの先頭ではなく末尾を読む */
export function readText(path: string, tail = false): Promise<TextResult> {
  return invoke<TextResult>("read_text", { path, tail });
}
