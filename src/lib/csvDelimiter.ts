import { useSettingsStore } from "../stores/settingsStore";

/**
 * Rust に渡す区切り文字。.tsv は設定に関係なくタブ区切りとして読む
 * (既定の区切り文字を "," などに固定していると、TSV が 1 列になってしまう)。
 * それ以外は設定に従い、"auto" なら null を渡して Rust に判定させる。
 */
export function csvDelimiter(filePath: string): string | null {
  if (/\.tsv$/i.test(filePath)) return "\t";
  const d = useSettingsStore.getState().csvSettings.defaultDelimiter;
  return d === "auto" ? null : d;
}
