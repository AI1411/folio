/** 読み解いた結果の 1 まとまり */
export interface ReadingPart {
  label: string;
  text: string;
}

/** 値の読み方の 1 つ */
export interface Reading {
  kind: "jwt" | "base64" | "time";
  title: string;
  parts: ReadingPart[];
  /** 読むときに気を付けること */
  notes: string[];
  /** 期限切れなど、目立たせる知らせ */
  warning?: string;
}

const MAX_CHARS = 1_000_000;

/** 書かれた数値を丸めずに、JSON を字下げする。JSON でなければ null */
export function indentJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  let depth = 0;
  let out = "";
  const newline = () => `\n${"  ".repeat(depth)}`;
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  tokens.forEach((token, i) => {
    if (token === "{" || token === "[") {
      depth++;
      out += token;
      if (!/^[}\]]$/.test(tokens[i + 1])) out += newline();
    } else if (token === "}" || token === "]") {
      depth--;
      out += /^[{[]$/.test(tokens[i - 1]) ? token : newline() + token;
    } else if (token === ",") {
      out += `,${newline()}`;
    } else {
      out += token === ":" ? ": " : token;
    }
  });
  return out;
}

function base64Bytes(text: string): Uint8Array | null {
  const body = text.replace(/=+$/, "");
  const wellFormed = /^(?:[A-Za-z0-9+/]+|[A-Za-z0-9_-]+)$/.test(body) && body.length % 4 !== 1;
  const padding = text.length - body.length;
  if (!wellFormed || padding > 2 || (padding > 0 && text.length % 4 !== 0)) return null;
  const binary = atob(body.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** 文字として読めなければ null */
function utf8(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000e-\u001a\u001c-\u001f\u007f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** 手元の時間帯での日時。2026-12-30 19:00:00 (UTC+09:00) */
export function localTime(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const zone = `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  const ms = date.getMilliseconds();
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${ms ? `.${pad(ms, 3)}` : ""} (${zone})`;
}

const utcTime = (date: Date) => date.toISOString().replace("T", " ").replace(/\.000Z$/, "Z").replace("Z", " (UTC)");

/** 「3 時間」のような、おおよその長さ */
function duration(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 1) return "1 分未満";
  if (minutes < 60) return `${minutes} 分`;
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)} 時間`;
  return `${Math.round(minutes / 60 / 24).toLocaleString()} 日`;
}

const relative = (date: Date, now: number) => `${duration(date.getTime() - now)}${date.getTime() < now ? "前" : "後"}`;

function readTime(text: string, now: number): Reading | null {
  const unit = /^[1-9]\d{9}(?:\.\d{1,9})?$/.test(text) ? 1000 : /^[1-9]\d{12}$/.test(text) ? 1 : null;
  if (unit === null) return null;
  const date = new Date(Math.round(Number(text) * unit));
  return {
    kind: "time",
    title: `UNIX 時刻（${unit === 1 ? "ミリ秒" : "秒"}）`,
    parts: [
      { label: "手元の時間帯", text: localTime(date) },
      { label: "UTC", text: utcTime(date) },
      { label: "今から見て", text: relative(date, now) },
    ],
    notes: [],
  };
}

const CLAIMS: Record<string, string> = {
  exp: "有効期限 (exp)",
  iat: "発行日時 (iat)",
  nbf: "有効になる日時 (nbf)",
  auth_time: "認証日時 (auth_time)",
};

function jsonSegment(segment: string): { text: string; data: Record<string, unknown> } | null {
  const bytes = base64Bytes(segment);
  const text = bytes && utf8(bytes);
  const pretty = text && indentJson(text);
  if (!pretty) return null;
  const data: unknown = JSON.parse(text);
  return typeof data === "object" && data !== null && !Array.isArray(data)
    ? { text: pretty, data: data as Record<string, unknown> }
    : null;
}

function readJwt(text: string, now: number): Reading | null {
  const token = text.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  const segments = token.split(".");
  if (segments.length !== 3 && segments.length !== 5) return null;
  const header = jsonSegment(segments[0]);
  if (!header || typeof header.data.alg !== "string") return null;
  const parts = [{ label: "ヘッダー", text: header.text }];
  if (segments.length === 5) {
    return { kind: "jwt", title: "暗号化された JWT（JWE）", parts, notes: ["中身は暗号化されているため、鍵が無いと読めません"] };
  }
  const payload = jsonSegment(segments[1]);
  if (!payload) return null;
  parts.push({ label: "ペイロード", text: payload.text });
  const dates: Record<string, Date> = {};
  for (const [claim, label] of Object.entries(CLAIMS)) {
    const value = payload.data[claim];
    const date = typeof value === "number" ? new Date(value * 1000) : null;
    if (!date || Number.isNaN(date.getTime())) continue;
    dates[claim] = date;
    parts.push({ label, text: `${localTime(date)}\n${utcTime(date)}` });
  }
  const { exp, nbf } = dates;
  const notes = ["署名は検証していません。中身が書き換えられていないかは、ここでは分かりません"];
  if (!exp) notes.push("有効期限は書かれていません");
  else if (exp.getTime() > now) notes.push(`有効期限まで、あと ${duration(exp.getTime() - now)}です`);
  const warning =
    exp && exp.getTime() <= now
      ? `有効期限が切れています（${relative(exp, now)}）`
      : nbf && nbf.getTime() > now
        ? `まだ有効になっていません（${relative(nbf, now)}に有効になります）`
        : undefined;
  return { kind: "jwt", title: "JWT", parts, notes, warning };
}

/** 文字にならなくても Base64 とみてよい長さと形か。普通の単語や番号まで候補にしない */
const looksEncoded = (text: string) =>
  text.length >= 20 && /[a-z]/.test(text) && /[A-Z]/.test(text) && /[\d+/=_-]/.test(text);

function readBase64(text: string): Reading | null {
  const body = text.replace(/^data:[^,]*;base64,/i, "").replace(/\s+/g, "");
  if (body.length < 4) return null;
  const bytes = base64Bytes(body);
  if (!bytes) return null;
  const title = /[-_]/.test(body) ? "Base64URL" : "Base64";
  const decoded = utf8(bytes);
  if (decoded === null) {
    if (!looksEncoded(body)) return null;
    const hex = [...bytes.slice(0, 32)].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    return {
      kind: "base64",
      title,
      parts: [{ label: "先頭のバイト（16 進）", text: bytes.length > 32 ? `${hex} …` : hex }],
      notes: [`文字として読めない中身です（${bytes.length.toLocaleString()} バイト）`],
    };
  }
  const json = /^\s*[{[]/.test(decoded) ? indentJson(decoded) : null;
  return { kind: "base64", title, parts: [{ label: json ? "中身（JSON）" : "中身", text: json ?? decoded }], notes: [] };
}

/** 値の読み方の候補。読めるものが無ければ空 */
export function readValue(raw: string, now = Date.now()): Reading[] {
  if (raw.length > MAX_CHARS) return [];
  const text = raw.trim().replace(/^(["'`])([^]*)\1$/, "$2").trim();
  if (text === "") return [];
  const jwt = readJwt(text, now);
  if (jwt) return [jwt];
  return [readTime(text, now), readBase64(text)].filter((r): r is Reading => r !== null);
}

/** 選ばずに右クリックした位置にある、JWT か UNIX 時刻。ほかの語は、たまたま読めても候補にしない */
export function decodableAt(x: number, y: number): string | null {
  const range = document.caretRangeFromPoint?.(x, y);
  const node = range?.startContainer;
  if (!range || !(node instanceof Text)) return null;
  const before = /[\w.-]*$/.exec(node.data.slice(0, range.startOffset))![0];
  const after = /^[\w.-]*/.exec(node.data.slice(range.startOffset))![0];
  const word = (before + after).replace(/^\.+|\.+$/g, "");
  return readValue(word).some((r) => r.kind !== "base64") ? word : null;
}
