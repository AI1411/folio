// 使い方: node scripts/next-version.mjs <最後のタグ>
// 最後のタグから HEAD までのコミットを見て、次のバージョンを出力する。
// 公開するものが無ければ何も出力しない。
import { execFileSync } from "node:child_process";
import { nextVersion, readVersion } from "./version.mjs";

const lastTag = process.argv[2];
if (!lastTag) {
  console.error("Usage: node scripts/next-version.mjs <last-tag>");
  process.exit(1);
}

const messages = execFileSync(
  "git",
  ["log", "--no-merges", "--format=%B%x00", `${lastTag}..HEAD`],
  { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
)
  .split("\0")
  .filter((m) => m.trim());

const version = nextVersion(lastTag, readVersion(), messages);
if (version) console.log(version);
