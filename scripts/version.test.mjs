import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  VERSION_FILES,
  commitLevel,
  nextVersion,
  writeVersion,
} from "./version.mjs";

describe("commitLevel", () => {
  it.each([
    ["feat: 追加", "minor"],
    ["feat(csv): 追加", "minor"],
    ["fix: 修正 (#1)", "patch"],
    ["perf: 高速化", "patch"],
    ['Revert "feat: 追加 (#1)" (#2)', "patch"],
    ["feat!: 設定の形式を変える", "major"],
    ["refactor(core)!: 作り直す", "major"],
    ["fix: 修正\n\nBREAKING CHANGE: 古い設定は読めない", "major"],
    ["docs: 説明", null],
    ["ci: 設定", null],
    ["chore: bump version to 2.0.0", null],
    ["docs: 説明\n\n* feat: 途中のコミット", null],
    ["Merge branch 'x'", null],
  ])("%s → %s", (message, level) => {
    expect(commitLevel(message)).toBe(level);
  });
});

describe("nextVersion", () => {
  it("いちばん大きい上げ幅を使う", () => {
    expect(nextVersion("v2.0.3", "2.0.3", ["fix: a", "feat: b"])).toBe("2.1.0");
    expect(nextVersion("v2.1.0", "2.1.0", ["fix: a", "docs: b"])).toBe("2.1.1");
    expect(nextVersion("v2.1.0", "2.1.0", ["feat!: a"])).toBe("3.0.0");
  });

  it("コードのほうが進んでいれば、その番号を使う", () => {
    expect(nextVersion("v1.0.0", "2.0.0", ["feat: a"])).toBe("2.0.0");
  });

  it("公開するものが無ければ null", () => {
    expect(nextVersion("v2.0.0", "2.0.0", ["docs: a", "ci: b"])).toBeNull();
    expect(nextVersion("v1.0.0", "2.0.0", [])).toBeNull();
  });
});

describe("writeVersion", () => {
  it("4 つのファイルの、アプリのバージョンの行だけを書き換える", () => {
    const dir = mkdtempSync(join(tmpdir(), "folio-version-"));
    try {
      mkdirSync(join(dir, "src-tauri"));
      for (const f of VERSION_FILES) cpSync(f, join(dir, f));
      writeVersion("98.76.54", dir);
      for (const f of VERSION_FILES) {
        const before = readFileSync(f, "utf-8").split("\n");
        const after = readFileSync(join(dir, f), "utf-8").split("\n");
        const changed = after.filter((line, i) => line !== before[i]);
        expect(after).toHaveLength(before.length);
        expect(changed).toHaveLength(1);
        expect(changed[0]).toContain("98.76.54");
      }
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
