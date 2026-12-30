import { ESC, parseAnsiLine, stripAnsi } from "./ansi";
import { parseLogLine, type LogLevel } from "./textFormats";

/** 表示するレベルの下限。null ならすべて */
export type MinLevel = Exclude<LogLevel, "debug"> | null;

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** 字下げした行や閉じ括弧など、前の行の続きに見える行 */
const CONTINUATION = /^(?:\s|[)\]}]|Caused by\b|Traceback\b|\.\.\. |$)/;

/** 1 件のログ。スタックトレースなどの続きの行を含む */
export interface LogEntry {
  /** 最初の行と、最後の行の次 (0 始まり) */
  start: number;
  end: number;
  /** 最初の行。端末の書式は除いてある */
  head: string;
  level: LogLevel | null;
  /** 行頭の時刻 (無ければ空文字) */
  timestamp: string;
}

export const plainLine = (raw: string) => (raw.includes(ESC) || raw.includes("\r") ? stripAnsi(raw) : raw);

/** 行を 1 件ずつのログに分ける */
export function logEntries(lines: string[]): LogEntry[] {
  const entries: LogEntry[] = [];
  lines.forEach((raw, i) => {
    // ファイルの最後の改行の後ろは、行として見せない
    if (raw === "" && i === lines.length - 1) return;
    const head = plainLine(raw);
    const { level, timestamp } = parseLogLine(head);
    const prev = entries[entries.length - 1];
    // 時刻の付いたログでは、時刻の無い行を、複数行にわたるメッセージの続きとみなす
    const continues = timestamp === "" && (CONTINUATION.test(head) || (prev?.timestamp && level === null));
    if (continues && prev) prev.end = i + 1;
    // 途中から始まるログの先頭にある続きの行は、レベルの分からない 1 件にする
    else entries.push({ start: i, end: i + 1, head, level: continues ? null : level, timestamp });
  });
  return entries;
}

export const isAtLevel = (level: LogLevel | null, min: MinLevel) =>
  min === null || (level !== null && RANK[level] >= RANK[min]);

/** 行ごとに、指定したレベル以上かどうか。続きの行は、元の行に合わせる */
export function linesAtLevel(lines: string[], min: Exclude<MinLevel, null>): boolean[] {
  const shown = lines.map(() => false);
  for (const { start, end, level } of logEntries(lines)) {
    if (isAtLevel(level, min)) shown.fill(true, start, end);
  }
  return shown;
}

/** 行ごとの、前の行から続いている端末の書式。端末向けの出力でなければ null */
export function openFormats(text: string, lines: string[]): string[] | null {
  if (!text.includes(ESC) && !/\r[^\n]/.test(text)) return null;
  let open = "";
  return lines.map((line) => {
    const before = open;
    if (line.includes(ESC)) open = parseAnsiLine(line, open).close;
    return before;
  });
}
