import { describe, expect, it } from "vitest";
import { makeCandidate, parseQuickQuery, rankCandidates } from "../quickOpen";

const rank = (query: string, paths: string[]) =>
  rankCandidates(paths.map((p) => makeCandidate(`/r/${p}`, p)), query, 50).map((m) => m.candidate.label);

describe("parseQuickQuery", () => {
  it("末尾の行番号を切り分ける。列番号は読み飛ばす", () => {
    expect(parseQuickQuery("main.rs")).toEqual({ text: "main.rs", line: null });
    expect(parseQuickQuery("main.rs:120")).toEqual({ text: "main.rs", line: 119 });
    expect(parseQuickQuery(" src/main.rs:120:8 ")).toEqual({ text: "src/main.rs", line: 119 });
    expect(parseQuickQuery(":7")).toEqual({ text: "", line: 6 });
  });

  it("行番号の入力途中や 0 行目は、行の指定なしとして扱う", () => {
    expect(parseQuickQuery("main.rs:")).toEqual({ text: "main.rs", line: null });
    expect(parseQuickQuery("main.rs:0")).toEqual({ text: "main.rs", line: null });
  });

  it("出力から貼り付けたパスは、開いているフォルダからの相対パスに直す", () => {
    expect(parseQuickQuery("./src/a.rs:3", "/r").text).toBe("src/a.rs");
    expect(parseQuickQuery("/r/src/a.rs", "/r").text).toBe("src/a.rs");
  });
});

describe("rankCandidates", () => {
  it("名前、フォルダ名、飛び飛びの文字の順に、よく一致するものを上に出す", () => {
    expect(rank("main", ["main/z.txt", "m_a_i_n.txt", "domain.rs", "src/main.rs", "other.md"])).toEqual([
      "src/main.rs",
      "domain.rs",
      "main/z.txt",
      "m_a_i_n.txt",
    ]);
  });

  it("飛び飛びの文字や、フォルダ名と組み合わせた語でも見つかる", () => {
    expect(rank("fsp", ["src/FolderSearchPanel.tsx", "src/App.tsx"])).toEqual(["src/FolderSearchPanel.tsx"]);
    expect(rank("csv view", ["csv/Viewer.tsx", "pdf/Viewer.tsx"])).toEqual(["csv/Viewer.tsx"]);
    expect(rank("src/ma", ["src/main.rs", "lib/main.rs"])).toEqual(["src/main.rs"]);
  });

  it("macOS が濁点を分けて保存した名前でも見つかる", () => {
    expect(rank("データ", ["データ.csv".normalize("NFD")])).toEqual(["データ.csv"]);
  });

  it("一致した文字の位置を返す", () => {
    const [match] = rankCandidates([makeCandidate("/r/src/main.rs", "src/main.rs")], "main", 50);
    expect(match.positions).toEqual([4, 5, 6, 7]);
  });

  it("入力がなければ元の順で、上限まで返す", () => {
    const all = ["b", "a", "c"].map((p) => makeCandidate(`/r/${p}`, p));
    expect(rankCandidates(all, "", 2).map((m) => m.candidate.label)).toEqual(["b", "a"]);
  });

  it("同じくらい一致するなら、先に渡した候補 (最近開いたファイル) を上に出す", () => {
    const all = ["bbbb/main.rs", "a/main.rs"].map((p) => makeCandidate(`/r/${p}`, p));
    all[0].recent = true;
    expect(rankCandidates(all, "main", 50)[0].candidate.label).toBe("bbbb/main.rs");
  });
});
