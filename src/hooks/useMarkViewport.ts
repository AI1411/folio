import { useEffect } from "react";
import { registerViewport, type MarkViewport } from "../lib/readMarks";

/** 表示中のビューアを、変化の印の窓口として登録する。null なら登録しない */
export function useMarkViewport(tabId: string, viewport: MarkViewport | null): void {
  // 描画のたびに、最新の表示を見る関数に差し替える
  useEffect(() => (viewport ? registerViewport(tabId, viewport) : undefined));
}
