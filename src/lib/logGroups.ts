import { isAtLevel, logEntries, plainLine, type LogEntry, type MinLevel } from "./logLines";
import type { LogLevel } from "./textFormats";

/** ID、時刻、数値だけが違うログの集まり */
export interface LogGroup {
  key: string;
  level: LogLevel | null;
  /** 代表の行。時刻は除いてある */
  sample: string;
  /** スタックトレースに書かれた例外など、続きの行のうち見分けに使ったもの */
  detail: string | null;
  entries: { line: number; time: string; text: string }[];
}

export type GroupOrder = "count" | "latest";

const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const WORD_WITH_DIGIT = /[A-Za-z]*\d[A-Za-z0-9]*/g;
const ANY = "#";

/** 数字を含む語のうち、変わる部分を # にする */
function maskWord(word: string): string {
  // 0x1f や a1b2c3 のような 16 進数やでたらめな文字は、前半の文字にも意味が無い
  if (/^0x/i.test(word) || /^[0-9a-f]{4,}$/i.test(word)) return ANY;
  const amount = /^\d+(?:(ns|us|ms|s|m|h|d|[kmgt]i?b|k|px)?)$/i.exec(word);
  if (amount) return ANY + (amount[1] ?? "");
  const named = /^([A-Za-z]+)\d+$/.exec(word);
  return named ? named[1] + ANY : ANY;
}

/** 文面を比べるために、ID、時刻、数値を # に置き換える */
export function maskValues(text: string): string {
  return text
    .replace(UUID, ANY)
    .replace(EMAIL, ANY)
    .replace(WORD_WITH_DIGIT, maskWord)
    // 1.5 と 2、1,234 と 5、IP アドレス、時刻を同じに扱う
    .replace(/#(?:[.,:]#)+/g, ANY)
    .replace(/\s+/g, " ")
    .trim();
}

const MESSAGE_KEYS = ["message", "msg", "error", "err", "event"];
const TIME_KEYS = ["time", "timestamp", "ts", "@timestamp", "datetime", "date"];

function jsonTime(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "number") return "";
  // 秒かミリ秒。1e11 ミリ秒は 1973 年、1e11 秒は 5138 年
  const date = new Date(value < 1e11 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** JSON で書かれたログの、時刻と文面。見つからなければ null */
function readJson(text: string): { time: string; message: string } | null {
  if (!/^\s*\{/.test(text)) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const found = MESSAGE_KEYS.map((key) => data[key]).flatMap((v) => {
    const message = typeof v === "object" && v !== null ? (v as Record<string, unknown>).message : v;
    return typeof message === "string" && message ? [message] : [];
  });
  if (found.length === 0) return null;
  // 「request failed」のような決まり文句の横に、本当の理由が error として付いていることがある
  return { time: jsonTime(TIME_KEYS.map((key) => data[key]).find((v) => v != null)), message: found.join(" / ") };
}

/** 続きの行のうち、例外の名前と説明が書かれた行。呼び出しの場所は字下げされている */
function details({ start, end }: LogEntry, lines: string[]): string[] {
  const found: string[] = [];
  for (let i = start + 1; i < end && found.length < 5; i++) {
    const line = plainLine(lines[i]);
    if (/^[\s)\]}]/.test(line) || line === "" || line.startsWith("Traceback")) continue;
    found.push(line.trimEnd());
  }
  return found;
}

export function groupLog(lines: string[], min: MinLevel): LogGroup[] {
  const groups = new Map<string, LogGroup>();
  for (const entry of logEntries(lines)) {
    const { start, head, level, timestamp } = entry;
    if (!isAtLevel(level, min) || !head.trim()) continue;
    const body = head.slice(timestamp.length).trim();
    const json = readJson(body);
    const sample = json?.message ?? body;
    const extra = details(entry, lines);
    const key = [level ?? "", ...[sample, ...extra].map(maskValues)].join("\n");
    let group = groups.get(key);
    if (!group) {
      group = { key, level, sample, detail: extra.join(" / ") || null, entries: [] };
      groups.set(key, group);
    }
    const time = timestamp.trim().replace(/^\[|\]$/g, "") || (json?.time ?? "");
    group.entries.push({ line: start, time, text: sample });
  }
  return [...groups.values()];
}

/** 同じ順位なら、先に出てきたものを上にする */
export function sortGroups(groups: LogGroup[], order: GroupOrder): LogGroup[] {
  const latest = (g: LogGroup) => g.entries[g.entries.length - 1].line;
  return [...groups].sort((a, b) =>
    order === "count" ? b.entries.length - a.entries.length : latest(b) - latest(a)
  );
}
