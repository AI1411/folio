import { describe, expect, it } from "vitest";
import { duplicateTabFolders } from "../tabLabels";

const tab = (id: string, filePath: string) => ({ id, filePath, title: filePath.split("/").pop()! });

describe("duplicateTabFolders", () => {
  it("同じ名前のタブにだけ、親フォルダの名前を付ける", () => {
    expect(
      duplicateTabFolders([tab("1", "/p/a/README.md"), tab("2", "/p/b/README.md"), tab("3", "/p/x.csv")])
    ).toEqual({ "1": "a", "2": "b" });
  });

  it("すぐ上のフォルダ名も同じなら、違いが出るところまで足す", () => {
    expect(duplicateTabFolders([tab("1", "/a/docs/x.md"), tab("2", "/b/docs/x.md"), tab("3", "/x.md")])).toEqual({
      "1": "a/docs",
      "2": "b/docs",
      "3": "/",
    });
  });
});
