// 使い方: node scripts/next-version.mjs <最後のタグ>
// 最後のタグから HEAD までに main に入った変更を見て、次のバージョンを出力する。
// 公開するものが無ければ何も出力しない。
import { changesSince, nextVersion, readVersion } from "./version.mjs";

const lastTag = process.argv[2];
if (!lastTag) {
  console.error("Usage: node scripts/next-version.mjs <last-tag>");
  process.exit(1);
}

const version = nextVersion(lastTag, readVersion(), changesSince(lastTag));
if (version) console.log(version);
