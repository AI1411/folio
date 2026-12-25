import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { DiffBase, DiffResult } from "../types";
import { csvDelimiter } from "./csvDelimiter";
import { TEXT_EXTENSIONS } from "./textFormats";

/** key は行の対応に使う列。null なら自動で選び、空文字なら行の並びで対応させる */
export function diffFile(path: string, base: DiffBase, key: string | null, asText: boolean): Promise<DiffResult> {
  return invoke<DiffResult>("diff_file", { path, base, delimiter: csvDelimiter(path), key, asText });
}

/** 比べる相手のファイルを選ぶ。やめたら null */
export async function pickBaseFile(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    title: "比べる相手 (変わる前) のファイル",
    filters: [{ name: "比べられるファイル", extensions: ["csv", "tsv", "md", "markdown", ...TEXT_EXTENSIONS] }],
  });
  return typeof picked === "string" ? picked : null;
}
