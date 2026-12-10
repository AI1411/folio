import type { ShikiTransformer, ThemedToken } from "shiki";

/** 階層ごとの色 (深さ 0, 1, 2, ... で繰り返す) */
export const RAINBOW_DARK = ["#fbbf24", "#f472b6", "#67e8f9", "#86efac", "#c4b5fd", "#fb923c"];
export const RAINBOW_LIGHT = ["#b45309", "#be185d", "#0e7490", "#15803d", "#7c3aed", "#c2410c"];

/** 括弧とオブジェクトのキーを、入れ子の深さで色分けする */
export function rainbowTokens(lines: ThemedToken[][], palette: string[]): ThemedToken[][] {
  let depth = 0;
  const color = (d: number) => palette[Math.max(d, 0) % palette.length];

  return lines.map((line) => {
    const out: ThemedToken[] = [];
    // 文字列の途中かどうか。shiki は 1 つの文字列を ", 中身, " の 3 トークンに分けることがある
    let inString = false;
    let escaped = false;
    let stringStart = 0; // 開いた文字列の先頭トークンが out の何番目か

    line.forEach((token, i) => {
      let buffer = "";
      let offset = token.offset;
      const flush = () => {
        if (buffer) out.push({ ...token, content: buffer, offset: offset - buffer.length });
        buffer = "";
      };
      const text = token.content;
      let pos = 0;
      for (const ch of text) {
        pos += ch.length;
        offset += ch.length;
        if (inString) {
          buffer += ch;
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') {
            inString = false;
            flush();
            // 閉じた直後の次の文字が ":" なら、この文字列はキー
            const rest = text.slice(pos) + line.slice(i + 1).map((t) => t.content).join("");
            if (rest.trimStart().startsWith(":")) {
              for (let k = stringStart; k < out.length; k++) out[k] = { ...out[k], color: color(depth - 1) };
            }
          }
          continue;
        }
        if (ch === '"') {
          flush();
          inString = true;
          stringStart = out.length;
          buffer += ch;
        } else if (ch === "{" || ch === "[") {
          flush();
          out.push({ ...token, content: ch, offset: offset - 1, color: color(depth) });
          depth++;
        } else if (ch === "}" || ch === "]") {
          flush();
          depth--;
          out.push({ ...token, content: ch, offset: offset - 1, color: color(depth) });
        } else {
          buffer += ch;
        }
      }
      flush();
    });
    return out;
  });
}

export function rainbowTransformer(dark: boolean): ShikiTransformer {
  const palette = dark ? RAINBOW_DARK : RAINBOW_LIGHT;
  return { tokens: (tokens) => rainbowTokens(tokens, palette) };
}
