import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { showError, showInfo } from "../stores/toastStore";
import type { FilterCondition } from "../types";

/** CSV を、絞り込みに当てはまる行だけにして書き出す (条件が無ければ全行) */
export async function exportCsv(
  filePath: string,
  delimiter: string | null,
  conditions: FilterCondition[]
): Promise<void> {
  try {
    const outputPath = await save({
      filters: [{ name: "CSV", extensions: ["csv"] }],
      defaultPath: conditions.length > 0 ? "filtered.csv" : "export.csv",
    });
    if (!outputPath) return;
    await invoke("export_csv", { path: filePath, delimiter, outputPath, conditions });
    showInfo("CSV を書き出しました");
  } catch (err) {
    showError(`CSV エクスポートに失敗しました: ${String(err)}`);
  }
}
