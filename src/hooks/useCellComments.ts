import { useMemo } from "react";
import { isUnresolved } from "../lib/comments";
import { useCommentStore } from "../stores/commentStore";

/** 表のセルにコメントが付いているかを返す関数。rowNumber は左端に出す行番号。1 つも無ければ undefined */
export function useCellComments(
  filePath: string | null,
  sheet: string | null
): ((rowNumber: number, col: number) => boolean) | undefined {
  const comments = useCommentStore((s) => s.comments);
  return useMemo(() => {
    const cells = new Set<string>();
    for (const { filePath: path, place, stale } of comments.filter(isUnresolved)) {
      if (path !== filePath || place.kind !== "cells" || place.sheet !== sheet || stale) continue;
      for (const row of place.rows) for (const col of place.cols) cells.add(`${row}:${col}`);
    }
    return cells.size > 0 ? (rowNumber, col) => cells.has(`${rowNumber}:${col}`) : undefined;
  }, [comments, filePath, sheet]);
}
