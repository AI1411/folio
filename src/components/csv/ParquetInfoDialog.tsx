import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ParquetInfo } from "../../types";

const muted = { color: "var(--text-secondary)" };

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024, unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Parquet に書かれている列の型、圧縮方式、大きさ */
export function ParquetInfoDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [loaded, setLoaded] = useState<{ info: ParquetInfo | null; error: string | null }>({ info: null, error: null });
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    invoke<ParquetInfo>("parquet_info", { path })
      .then((info) => { if (!cancelled) setLoaded({ info, error: null }); })
      .catch((e) => { if (!cancelled) setLoaded({ info: null, error: String(e) }); });
    return () => { cancelled = true; };
  }, [path]);
  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const { info, error } = loaded;
  const total = (key: "compressed" | "uncompressed") => sizeLabel(info!.columns.reduce((sum, c) => sum + c[key], 0));
  const cell = "px-2 py-1 border-b align-top";
  const line = { borderColor: "var(--border-color)" };
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(0,0,0,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Parquet の情報"
        className="rounded-xl shadow-2xl flex flex-col w-[46rem] max-w-[90vw] max-h-[80vh]"
        style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-2 px-5 pt-4 pb-2">
          <h2 className="font-semibold flex-1">Parquet の情報</h2>
          <button ref={closeRef} aria-label="閉じる" className="px-2" style={muted} onClick={onClose}>×</button>
        </div>
        {error && <div role="alert" className="px-5 pb-4 text-xs break-words" style={{ color: "var(--danger)" }}>{error}</div>}
        {!info && !error && <div className="px-5 pb-4 text-xs" style={muted}>読み込み中…</div>}
        {info && (
          <>
            <p className="px-5 pb-2 text-xs" style={muted}>
              {info.rows.toLocaleString()} 行、{info.columns.length.toLocaleString()} 列、行グループ {info.row_groups.toLocaleString()} 個。
              圧縮後 {total("compressed")}、展開すると {total("uncompressed")}
              {info.created_by && <><br />書き出した道具: {info.created_by}</>}
            </p>
            <div className="overflow-auto px-5 pb-4 text-xs">
              <table className="w-full border-collapse text-left">
                <thead style={muted}>
                  <tr>
                    {["列", "型", "空の値", "圧縮", "圧縮後", "展開後"].map((h, i) => (
                      <th key={h} scope="col" className={`${cell} font-normal whitespace-nowrap ${i > 3 ? "text-right" : ""}`} style={line}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {info.columns.map((c) => (
                    <tr key={c.name}>
                      <th scope="row" className={`${cell} font-medium break-all`} style={line}>{c.name}</th>
                      <td className={cell} style={line}>{c.type}</td>
                      <td className={`${cell} whitespace-nowrap`} style={line}>{c.nullable ? "あり得る" : "なし"}</td>
                      <td className={cell} style={line}>{c.compression === "UNCOMPRESSED" ? "なし" : c.compression}</td>
                      <td className={`${cell} text-right tabular-nums whitespace-nowrap`} style={line}>{sizeLabel(c.compressed)}</td>
                      <td className={`${cell} text-right tabular-nums whitespace-nowrap`} style={line}>{sizeLabel(c.uncompressed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
