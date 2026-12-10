import { describe, it, expect } from "vitest";
import rustText from "../../src-tauri/src/text_commands.rs?raw";
import tauriConf from "../../src-tauri/tauri.conf.json";
import { TEXT_EXTENSIONS, languageFor, parseLogLine, prettyJson } from "../lib/textFormats";

describe("TEXT_EXTENSIONS", () => {
  it("Rust 側 (text_commands.rs) と同じ内容になっている", () => {
    const block = /TEXT_EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/.exec(rustText)?.[1] ?? "";
    const rust = Array.from(block.matchAll(/"([a-z0-9]+)"/g), (m) => m[1]);
    expect(rust.length).toBeGreaterThan(10);
    expect([...TEXT_EXTENSIONS].sort()).toEqual(rust.sort());
  });

  it("fileAssociations に全て登録されている", () => {
    const associated = tauriConf.bundle.fileAssociations.flatMap((a) => a.ext);
    expect(TEXT_EXTENSIONS.filter((e) => !associated.includes(e))).toEqual([]);
  });
});

describe("languageFor / prettyJson", () => {
  it("拡張子から言語を引く", () => {
    expect(languageFor("/a/b/App.TSX")).toBe("tsx");
    expect(languageFor("/a/server.log")).toBeNull();
  });

  it("JSON は整形でき、壊れた JSON や整形済みは null", () => {
    expect(prettyJson('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(prettyJson("{oops")).toBeNull();
    expect(prettyJson('{\n  "a": 1\n}')).toBeNull();
  });
});

describe("parseLogLine", () => {
  it("時刻とレベルを切り出す", () => {
    expect(parseLogLine("2026-12-10 12:00:03 ERROR failed")).toEqual({
      level: "error",
      timestamp: "2026-12-10 12:00:03",
      rest: " ERROR failed",
    });
    expect(parseLogLine("[2026-12-10T12:00:03.123Z] warning: slow").level).toBe("warn");
    expect(parseLogLine("INFO start").level).toBe("info");
    expect(parseLogLine("DEBUG x").level).toBe("debug");
    expect(parseLogLine("plain text").level).toBeNull();
  });
});
