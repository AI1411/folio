import { describe, expect, it } from "vitest";
import app from "../../App.tsx?raw";
import { comboLabel, commandQuery, findCommands, SHORTCUT_COMMANDS } from "../appCommands";

describe("機能の呼び出し", () => {
  it("どのキーも App に登録されている", () => {
    for (const { combo } of SHORTCUT_COMMANDS) expect(app).toContain(`"${combo}": `);
  });

  it("名前に含むものを先に、別の言葉でも見つける", () => {
    const labels = (q: string) => findCommands(SHORTCUT_COMMANDS, q).map((c) => c.label);
    expect(labels("検索")).toEqual(["検索", "フォルダ内を検索"]);
    expect(labels("ZOOM in")).toEqual(["拡大"]);
    expect(labels("コメント 一覧")).toEqual(["選んだ文章にコメントを付ける"]);
    expect(labels("無い機能")).toEqual([]);
  });

  it("キーを macOS の記号で書く", () => {
    expect(["cmd+shift+d", "cmd++", "cmd+-", "cmd+["].map(comboLabel)).toEqual(["⇧⌘D", "⌘+", "⌘-", "⌘["]);
  });

  it("> から始まる入力だけを機能の名前とみなす", () => {
    expect([">", "> 差分", "＞差分", "a>b"].map(commandQuery)).toEqual(["", "差分", "差分", null]);
  });
});
