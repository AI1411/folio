import { useEffect, useRef } from "react";
import { copyText } from "../lib/clipboard";
import type { ReadingPart } from "../lib/decodeValue";
import { useDecodeStore } from "../stores/decodeStore";
import { showError, showInfo } from "../stores/toastStore";

/** これより長い中身は、画面が重くならないよう途中までにする。コピーでは全部を取り出せる */
const MAX_SHOWN = 20_000;

const close = () => useDecodeStore.setState({ readings: null });

function Part({ label, text }: ReadingPart) {
  const copy = () =>
    copyText(text).then(
      () => showInfo("コピーしました"),
      (e) => showError(`コピーできませんでした: ${String(e)}`)
    );
  return (
    <div>
      <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
        {label}
        <button
          className="px-2 h-6 rounded border"
          style={{ borderColor: "var(--border)" }}
          aria-label={`${label}をコピー`}
          onClick={() => void copy()}
        >
          コピー
        </button>
      </div>
      <pre
        className="mt-1 p-2 text-xs rounded border whitespace-pre-wrap break-all select-text max-h-64 overflow-auto"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-primary)" }}
      >
        {text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text}
      </pre>
    </div>
  );
}

/** 選んだ JWT や Base64、UNIX 時刻の中身 */
export function DecodeDialog() {
  const readings = useDecodeStore((s) => s.readings);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!readings) return;
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [readings]);
  if (!readings) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(0,0,0,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="読み解いた値"
        className="rounded-xl shadow-2xl flex flex-col w-[36rem] max-w-[90vw] max-h-[80vh]"
        style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border)" }}
      >
        <div className="flex-1 overflow-auto p-5 space-y-6">
          {readings.length > 1 && (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>読み方が {readings.length} 通りあります</p>
          )}
          {readings.map(({ kind, title, parts, notes, warning }) => (
            <section key={kind} className="space-y-3">
              <h2 className="text-base font-semibold">{title}</h2>
              {warning && <p className="text-sm font-semibold" style={{ color: "var(--danger)" }}>{warning}</p>}
              {notes.map((note) => (
                <p key={note} className="text-xs" style={{ color: "var(--text-secondary)" }}>{note}</p>
              ))}
              {parts.map((part) => <Part key={part.label} {...part} />)}
            </section>
          ))}
        </div>
        <div className="flex items-center px-5 py-3 border-t text-xs" style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}>
          この Mac の中だけで読んでいます。外部には送りません
          <button ref={closeRef} className="ml-auto px-3 h-7 rounded border" style={{ borderColor: "var(--border)" }} onClick={close}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
