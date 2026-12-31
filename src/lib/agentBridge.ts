import { isInFolders, placeFields } from "./agentPlace";
import { listTables, queryTables } from "./agentTables";
import { currentView } from "./agentView";
import { useCommentStore } from "../stores/commentStore";
import { Redactor } from "./redact";
import { useSettingsStore } from "../stores/settingsStore";
import { groupByFile, isUnresolved, redactQuote, type Comment } from "./comments";

/** `folio mcp` から届いた依頼 (src-tauri/src/mcp.rs と対) */
export type AgentRequest =
  | { method: "list_comments"; params: { folders: string[]; include_resolved: boolean } }
  | { method: "resolve_comment"; params: { id: string; note: string } }
  | { method: "open_file"; params: { path: string; line: number | null } }
  | { method: "get_view"; params: { folders: string[] } }
  | { method: "list_tables"; params: { folders: string[]; table: string | null } }
  | { method: "query_tables"; params: { folders: string[]; sql: string; max_rows: number | null } };

const MAX_NOTE = 2000;

function describe(comment: Comment) {
  const { id, filePath, place, quote, body, stale, resolved } = comment;
  return {
    id,
    path: filePath,
    ...placeFields(place),
    ...(stale && { moved: true }),
    quote,
    comment: body,
    ...(resolved && { resolved: true, note: resolved.note }),
  };
}

/** 見ている場所や表の中身は、コメントとは別に許しているときだけ渡す */
function requireViewAccess(): void {
  if (useSettingsStore.getState().agentView) return;
  throw new Error(
    "The user has not allowed agents to see what is open in Folio. Ask the user to turn on " +
      "設定 (⌘,) → AI 連携 → 「見ている場所と、開いている表の中身も渡す」."
  );
}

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
      const listed = wanted.filter((c) => folders.length === 0 || isInFolders(c.filePath, folders));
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
    case "get_view":
      requireViewAccess();
      return currentView(params.folders);
    case "list_tables":
      requireViewAccess();
      return listTables(params.folders, params.table);
    case "query_tables":
      requireViewAccess();
      return queryTables(params.folders, params.sql, params.max_rows);
    default:
      throw new Error("This version of Folio does not support the request. Ask the user to restart Folio.");
  }
}
