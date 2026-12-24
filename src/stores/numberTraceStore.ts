import { create } from "zustand";
import type { PickedNumber } from "../lib/pickNumber";
import { cancelSql, listSqlTables, runSql } from "../lib/sqlCommands";
import { traceNumber } from "../lib/traceCommands";
import type { SqlResult, TraceResult } from "../types";
import { sqlFiles, useSqlStore } from "./sqlStore";

/** 選んでいる候補の、元の行 */
export type TraceRows =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; id: number; result: SqlResult; rowNumbers: number[] | null };

interface TraceState {
  /** 調べている数字。null ならパネルを閉じている */
  picked: PickedNumber | null;
  busy: boolean;
  error: string | null;
  result: TraceResult | null;
  selected: number;
  rows: TraceRows | null;
  start: (picked: PickedNumber) => Promise<void>;
  select: (index: number) => Promise<void>;
  /** 選んでいる候補を、SQL パネルで開いて実行する */
  openInSql: () => void;
  close: () => void;
}

export const useNumberTraceStore = create<TraceState>((set, get) => {
  // 別の数字や候補を選んだ後に届いた、古い結果を捨てるための番号
  let traceSeq = 0;
  let rowsSeq = 0;

  const reset = { busy: false, error: null, result: null, selected: 0, rows: null };

  return {
    picked: null,
    ...reset,

    start: async (picked) => {
      const seq = ++traceSeq;
      rowsSeq++;
      const running = get().busy;
      // SQL パネルとは同じ場所に出すので、入れ替える
      if (useSqlStore.getState().isOpen) useSqlStore.getState().close();
      set({ picked, ...reset, busy: true });
      try {
        // 前の数字を調べている途中なら、止まるのを待たずに済むよう中止する
        if (running) await cancelSql();
        const result = await traceNumber(sqlFiles(), picked);
        if (seq !== traceSeq) return;
        set({ busy: false, result });
        if (result.candidates.length > 0) await get().select(0);
      } catch (e) {
        if (seq === traceSeq) set({ busy: false, error: String(e) });
      }
    },

    select: async (index) => {
      const candidate = get().result?.candidates[index];
      if (!candidate) return;
      const seq = ++rowsSeq;
      set({ selected: index, rows: { status: "loading" } });
      try {
        const result = await runSql(sqlFiles(), candidate.rows_sql);
        if (seq !== rowsSeq) return;
        const numbered = candidate.has_row_number;
        set({
          rows: {
            status: "ready",
            id: seq,
            rowNumbers: numbered ? result.rows.map((r) => Number(r[0])) : null,
            result: numbered
              ? { ...result, columns: result.columns.slice(1), rows: result.rows.map((r) => r.slice(1)) }
              : result,
          },
        });
      } catch (e) {
        if (seq === rowsSeq) set({ rows: { status: "error", message: String(e) } });
      }
    },

    openInSql: () => {
      const { result, selected } = get();
      const candidate = result?.candidates[selected];
      if (!candidate) return;
      traceSeq++;
      rowsSeq++;
      set({ picked: null, ...reset });
      const sql = useSqlStore.getState();
      sql.setQuery(candidate.sql);
      sql.open();
      void sql.run(candidate.sql);
    },

    close: () => {
      traceSeq++;
      rowsSeq++;
      if (get().busy) cancelSql().catch(() => {});
      set({ picked: null, ...reset });
      // 写した表が占めるメモリとディスクを返す
      if (!useSqlStore.getState().isOpen) listSqlTables([]).catch(() => {});
    },
  };
});
