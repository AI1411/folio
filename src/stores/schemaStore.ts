import { create } from "zustand";
import { csvDelimiter } from "../lib/csvDelimiter";
import { invoke } from "@tauri-apps/api/core";
import { isJsonTablePath } from "../lib/textFormats";
import type { Schema } from "../lib/schemaText";
import type { Tab } from "./tabStore";
import { showInfo } from "./toastStore";
import { useXlsxStore } from "./xlsxStore";

interface SchemaState {
  /** 型の名前とテーブル名の元。ファイル名かシート名 */
  name: string;
  schema: Schema | null;
  error: string | null;
}

/** 開いている「型とテーブルの定義」。閉じているときは null */
export const useSchemaStore = create<{ open: SchemaState | null }>(() => ({ open: null }));

export const closeSchema = () => useSchemaStore.setState({ open: null });

export async function openSchema({ id, filePath }: Pick<Tab, "id" | "filePath">): Promise<void> {
  const sheet = /\.xlsx$/i.test(filePath) ? useXlsxStore.getState().tabs[id]?.activeSheetName : null;
  if (!sheet && !/\.[ct]sv$/i.test(filePath) && !isJsonTablePath(filePath)) {
    showInfo("型とテーブルの定義は、JSON、CSV、TSV、Excel のファイルから作れます");
    return;
  }
  const fileName = filePath.split(/[\\/]/).pop() ?? "";
  const reading: SchemaState = { name: sheet ?? fileName.replace(/\.[^.]+$/, ""), schema: null, error: null };
  useSchemaStore.setState({ open: reading });
  // 読んでいる間に閉じられたり、別のファイルで開き直されたりしたら、結果を捨てる
  const finish = (result: Partial<SchemaState>) => {
    if (useSchemaStore.getState().open === reading) useSchemaStore.setState({ open: { ...reading, ...result } });
  };
  try {
    const delimiter = /\.[ct]sv$/i.test(filePath) ? csvDelimiter(filePath) : null;
    finish({ schema: await invoke<Schema>("read_schema", { path: filePath, delimiter, sheet }) });
  } catch (e) {
    finish({ error: String(e) });
  }
}
