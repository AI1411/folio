/** テキストとして開く拡張子。Rust の TEXT_EXTENSIONS (text_commands.rs) と同じ内容にする (テストで照合している) */
export const TEXT_EXTENSIONS = [
  "txt", "log", "json", "jsonc", "json5", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", "conf", "cfg", "env", "xml", "html", "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "rs", "go", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "diff", "patch", "lock",
] as const;

/** 拡張子 → shiki の言語名。ここに無い拡張子は色付けしない */
const LANG_BY_EXT: Record<string, string> = {
  json: "json", jsonc: "jsonc", json5: "json5", jsonl: "json", ndjson: "json",
  yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", conf: "ini", cfg: "ini", env: "ini",
  xml: "xml", html: "html", htm: "html", css: "css", scss: "scss",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", php: "php",
  sh: "bash", bash: "bash", zsh: "bash", sql: "sql", diff: "diff", patch: "diff",
};

export function extensionOf(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop() ?? "";
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

export function languageFor(filePath: string): string | null {
  return LANG_BY_EXT[extensionOf(filePath)] ?? null;
}

export function isJsonPath(filePath: string): boolean {
  return extensionOf(filePath) === "json";
}

/** 整形できる JSON ならインデント付きの文字列を返す。そうでなければ null */
export function prettyJson(text: string): string | null {
  try {
    const pretty = JSON.stringify(JSON.parse(text), null, 2);
    return pretty === text ? null : pretty;
  } catch {
    return null;
  }
}
