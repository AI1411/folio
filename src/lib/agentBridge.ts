import { cellAddress } from "./cellPassage";
import { useCommentStore } from "../stores/commentStore";
import { Redactor } from "./redact";
import { useSettingsStore } from "../stores/settingsStore";
import { groupByFile, isUnresolved, redactQuote, type Comment } from "./comments";

/** `folio mcp` から届いた依頼 (src-tauri/src/mcp.rs と対) */
export type AgentRequest =
  | { method: "list_comments"; params: { folders: string[]; include_resolved: boolean } }
  | { method: "resolve_comment"; params: { id: string; note: string } }
  | { method: "open_file"; params: { path: string; line: number | null } };

const MAX_NOTE = 2000;

function describe(comment: Comment) {
  const { id, filePath, place, quote, body, stale, resolved } = comment;
  return {
    id,
    path: filePath,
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
    ...(stale && { moved: true }),
    quote,
    comment: body,
    ...(resolved && { resolved: true, note: resolved.note }),
  };
}

const isIn = (path: string, folder: string) => path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** AI エージェントの依頼に答える。できなければ、エージェントに見せる理由を投げる */
export async function answerAgent(
  { method, params }: AgentRequest,
  open: (path: string, line: number | null) => Promise<boolean>
): Promise<unknown> {
  const store = useCommentStore.getState();
  switch (method) {
    case "list_comments": {
      // エージェントがファイルを書き換えた後でも、今の行番号を返す
      await store.refresh();
      const wanted = useCommentStore.getState().comments.filter((c) => params.include_resolved || isUnresolved(c));
      const { folders } = params;
      const listed = wanted.filter((c) => folders.length === 0 || folders.some((f) => isIn(c.filePath, f)));
      const redactor = useSettingsStore.getState().redactQuotes ? new Redactor() : null;
      const shown = redactor ? listed.map((c) => redactQuote(c, redactor)) : listed;
      return {
        comments: groupByFile(shown).flatMap(([, list]) => list.map(describe)),
        comments_in_other_folders: wanted.length - listed.length,
      };
    }
    case "resolve_comment":
      if (!store.resolve(params.id, params.note.trim().slice(0, MAX_NOTE))) {
        throw new Error("No comment has this id. The user may have removed it. Call list_comments again.");
      }
      return { resolved: params.id };
    case "open_file":
      if (!(await open(params.path, params.line))) throw new Error(`Folio could not open ${params.path}.`);
      return { opened: params.path, line: params.line };
    default:
      throw new Error("This version of Folio does not support the request. Ask the user to restart Folio.");
  }
}
