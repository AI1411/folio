import { useCallback, useRef } from "react";
import { markOfRow, positionsOfRows, type MarkKind } from "../lib/readMarks";
import { useReadMarksStore } from "../stores/readMarksStore";
import { showInfo } from "../stores/toastStore";
import { useMarkViewport } from "./useMarkViewport";

interface Options {
  tabId: string;
  /** 印を付けない表なら false */
  enabled?: boolean;
  /** 常に見えている行 (見出しや固定行) の数。位置は 0 から数える */
  fixedCount: number;
  /** スクロールする行のうち、表示順で index 番目の行の位置 */
  positionOf: (index: number) => number;
  /** その位置の行が、表示順で何番目か。絞り込みで隠れていれば -1 */
  indexOf: (position: number) => number;
  /** 表示順で index 番目の行。まだ読み込んでいなければ undefined */
  rowAt: (index: number) => string[] | undefined;
  onReveal: (index: number) => void;
}

/** 表の行に、前回読んだ後の変化の印を付ける */
export function useTableMarks({ tabId, enabled = true, fixedCount, positionOf, indexOf, rowAt, onReveal }: Options) {
  const marks = useReadMarksStore((s) => (enabled ? s.tabs[tabId] : undefined));
  /** 画面に出ている行の範囲 (表示順、終わりは含まない) を返す関数を、表から受け取る */
  const visibleRowsRef = useRef<(() => [number, number]) | null>(null);

  const reveal = (position: number) => {
    const target = marks ? Math.min(position, marks.total - 1) : position;
    if (target < fixedCount) return;
    const index = indexOf(target);
    if (index < 0) showInfo("絞り込みで隠れている行です。絞り込みを解除すると表示できます");
    else onReveal(index);
  };

  useMarkViewport(
    tabId,
    marks
      ? {
          visible: () => {
            const rows = Array.from({ length: fixedCount }, (_, i) => i);
            const [from, to] = visibleRowsRef.current?.() ?? [0, 0];
            for (let i = from; i < to; i++) if (rowAt(i)) rows.push(positionOf(i));
            return positionsOfRows(marks, rows);
          },
          idOf: (position) => {
            const index = position < fixedCount ? -1 : indexOf(Math.min(position, marks.total - 1));
            return rowAt(index)?.join("\u001f") ?? "";
          },
          reveal,
        }
      : null
  );

  const unreadOfRow = useCallback(
    (index: number): MarkKind | null => (marks ? markOfRow(marks, positionOf(index)) : null),
    [marks, positionOf]
  );
  const unreadOfFixed = useCallback(
    (index: number): MarkKind | null => (marks ? markOfRow(marks, index) : null),
    [marks]
  );
  return { unreadOfRow, unreadOfFixed, visibleRowsRef };
}
