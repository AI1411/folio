import { SQLITE_EXTENSIONS } from "../lib/fileCommands";
import { TEXT_EXTENSIONS } from "../lib/textFormats";

interface FileType {
  label: string;
  color: string;
}

const IMAGE_EXTS = [
  "heic", "heif", "jpg", "jpeg", "png", "webp", "avif", "tif", "tiff", "gif", "bmp",
  "raw", "psd", "svg", "ico",
];

export function getFileType(filePath: string): FileType {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "csv" || ext === "tsv") return { label: ext.toUpperCase(), color: "#4ade80" };
  if (ext === "parquet") return { label: "PQ", color: "#4ade80" };
  if (ext === "pdf") return { label: "PDF", color: "#f87171" };
  if (ext === "md" || ext === "markdown") return { label: "MD", color: "#60a5fa" };
  if (ext === "xlsx" || ext === "xls") return { label: "XLS", color: "#2dd4bf" };
  if (SQLITE_EXTENSIONS.includes(ext)) return { label: "DB", color: "#fb923c" };
  if (IMAGE_EXTS.includes(ext)) return { label: "IMG", color: "#c084fc" };
  if (TEXT_EXTENSIONS.some((e) => e === ext)) {
    return { label: ext === "json" ? "JSON" : ext === "log" ? "LOG" : "TXT", color: "#fbbf24" };
  }
  return { label: "FILE", color: "#a8a29e" };
}

export function FileTypeIcon({ filePath }: { filePath: string }) {
  const { label, color } = getFileType(filePath);
  return (
    <span
      aria-hidden
      className="inline-flex items-center justify-center shrink-0 rounded font-bold leading-none"
      style={{
        width: 22,
        height: 16,
        fontSize: 8,
        letterSpacing: "0.02em",
        // 明るいテーマでは、薄い背景の上でも読めるように文字を濃くする
        color: `color-mix(in srgb, ${color} var(--badge-ink), black)`,
        backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
      }}
    >
      {label}
    </span>
  );
}
