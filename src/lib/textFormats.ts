/** テキストとして開く拡張子。Rust の TEXT_EXTENSIONS (text_commands.rs) と同じ内容にする (テストで照合している) */
export const TEXT_EXTENSIONS = [
  "txt", "log", "json", "jsonc", "json5", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", "conf", "cfg", "env", "xml", "html", "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "rs", "go", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "diff", "patch", "lock",
] as const;

/** 拡張子 → shiki の言語名。ここに無い拡張子は色付けしない */
const LANG_BY_EXT: Record<string, string> = {
  json: "json", jsonc: "jsonc", json5: "json5", jsonl: "json", ndjson: "json",
  yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", conf: "ini", cfg: "ini", env: "ini",
  xml: "xml", html: "html", htm: "html", css: "css", scss: "scss",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", php: "php",
  sh: "bash", bash: "bash", zsh: "bash", sql: "sql", diff: "diff", patch: "diff",
};

export function extensionOf(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop() ?? "";
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

export function languageFor(filePath: string): string | null {
  return LANG_BY_EXT[extensionOf(filePath)] ?? null;
}

export function isJsonPath(filePath: string): boolean {
  return extensionOf(filePath) === "json";
}

/** 表で表示でき、SQL の表にもなり得る JSON か。中身が表の形かは、読んでみるまで分からない */
export function isJsonTablePath(filePath: string): boolean {
  return ["json", "jsonl", "ndjson"].includes(extensionOf(filePath));
}

/** 整形できる JSON ならインデント付きの文字列を返す。そうでなければ null */
export function prettyJson(text: string): string | null {
  try {
    const pretty = JSON.stringify(JSON.parse(text), null, 2);
    return pretty === text ? null : pretty;
  } catch {
    return null;
  }
}

export type LogLevel = "error" | "warn" | "info" | "debug";

const LEVEL_PATTERN = /\b(FATAL|CRIT(?:ICAL)?|ERROR|ERR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i;
/** JSON で書かれたログのレベル。pino は数字 (30 が info) で書く */
const JSON_LEVEL_PATTERN = /^\s*\{.*?"(?:level|severity|lvl)"\s*:\s*(?:"(\w+)"|(\d+))/;
const PINO_LEVELS: Record<string, string> = { 10: "TRACE", 20: "DEBUG", 30: "INFO", 40: "WARN", 50: "ERROR", 60: "FATAL" };
const TIMESTAMP_PATTERN = /^\s*\[?\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?/;

export interface LogLine {
  level: LogLevel | null;
  /** 行頭の時刻 (無ければ空文字) */
  timestamp: string;
  rest: string;
}

/** ログ 1 行をレベルと時刻に分ける */
export function parseLogLine(line: string): LogLine {
  const timestamp = TIMESTAMP_PATTERN.exec(line)?.[0] ?? "";
  const rest = line.slice(timestamp.length);
  const json = JSON_LEVEL_PATTERN.exec(rest);
  const word = (json ? (json[1] ?? PINO_LEVELS[json[2]]) : LEVEL_PATTERN.exec(rest)?.[1])?.toUpperCase();
  let level: LogLevel | null = null;
  if (word) {
    if (/^(FATAL|CRIT|ERR)/.test(word)) level = "error";
    else if (word.startsWith("WARN")) level = "warn";
    else if (word === "INFO") level = "info";
    else if (/^(DEBUG|TRACE)/.test(word)) level = "debug";
  }
  return { level, timestamp, rest };
}

export function isLogPath(filePath: string): boolean {
  return extensionOf(filePath) === "log";
}
