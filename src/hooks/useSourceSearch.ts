import { useEffect, useMemo } from "react";
import type { TextRange } from "../components/markdown/SourceEditor";
import { buildRegex } from "../lib/searchHighlight";
import { useSearchStore } from "../stores/searchStore";

const NO_MATCHES: TextRange[] = [];

/** ⌘F の検索語に当たる箇所を、入力欄の文字の位置で返す。件数は検索欄に知らせる */
export function useSourceSearch(content: string, enabled: boolean): TextRange[] {
  const query = useSearchStore((s) => (enabled && s.isOpen ? s.query : ""));
  const options = useSearchStore((s) => s.options);

  const matches = useMemo(() => {
    const regex = buildRegex(query, options);
    if (!regex) return NO_MATCHES;
    return Array.from(content.matchAll(regex))
      .filter((m) => m[0] !== "")
      .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  }, [content, query, options]);

  useEffect(() => {
    if (!enabled) return;
    // 編集で一致が増減しても、見ている一致から離れないようにする
    const { currentMatchIndex, setMatchCount, jump } = useSearchStore.getState();
    let index = Math.min(currentMatchIndex, Math.max(matches.length - 1, 0));
    if (jump?.place.kind === "line") {
      const { line } = jump.place;
      const found = matches.findIndex((m) => content.slice(0, m.start).split("\n").length - 1 === line);
      index = Math.max(found, 0);
    }
    setMatchCount(matches.length, index);
    // content は matches と一緒に変わる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, matches]);

  return matches;
}
