import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LEVELS = ["patch", "minor", "major"];

export function parseVersion(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`バージョンの形式が正しくありません: ${version}`);
  return m.slice(1).map(Number);
}

export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function bumpVersion(version, level) {
  const [major, minor, patch] = parseVersion(version);
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  if (level === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`不明なレベルです: ${level}`);
}

/** コミット 1 件が求める上げ幅。リリースが要らない種類（docs や ci など）は null。 */
export function commitLevel(message) {
  const [subject, ...body] = message.trim().split("\n");
  const m = /^([a-z]+)(?:\([^)]*\))?(!)?:\s/i.exec(subject);
  if (m?.[2] || body.some((l) => /^BREAKING[ -]CHANGE:\s/.test(l))) {
    return "major";
  }
  // GitHub の Revert ボタンが付ける題名。公開済みの変更を取り消すので出し直す
  if (/^Revert "/.test(subject)) return "patch";
  const type = m?.[1].toLowerCase();
  if (type === "feat") return "minor";
  if (["fix", "perf", "revert"].includes(type)) return "patch";
  return null;
}

/**
 * 次に公開するバージョン。公開するものが無ければ null。
 * コードのバージョンが最後のタグより進んでいれば、手で決めた番号としてそのまま使う。
 */
export function nextVersion(lastVersion, codeVersion, messages) {
  const level = Math.max(
    -1,
    ...messages.map((m) => LEVELS.indexOf(commitLevel(m)))
  );
  if (level < 0) return null;
  if (compareVersions(codeVersion, lastVersion) > 0) return codeVersion;
  return bumpVersion(lastVersion, LEVELS[level]);
}

export const VERSION_FILES = [
  "package.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "src-tauri/tauri.conf.json",
];

export function readVersion(root = ".") {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf-8")).version;
}

/** バージョンを持つ全ファイルを書き換える。 */
export function writeVersion(version, root = ".") {
  parseVersion(version);
  const patterns = {
    "package.json": /^( {2}"version": ")[^"]+/m,
    "src-tauri/Cargo.toml": /^(version = ")[^"]+/m,
    "src-tauri/Cargo.lock": /^(name = "tauri-app"\nversion = ")[^"]+/m,
    "src-tauri/tauri.conf.json": /^( {2}"version": ")[^"]+/m,
  };
  for (const file of VERSION_FILES) {
    const path = join(root, file);
    const text = readFileSync(path, "utf-8");
    if (!patterns[file].test(text)) {
      throw new Error(`${file} にバージョンの行が見つかりません`);
    }
    writeFileSync(path, text.replace(patterns[file], `$1${version}`));
  }
}
