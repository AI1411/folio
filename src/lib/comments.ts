import { cellAddress, cellsLabel, parseCellsPlace, redactCells } from "./cellPassage";
import type { Redactor } from "./redact";
import type { ReviewScope } from "../types";
import type { PassagePlace } from "./passage";

export interface Comment {
  id: string;
  filePath: string;
  place: PassagePlace;
  quote: string;
  body: string;
  /** 付けたときの元の行。ファイルが書き換わった後に、同じ行を探し直すのに使う。行が無い場所なら null */
  anchor: string | null;
  /** 付けた行がファイルから無くなり、今の場所が分からない */
  stale: boolean;
  /** 対応済みなら、AI エージェントが残した、したことの説明。空のこともある */
  resolved?: { note: string };
}

export const isUnresolved = (comment: Comment) => !comment.resolved;

const ANCHOR_LINES = 50;
const QUOTE_LINES = 12;

const splitLines = (text: string) => text.split(/\r?\n/);

/** 場所の目印として残す行 */
export function anchorOf(source: string, place: PassagePlace): string | null {
  if (place.kind !== "lines") return null;
  const to = Math.min(place.to, place.from - 1 + ANCHOR_LINES);
  return splitLines(source).slice(place.from - 1, to).join("\n");
}

/** 今のファイルの中で、コメントを付けた行を探す。同じ行が複数あれば、元の場所に一番近いものにする */
export function relocate(comment: Comment, source: string): Pick<Comment, "place" | "stale"> {
  const { place, anchor } = comment;
  if (place.kind !== "lines" || anchor === null) return { place, stale: false };
  const lines = splitLines(source);
  const wanted = anchor.split("\n");
  let found = -1;
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (found >= 0 && Math.abs(i + 1 - place.from) >= Math.abs(found + 1 - place.from)) continue;
    if (wanted.every((line, k) => lines[i + k] === line)) found = i;
  }
  if (found < 0) return { place, stale: true };
  const moved = found + 1 - place.from;
  return { place: moved === 0 ? place : { ...place, from: found + 1, to: place.to + moved }, stale: false };
}

/** 引用の中の秘密を伏せる。同じ値には同じ印を付けるため、1 度に渡すものには同じ redactor を使う */
export function redactQuote(comment: Comment, redactor: Redactor): Comment {
  const { place, quote } = comment;
  return { ...comment, quote: place.kind === "cells" ? redactCells(place, redactor) : redactor.text(quote) };
}

const lineRange = ({ from, to }: { from: number; to: number }) => (from === to ? `${from}` : `${from}-${to}`);

export function placeLabel(place: PassagePlace): string {
  if (place.kind === "page") return `${place.page} ページ`;
  if (place.kind === "none") return "";
  if (place.kind === "cells") return (place.sheet ? `${place.sheet} · ` : "") + cellsLabel(place);
  if (place.kind === "old_lines") {
    const of = place.scope?.kind === "commit" ? `コミット ${place.scope.short} で` : "";
    return place.after ? `${place.base} の ${lineRange(place)} 行目` : `${of}変わる前の ${lineRange(place)} 行目`;
  }
  return place.from === place.to ? `${place.from} 行目` : `${place.from}〜${place.to} 行目`;
}

const position = ({ place }: Comment) =>
  place.kind === "lines" || place.kind === "old_lines"
    ? place.from
    : place.kind === "page"
      ? place.page
      : place.kind === "cells"
        ? place.rows[0]
        : Infinity;

/** ファイルごとに、付けた順ではなく上から並べる */
export function groupByFile(comments: Comment[]): [string, Comment[]][] {
  const groups = new Map<string, Comment[]>();
  for (const c of comments) groups.set(c.filePath, [...(groups.get(c.filePath) ?? []), c]);
  return [...groups].map(([path, list]) => [path, list.sort((a, b) => position(a) - position(b))]);
}

/** 開いているフォルダの中なら、そこからの相対パス */
export function shortPath(path: string, root: string | null): string {
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

function reference({ place, stale }: Comment, path: string, root: string | null): string {
  if (place.kind === "page") return `${path} の ${place.page} ページ`;
  if (place.kind === "none") return path;
  const doubt = "（その後に書き換わったため、行番号はずれている可能性があります）";
  if (place.kind === "cells") {
    const address = place.sheet !== null && cellAddress(place);
    const where = place.sheet === null ? "の" : `のシート「${place.sheet}」の${address ? ` ${address}、` : ""}`;
    const count = place.sheet === null ? "（行番号は見出しの行を除いて数えたもの）" : "";
    return `${path} ${where} ${cellsLabel(place, true)}${count}${stale ? doubt : ""}`;
  }
  if (place.kind === "old_lines" && place.after) {
    return `${path} の、${placeLabel(place)}（今のファイルの行番号ではありません）`;
  }
  if (place.kind === "old_lines") {
    const old = place.path ? `。当時のパスは ${shortPath(place.path, root)}` : "";
    return `${path} の、${placeLabel(place)}（${place.base} での行番号${old}。今のファイルの行番号ではありません）`;
  }
  return `${path}:${lineRange(place)}${stale ? doubt : ""}`;
}

/** コメントをまとめて、AI エージェントに貼り付ける指示にする */
export function formatPrompt(comments: Comment[], root: string | null): string {
  const all = groupByFile(comments).flatMap(([, list]) => list);
  const relative = root !== null && all.some((c) => shortPath(c.filePath, root) !== c.filePath);
  const intro = `以下の ${all.length} 件のコメントに対応してください。「>」の行は、コメントを付けた箇所の引用です。`;
  const parts = all.map((c, i) => {
    const quote = splitLines(c.quote);
    // 表の引用は、作るときに行数を抑えてある
    const limit = c.place.kind === "cells" ? Infinity : QUOTE_LINES;
    const shown = quote.slice(0, limit).map((line) => `> ${line}`.trimEnd());
    if (quote.length > limit) shown.push(`> …（全 ${quote.length} 行）`);
    return `## ${i + 1}. ${reference(c, shortPath(c.filePath, root), root)}\n\n${shown.join("\n")}\n\n${c.body.trim()}`;
  });
  return [relative ? `${intro}\nパスは ${root} からの相対パスです。` : intro, ...parts].join("\n\n") + "\n";
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** 保存しておいた、変更のレビューの範囲。working や不正なものは null */
function parseScope(v: unknown): ReviewScope | null {
  if (!isObject(v)) return null;
  const { kind, base, id, short, subject } = v;
  if (kind === "branch" && (base === null || typeof base === "string")) return { kind, base };
  if (kind !== "commit" || typeof id !== "string" || typeof short !== "string") return null;
  return { kind, id, short, subject: typeof subject === "string" ? subject : "", is_merge: v.is_merge === true };
}
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;

function parsePlace(v: unknown): PassagePlace {
  if (isObject(v) && isCount(v.from) && isCount(v.to) && v.to >= v.from) {
    const { from, to, base, path } = v;
    if (v.kind === "lines") return { kind: "lines", from, to };
    if (v.kind === "old_lines" && typeof base === "string") {
      const scope = parseScope(v.scope);
      return {
        kind: "old_lines", from, to, base,
        path: typeof path === "string" ? path : null,
        ...(v.after === true && { after: true }),
        ...(scope && { scope }),
      };
    }
  }
  if (isObject(v) && v.kind === "cells") return parseCellsPlace(v) ?? { kind: "none" };
  if (isObject(v) && v.kind === "page" && isCount(v.page)) return { kind: "page", page: v.page };
  return { kind: "none" };
}

/** 保存しておいたコメントを検査し、不正なものは捨てる */
export function parseComments(value: unknown): Comment[] {
  return (Array.isArray(value) ? value : []).flatMap((v: unknown): Comment[] => {
    if (!isObject(v)) return [];
    const { id, filePath, quote, body, anchor } = v;
    if (typeof id !== "string" || typeof filePath !== "string") return [];
    if (typeof quote !== "string" || typeof body !== "string") return [];
    return [
      {
        id,
        filePath,
        quote,
        body,
        place: parsePlace(v.place),
        anchor: typeof anchor === "string" ? anchor : null,
        stale: v.stale === true,
        ...(isObject(v.resolved) && { resolved: { note: typeof v.resolved.note === "string" ? v.resolved.note : "" } }),
      },
    ];
  });
}
