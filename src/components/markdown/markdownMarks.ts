import { useEffect, useMemo } from "react";
import { hashUnit, type UnreadMarks } from "../../lib/readMarks";
import { useReadMarksStore } from "../../stores/readMarksStore";

/** Markdown の印。空行は比べないので、比べた行の番号 (unit) とファイルの行番号 (line) は異なる */
export interface MarkdownMarks {
  tabId: string;
  unread: UnreadMarks;
  lineCount: number;
  lineOfUnit: number[];
  /** その位置を表示する行 */
  lineAt: (position: number) => number;
  idOf: (position: number) => unknown;
}

/**
 * 表示中の Markdown を、前回読んだ内容と比べる。
 * takeOwnEdit は、raw がこのアプリで保存した内容かどうかを返す。
 */
export function useMarkdownMarks(
  tabId: string,
  filePath: string,
  raw: string | null,
  takeOwnEdit: (raw: string) => boolean
): MarkdownMarks | null {
  const unread = useReadMarksStore((s) => s.tabs[tabId]);
  const compared = useMemo(() => {
    if (raw === null) return null;
    const lines = raw.split("\n");
    const lineOfUnit = lines.flatMap((line, i) => (line.trim() ? [i] : []));
    return { lineCount: lines.length, lineOfUnit, units: lineOfUnit.map((i) => hashUnit(lines[i].trimEnd())) };
  }, [raw]);

  useEffect(() => {
    if (!compared || raw === null) return;
    const target = { path: filePath, part: "" };
    void useReadMarksStore.getState().load(tabId, target, { units: compared.units }, takeOwnEdit(raw));
  }, [tabId, filePath, raw, compared, takeOwnEdit]);

  return useMemo(() => {
    if (!unread || !compared || unread.total !== compared.units.length) return null;
    if (unread.changed.length === 0 && unread.removed.length === 0) return null;
    const { lineCount, lineOfUnit, units } = compared;
    return {
      tabId,
      unread,
      lineCount,
      lineOfUnit,
      lineAt: (position) => lineOfUnit[Math.min(position, lineOfUnit.length - 1)] ?? 0,
      idOf: (position) => units[position],
    };
  }, [tabId, unread, compared]);
}
