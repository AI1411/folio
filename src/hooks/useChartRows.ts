import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import type { ChartTable } from "../lib/chart";
import type { CsvChunk, CsvData } from "../types";

/** 一度にグラフにする行の数 */
export const MAX_CHART_ROWS = 50_000;

/**
 * CSV をグラフにするための行。ordered は並べ替えか絞り込みをした行で、無ければファイルの順。
 * 画面にまだ読み込んでいない行は、ファイルから読む
 */
export function useChartRows(
  { path, delimiter }: { path: string; delimiter: string | null },
  data: CsvData | null,
  ordered: string[][] | null,
  active: boolean
): { table: ChartTable | null; partial: string | null; error: string | null } {
  const [read, setRead] = useState<{ data: CsvData; rows: string[][] | null; error: string | null } | null>(null);
  const total = ordered ? ordered.length : (data?.meta.total_rows ?? 0);
  const wanted = Math.min(total, MAX_CHART_ROWS);
  const inHand = ordered ?? data?.rows ?? [];
  const isRead = read !== null && read.data === data;
  const needed = active && data !== null && !isRead && inHand.length < wanted;

  useEffect(() => {
    if (!needed || !data) return;
    let cancelled = false;
    invoke<CsvChunk>("read_csv_chunk", { path, delimiter, offset: 0, limit: wanted })
      .then(({ rows }) => { if (!cancelled) setRead({ data, rows, error: null }); })
      .catch((e) => { if (!cancelled) setRead({ data, rows: null, error: String(e) }); });
    return () => { cancelled = true; };
  }, [needed, path, delimiter, wanted, data]);

  const source = inHand.length >= wanted ? inHand : isRead ? read.rows : null;
  const headers = data?.headers;
  const table = useMemo(
    () => (active && headers && source ? { columns: headers, rows: source.length > wanted ? source.slice(0, wanted) : source } : null),
    [active, headers, source, wanted]
  );
  return {
    table,
    partial: total > wanted ? `先頭の ${wanted.toLocaleString()} 行だけのグラフです（全 ${total.toLocaleString()} 行）` : null,
    error: isRead ? read.error : null,
  };
}
