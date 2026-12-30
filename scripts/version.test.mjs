import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  VERSION_FILES,
  changelog,
  changesSince,
  commitLevel,
  mergedChange,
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

describe("マージした変更の読み取り", () => {
  it("マージコミットでは、本文にある PR のタイトルを使う", () => {
    const merge = "Merge pull request #7 from AI1411/claude/x\n\nfeat(csv): 表を足す";
    expect(mergedChange(merge)).toBe("feat(csv): 表を足す (#7)");
    expect(commitLevel(mergedChange(merge))).toBe("minor");
    expect(mergedChange("feat: 追加 (#8)\n\n* fix: 途中")).toBe("feat: 追加 (#8)\n\n* fix: 途中");
    expect(commitLevel(mergedChange("Merge tag 'v2.0.1' into release-sync"))).toBeNull();
  });

  it("PR の途中のコミットは数えない", () => {
    const dir = mkdtempSync(join(tmpdir(), "folio-merge-"));
    const git = (...args) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
        { cwd: dir, stdio: "ignore" }
      );
    const commit = (message) => git("commit", "--allow-empty", "-m", message);
    const merge = (branch, title) =>
      git("merge", "--no-ff", branch, "-m", `Merge pull request #1 from a/${branch}`, "-m", title);
    try {
      git("init", "-b", "main");
      commit("feat: 最初");
      git("tag", "v1.0.0");
      git("checkout", "-b", "docs");
      commit("feat!: 途中のコミット");
      git("checkout", "main");
      merge("docs", "docs: 説明");
      expect(nextVersion("v1.0.0", "1.0.0", changesSince("v1.0.0", "HEAD", dir))).toBeNull();
      git("checkout", "-b", "work");
      commit("fix: 途中の直し");
      git("checkout", "main");
      merge("work", "feat: 一覧を足す");
      const changes = changesSince("v1.0.0", "HEAD", dir);
      expect(nextVersion("v1.0.0", "1.0.0", changes)).toBe("1.1.0");
      expect(changelog(changes)).toBe("### 新機能\n- 一覧を足す (#1)");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("変更点を種類ごとに並べ、載せないものは除く", () => {
    expect(changelog(["fix: b (#2)", "docs: c", "feat(csv): a (#1)", "Merge tag 'v1'"])).toBe(
      "### 新機能\n- **csv:** a (#1)\n\n### バグ修正\n- b (#2)"
    );
    expect(changelog(["ci: x"])).toBe("");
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
