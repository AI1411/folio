import { describe, expect, it } from "vitest";
import cases from "../../../src-tauri/tests/fixtures/value-cases.json";
import { idValues, valueRegex } from "../traceValue";

// Rust 側 (search_commands.rs) も同じ value-cases.json を読む
describe("値がまるごと現れるかの規則 (Rust と共通の value-cases.json)", () => {
  it.each(cases)("$value / $text → $found", ({ value, text, found }) => {
    expect(valueRegex(value).test(text)).toBe(found);
  });
});

describe("idValues", () => {
  const values = (text: string) => idValues(text).map((v) => v.value);

  it.each([
    ["2026-12-24T11:29:03.123Z ERROR order=ORD-1042 retry=3 took 1500ms", ["ORD-1042"]],
    ["注文ORD-1042を顧客C-12が取り消しました", ["ORD-1042", "C-12"]],
    ["GET /v1/orders/100234/items 200", ["100234"]],
    ["user 7f9c24e8-3b12-4fef-91e0-5a2f1f0c9b11 from 10.0.0.5:8080", ["7f9c24e8-3b12-4fef-91e0-5a2f1f0c9b11", "10.0.0.5", "8080"]],
    ["taro.yamada+a@example.co.jp へ送信", ["taro.yamada+a@example.co.jp"]],
    ["ids=[1041,1042]", ["1041", "1042"]],
  ])("%s", (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it.each(["1,284,000", "1284.50", "2026-12-24", "2026", "12/24", "東京", "status", "UTF-8", "42", "20kb"])(
    "ID ではない: %s",
    (text) => {
      expect(values(text)).toEqual([]);
    }
  );
});
