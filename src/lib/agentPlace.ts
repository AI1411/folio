import { cellAddress } from "./cellPassage";
import type { PassagePlace } from "./passage";

const isIn = (path: string, folder: string) => path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** どれかのフォルダの中か。フォルダを 1 つも渡されなければ、中とはみなさない */
export const isInFolders = (path: string, folders: string[]) => folders.some((folder) => isIn(path, folder));

/** エージェントに渡す、場所の項目 */
export function placeFields(place: PassagePlace): {
  page?: number;
  line?: number;
  end_line?: number;
  side?: "before" | "after";
  base?: string;
  commit?: string;
  path_before?: string;
  sheet?: string;
  cells?: string;
  rows?: number[];
  total_rows?: number;
  whole_rows?: boolean;
  columns?: string[];
} {
  return {
    ...(place.kind === "page" && { page: place.page }),
    ...(place.kind === "lines" && { line: place.from, end_line: place.to }),
    ...(place.kind === "old_lines" && {
      side: place.after ? "after" : "before",
      base: place.base,
      ...(place.scope?.kind === "commit" && { commit: place.scope.id }),
      ...(place.path && { path_before: place.path }),
      line: place.from,
      end_line: place.to,
    }),
    ...(place.kind === "cells" && {
      ...(place.sheet !== null && { sheet: place.sheet, cells: cellAddress(place) ?? undefined }),
      rows: place.rows.map((n) => n + place.start[0]),
      ...(place.totalRows > place.rows.length && { total_rows: place.totalRows }),
      ...(place.whole ? { whole_rows: true } : { columns: place.columns }),
    }),
  };
}
