import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { toCreateTable, toTypeScript } from "../lib/schemaText";
import { closeSchema, useSchemaStore } from "../stores/schemaStore";
import { showError, showInfo } from "../stores/toastStore";

/** これより長い定義は、画面が重くならないよう途中までにする。コピーでは全部を取り出せる */
const MAX_SHOWN = 50_000;

type Kind = "ts" | "sql";
const KINDS: Array<{ id: Kind; label: string }> = [
  { id: "ts", label: "TypeScript の型" },
  { id: "sql", label: "CREATE TABLE" },
];

/** データ全体から作った、型とテーブルの定義。コピーする前にここで確かめる */
export function SchemaDialog() {
  const open = useSchemaStore((s) => s.open);
  const [kind, setKind] = useState<Kind>("ts");
  const closeRef = useRef<HTMLButtonElement>(null);
  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSchema();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);
  if (!open) return null;

  const { schema, name, error } = open;
  let text: string | null = null;
  const notes: string[] = [];
  if (schema && kind === "ts") {
    text = toTypeScript(schema, name);
    notes.push(...schema.notes);
    if (!schema.shape) notes.push("1 行分の型です。空のセルは null としています");
  } else if (schema?.columns) {
    text = toCreateTable(schema.columns, schema.rows, name);
    notes.push(`SQLite の文です。${schema.rows.toLocaleString()} 行すべてを調べ、空の値が無い列を NOT NULL にしています`);
    if (schema.shape) notes.push("「表」の表示と同じ列にしています。数字だけの文字列は、数値の列になります");
  }
  const message = error ?? (schema ? schema.no_table : "データ全体を調べています…");

  const copy = (value: string) =>
    copyText(value).then(
      () => showInfo("コピーしました"),
      (e) => showError(`コピーできませんでした: ${String(e)}`)
    );
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(0,0,0,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && closeSchema()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="型とテーブルの定義"
        className="rounded-xl shadow-2xl flex flex-col w-[42rem] max-w-[90vw] max-h-[80vh]"
        style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-2 px-5 pt-4">
          {KINDS.map(({ id, label }) => (
            <button
              key={id}
              aria-pressed={kind === id}
              className="px-3 h-7 rounded border text-xs"
              style={{
                borderColor: kind === id ? "var(--accent)" : "var(--border)",
                color: kind === id ? "var(--accent)" : "var(--text-secondary)",
              }}
              onClick={() => setKind(id)}
            >
              {label}
            </button>
          ))}
          <span className="ml-auto text-xs truncate" style={{ color: "var(--text-secondary)" }}>{name}</span>
        </div>
        <div className="flex-1 min-h-0 flex flex-col px-5 py-3 gap-2">
          {text === null ? (
            <p role={error ? "alert" : "status"} className="text-sm py-6">{message}</p>
          ) : (
            <>
              <pre
                className="p-3 text-xs rounded border whitespace-pre select-text overflow-auto"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-primary)" }}
              >
                {text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text}
              </pre>
              {notes.map((note) => (
                <p key={note} className="text-xs" style={{ color: "var(--text-secondary)" }}>{note}</p>
              ))}
            </>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t text-xs" style={{ borderColor: "var(--border)" }}>
          <button ref={closeRef} className="px-3 h-7 rounded border" style={{ borderColor: "var(--border)" }} onClick={closeSchema}>
            閉じる
          </button>
          <button
            className="px-3 h-7 rounded font-medium disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            disabled={text === null}
            onClick={() => text !== null && void copy(text)}
          >
            コピー
          </button>
        </div>
      </div>
    </div>
  );
}
