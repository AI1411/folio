import { invoke } from "@tauri-apps/api/core";
import type { TextResult } from "../types";

export function readText(path: string): Promise<TextResult> {
  return invoke<TextResult>("read_text", { path });
}
