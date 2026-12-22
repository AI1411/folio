import { writeText } from "@tauri-apps/plugin-clipboard-manager";

/** WebView の navigator.clipboard は、クリックから時間が経つと拒否されるので使わない */
export async function copyText(text: string): Promise<void> {
  await writeText(text);
}
