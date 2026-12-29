// 使い方: node scripts/set-version.mjs <バージョン>
import { writeVersion } from "./version.mjs";

writeVersion(process.argv[2] ?? "");
