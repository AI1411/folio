import { writeText } from "@tauri-apps/plugin-clipboard-manager";

/** 文字列をクリップボードに書き込む */
export function copyText(text: string): Promise<void> {
  return writeText(text);
}
