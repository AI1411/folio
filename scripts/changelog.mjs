// 使い方: node scripts/changelog.mjs [タグ]
// タグを指定すると、その 1 つ前のタグからの変更点を出力する。
// 指定しなければ、最後のタグの後の、まだ公開していない変更点を出力する。
import { execFileSync } from "node:child_process";
import { changelog, changesSince, compareVersions } from "./version.mjs";

const to = process.argv[2];
const previous = execFileSync("git", ["tag", "--list", "v*", "--sort=-v:refname"], {
  encoding: "utf-8",
})
  .split("\n")
  .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
  .find((tag) => !to || compareVersions(tag, to) < 0);
if (!previous) {
  console.error("前のタグが見つかりません");
  process.exit(1);
}
console.log(changelog(changesSince(previous, to)) || "内部の変更のみです。");
