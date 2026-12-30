import { describe, expect, it } from "vitest";
import { groupLog, maskValues, sortGroups } from "../logGroups";

const group = (text: string, min: Parameters<typeof groupLog>[1] = null) => groupLog(text.split("\n"), min);

describe("ログをまとめる", () => {
  it.each([
    ["user 1042 not found", "user 7 not found"],
    ["order ORD-1042 failed", "order ORD-9 failed"],
    ["req=550e8400-e29b-41d4-a716-446655440000 timeout", "req=6ba7b810-9dad-11d1-80b4-00c04fd430c8 timeout"],
    ["took 35ms", "took 1.5ms"],
    ["from 10.0.0.1:8080", "from 192.168.10.20:65535"],
    ["commit a1b2c3d", "commit 9f8e7d6"],
    ["ptr 0x7ffe1c", "ptr 0x1"],
    ["mail a.b@example.com bounced", "mail zed@example.org bounced"],
    ["req_9f8e7d6c5b done", "req_1a2b3c4d5e done"],
    ["[req-d889] x", "[req-2899b] x"],
    ["[req-43aad] x", "[req-7] x"],
    ["total 1,234 rows", "total 5 rows"],
  ])("%s と %s は同じ", (a, b) => expect(maskValues(a)).toBe(maskValues(b)));

  it.each([
    ["connection refused", "connection reset"],
    ["failed to open users.csv", "failed to open orders.csv"],
    ["took 35ms", "took 35kb"],
    ["dead letter", "face letter"],
  ])("%s と %s は別", (a, b) => expect(maskValues(a)).not.toBe(maskValues(b)));

  it("件数と時刻を数え、並べ替える", () => {
    const groups = group(
      [
        "2026-12-30 10:00:01 ERROR user 1 not found",
        "2026-12-30 10:00:02 WARN slow query 120ms",
        "2026-12-30 10:00:03 ERROR user 22 not found",
        "2026-12-30 10:00:04 INFO started",
        "",
      ].join("\n")
    );
    expect(sortGroups(groups, "count").map((g) => [g.entries.length, g.sample])).toEqual([
      [2, "ERROR user 1 not found"],
      [1, "WARN slow query 120ms"],
      [1, "INFO started"],
    ]);
    expect(groups[0].entries.map((e) => [e.line, e.time])).toEqual([[0, "2026-12-30 10:00:01"], [2, "2026-12-30 10:00:03"]]);
    expect(sortGroups(groups, "latest")[0].sample).toBe("INFO started");
    expect(group("ERROR a 1\nINFO b\nERROR a 2", "error").map((g) => g.entries.length)).toEqual([2]);
  });

  it("続きの行は元の行と一緒に扱い、例外が違えば分ける", () => {
    const failure = (time: string, exception: string) =>
      `2026-12-30 10:00:${time} ERROR request failed\nTraceback (most recent call last):\n  File "a.py", line ${time}, in f\n${exception}`;
    const groups = group([failure("01", "ValueError: bad 1"), failure("02", "ValueError: bad 2"), failure("03", "KeyError: 'x'")].join("\n"));
    expect(groups.map((g) => [g.entries.length, g.detail])).toEqual([[2, "ValueError: bad 1"], [1, "KeyError: 'x'"]]);
  });

  it("JSON のログは文面だけで比べ、時刻を読む", () => {
    const line = (o: object) => JSON.stringify(o);
    const groups = group(
      [
        line({ level: 50, time: 1798624800000, reqId: "abc", msg: "failed", err: { message: "timeout after 3s" } }),
        line({ level: 50, time: 1798624860000, reqId: "xyz", msg: "failed", err: { message: "timeout after 9s" } }),
        line({ level: 50, time: 1798624861000, msg: "failed", err: { message: "refused" } }),
      ].join("\n")
    );
    expect(groups.map((g) => [g.entries.length, g.sample])).toEqual([[2, "failed / timeout after 3s"], [1, "failed / refused"]]);
    expect(groups[0].entries[0].time).toBe("2026-12-30T10:00:00.000Z");
  });

  it("端末の色は文面に含めず、時刻が無ければ空にする", () => {
    const groups = group("\u001b[31mERROR\u001b[0m a 1\nERROR a 2");
    expect(groups).toHaveLength(1);
    expect(groups[0].entries[0]).toEqual({ line: 0, time: "", text: "ERROR a 1" });
  });
});
