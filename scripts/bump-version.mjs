import { execSync } from "child_process";
import {
  VERSION_FILES,
  bumpVersion,
  readVersion,
  writeVersion,
} from "./version.mjs";

const type = process.argv[2];
if (!["patch", "minor", "major"].includes(type)) {
  console.error("Usage: pnpm run version:bump [patch|minor|major]");
  process.exit(1);
}

// ワークツリーの汚れチェック
try {
  execSync("git diff --quiet && git diff --cached --quiet");
  console.log("✔ ワークツリーはクリーンです");
} catch {
  console.error("❌ 未コミットの変更があります。先にコミットしてください。");
  process.exit(1);
}

const newVersion = bumpVersion(readVersion(), type);
writeVersion(newVersion);
for (const file of VERSION_FILES) console.log(`✔ ${file} → ${newVersion}`);

// git add （バージョン更新ファイルをステージング）
execSync(`git add ${VERSION_FILES.join(" ")}`);

// リリース前チェック
console.log("\n🔍 リリース前チェックを実行中...\n");

// lint チェック
try {
  execSync("pnpm run lint", { stdio: "inherit" });
  console.log("✔ lint OK");
} catch {
  console.error("❌ lint に失敗しました。リリースを中止します。");
  process.exit(1);
}

// TypeScript 型チェック
try {
  execSync("tsc --noEmit", { stdio: "inherit" });
  console.log("✔ typecheck OK");
} catch {
  console.error("❌ 型チェックに失敗しました。リリースを中止します。");
  process.exit(1);
}

// フロントエンドテスト
try {
  execSync("vitest --run", { stdio: "inherit" });
  console.log("✔ tests OK");
} catch {
  console.error("❌ フロントエンドテストに失敗しました。リリースを中止します。");
  process.exit(1);
}

// Rust テスト
try {
  execSync("cargo test --manifest-path src-tauri/Cargo.toml --quiet", { stdio: "inherit" });
  console.log("✔ cargo test OK");
} catch {
  console.error("❌ Rust テストに失敗しました。リリースを中止します。");
  process.exit(1);
}

console.log("\n✔ リリース前チェック完了\n");

// git commit + tag
execSync(`git commit -m "chore: bump version to ${newVersion}"`);
execSync(`git tag v${newVersion}`);

console.log(`✔ Committed and tagged v${newVersion}`);
console.log(`  Next: git push && git push --tags`);
