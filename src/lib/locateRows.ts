import { invoke } from "@tauri-apps/api/core";
import { parseRowAnchor, type RowAnchor } from "./cellPassage";
import type { Comment } from "./comments";
import { csvDelimiter } from "./csvDelimiter";

interface Located {
  rows: number[];
  cols: number[];
  start: [number, number];
}

/** 1 つの表に付けたコメントが、今どこにあるか。ファイルを読めなければ、そのまま返す */
export async function relocateCells(path: string, comments: Comment[]): Promise<Comment[]> {
  const anchors = comments.map((c) => (c.anchor === null ? null : parseRowAnchor(c.anchor)));
  const wanted = anchors.filter((a): a is RowAnchor => a !== null);
  if (wanted.length === 0) return comments;
  let found: (Located | null)[];
  try {
    found = await invoke<(Located | null)[]>("locate_rows", { path, delimiter: csvDelimiter(path), anchors: wanted });
  } catch {
    return comments;
  }
  let next = 0;
  return comments.map((comment, i) => {
    if (anchors[i] === null || comment.place.kind !== "cells") return comment;
    const located = found[next++];
    if (!located) return comment.stale ? comment : { ...comment, stale: true };
    const { place } = comment;
    const rows = located.rows.map((row) => row + 1);
    const moved = { rows, cols: located.cols, start: located.start };
    const same = (Object.keys(moved) as (keyof typeof moved)[]).every((k) => JSON.stringify(moved[k]) === JSON.stringify(place[k]));
    if (same && !comment.stale) return comment;
    return { ...comment, place: same ? place : { ...place, ...moved }, stale: false };
  });
}
