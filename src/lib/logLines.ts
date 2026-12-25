import { ESC, parseAnsiLine, stripAnsi } from "./ansi";
import { parseLogLine, type LogLevel } from "./textFormats";

/** 表示するレベルの下限。null ならすべて */
export type MinLevel = Exclude<LogLevel, "debug"> | null;

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** 字下げした行や閉じ括弧など、前の行の続きに見える行 */
const CONTINUATION = /^(?:\s|[)\]}]|Caused by\b|Traceback\b|\.\.\. |$)/;

/** 行ごとに、指定したレベル以上かどうか。スタックトレースなどの続きの行は、元の行に合わせる */
export function linesAtLevel(lines: string[], min: Exclude<MinLevel, null>): boolean[] {
  let level: LogLevel | null = null;
  let timed = false;
  return lines.map((raw, i) => {
    // ファイルの最後の改行の後ろは、行として見せない
    if (raw === "" && i === lines.length - 1) return false;
    const line = raw.includes(ESC) || raw.includes("\r") ? stripAnsi(raw) : raw;
    const parsed = parseLogLine(line);
    // 時刻の付いたログでは、時刻の無い行を、複数行にわたるメッセージの続きとみなす
    const continues = parsed.timestamp === "" && (CONTINUATION.test(line) || (timed && parsed.level === null));
    if (!continues) {
      level = parsed.level;
      timed = parsed.timestamp !== "";
    }
    return level !== null && RANK[level] >= RANK[min];
  });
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
