import { invoke } from "@tauri-apps/api/core";
import type { TraceResult } from "../types";
import type { PickedNumber } from "./pickNumber";
import type { SqlFile } from "./sqlCommands";

/** 開いている表から、数字の元になった合計や件数を探す */
export function traceNumber(files: SqlFile[], { text, before, after }: PickedNumber): Promise<TraceResult> {
  return invoke<TraceResult>("trace_number", { files, text, before, after });
}
