import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const copied: string[] = [];
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async (t: string) => { copied.push(t); }) }));

import { DecodeDialog } from "../components/DecodeDialog";
import { indentJson, localTime, readValue } from "../lib/decodeValue";
import { valueItems } from "../lib/valueItems";
import { useDecodeStore } from "../stores/decodeStore";

const base64 = (bytes: Uint8Array | number[]) => btoa(String.fromCharCode(...bytes));
const encode = (v: string | object) =>
  base64(new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const NOW = Date.UTC(2026, 11, 30, 10, 0, 0);
const seconds = NOW / 1000;
const jwt = (payload: object | string, header: object = { alg: "HS256", typ: "JWT" }) =>
  `${encode(header)}.${encode(payload)}.${encode("signature")}`;

beforeEach(() => {
  copied.length = 0;
  useDecodeStore.setState({ readings: null });
});

describe("JWT", () => {
  it("ヘッダーとペイロード、日時を出し、署名を検証していないと書く", () => {
    const [r, ...rest] = readValue(` "Bearer ${jwt({ sub: "佐藤", iat: seconds - 60, exp: seconds + 7200 })}" `, NOW);
    expect(rest).toEqual([]);
    expect(r.parts.map((p) => p.label)).toEqual(["ヘッダー", "ペイロード", "有効期限 (exp)", "発行日時 (iat)"]);
    expect(r.parts[1].text).toContain('"sub": "佐藤"');
    expect(r.parts[2].text).toContain("2026-12-30 12:00:00 (UTC)");
    expect(r.notes.join()).toContain("署名は検証していません");
    expect(r.notes.join()).toContain("あと 2 時間");
    expect(r.warning).toBeUndefined();
  });

  it("期限切れや、まだ有効でないことを知らせる", () => {
    expect(readValue(jwt({ exp: seconds - 3 * 86400 }), NOW)[0].warning).toContain("切れています（3 日前");
    expect(readValue(jwt({ nbf: seconds + 600 }), NOW)[0].warning).toContain("10 分後");
    expect(readValue(jwt({ sub: "1" }), NOW)[0].notes.join()).toContain("有効期限は書かれていません");
  });

  it("改行で折り返された長いものや、大きな整数も読む", () => {
    const token = jwt(`{"id":12345678901234567890,"scope":"${"x".repeat(400)}"}`);
    const [r] = readValue(token.replace(/(.{76})/g, "$1\n"), NOW);
    expect(r.parts[1].text).toContain('"id": 12345678901234567890');
  });

  it("暗号化されたものは、読めないと書く", () => {
    const [r] = readValue(`${encode({ alg: "dir", enc: "A256GCM" })}..aa.bb.cc`, NOW);
    expect(r.title).toContain("暗号化");
  });

  it.each(["www.example.com", "1.2.3", "a.b.c", "src/main.rs"])("%s は JWT ではない", (text) =>
    expect(readValue(text, NOW)).toEqual([])
  );
});

describe("Base64", () => {
  it("文字と JSON を読む", () => {
    expect(readValue("44GT44KT44Gr44Gh44Gv")[0]).toMatchObject({ title: "Base64", parts: [{ text: "こんにちは" }] });
    expect(readValue(btoa('{"a":[1,{}]}'))[0].parts[0]).toEqual({
      label: "中身（JSON）",
      text: '{\n  "a": [\n    1,\n    {}\n  ]\n}',
    });
    expect(readValue(encode("a?>b~~~>?"))[0].title).toBe("Base64URL");
  });

  it("文字にできない中身では、その旨を出す", () => {
    const bytes = base64(Array.from({ length: 40 }, (_, i) => (i * 37 + 200) % 256));
    const [r] = readValue(bytes);
    expect(r.notes[0]).toContain("文字として読めない中身です（40 バイト）");
    expect(r.parts[0].text).toMatch(/^c8 ed .* …$/);
  });

  it.each(["function", "ERROR", "hello world", "2026", "configuration", "src/components/text"])(
    "普通の語 %s では候補を出さない",
    (text) => expect(readValue(text)).toEqual([])
  );
});

describe("UNIX 時刻", () => {
  it.each([
    ["1798624800", "秒"],
    ["1798624800000", "ミリ秒"],
  ])("%s を%s として読む", (text, unit) => {
    const [r] = readValue(text, NOW + 3_600_000);
    expect(r.title).toContain(`（${unit}）`);
    expect(r.parts.map((p) => p.text)).toEqual([localTime(new Date(NOW)), "2026-12-30 10:00:00 (UTC)", "1 時間前"]);
  });

  it("手元の時間帯との差を書く", () => {
    expect(localTime(new Date(NOW))).toMatch(/^2026-12-3[01] \d\d:\d\d:00 \(UTC[+-]\d\d:\d\d\)$/);
  });

  it.each(["0312345678", "12345", "17986248001"])("%s は時刻ではない", (text) =>
    expect(readValue(text).filter((r) => r.kind === "time")).toEqual([])
  );
});

it("JSON の字下げは、文字列の中の記号を区切りとみなさない", () => {
  expect(indentJson('{"a":"x{,\\"}:y","b":-1.50}')).toBe('{\n  "a": "x{,\\"}:y",\n  "b": -1.50\n}');
  expect(indentJson("{")).toBeNull();
});

it("メニューから開き、コピーして閉じられる", async () => {
  render(<DecodeDialog />);
  expect(valueItems("ただの文章")).toEqual([]);
  valueItems("44GT44KT44Gr44Gh44Gv")[0].onClick();
  fireEvent.click(await screen.findByRole("button", { name: "中身をコピー" }));
  await waitFor(() => expect(copied).toEqual(["こんにちは"]));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(useDecodeStore.getState().readings).toBeNull();
});
