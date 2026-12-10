import type { ThemeRegistration } from "shiki";

interface Palette {
  fg: string;
  comment: string;
  punctuation: string;
  key: string;
  string: string;
  number: string;
  keyword: string;
  constant: string;
  fn: string;
  type: string;
  tag: string;
  attr: string;
  variable: string;
  operator: string;
  inserted: string;
  deleted: string;
}

function build(name: string, type: "dark" | "light", c: Palette): ThemeRegistration {
  const rule = (scope: string | string[], foreground: string, fontStyle?: string) => ({
    scope,
    settings: { foreground, ...(fontStyle ? { fontStyle } : {}) },
  });
  return {
    name,
    type,
    colors: { "editor.foreground": c.fg, "editor.background": "#00000000" },
    tokenColors: [
      rule(["comment", "punctuation.definition.comment"], c.comment, "italic"),
      rule(["punctuation", "meta.brace", "punctuation.separator", "punctuation.definition.dictionary", "punctuation.definition.array"], c.punctuation),
      rule(["support.type.property-name", "meta.object-literal.key", "entity.name.tag.yaml", "variable.other.key", "string.unquoted.plain.out.yaml"], c.key),
      rule(["string", "string.quoted", "punctuation.definition.string"], c.string),
      rule(["constant.numeric", "constant.numeric.integer", "constant.numeric.float"], c.number),
      rule(["constant.language", "constant.language.boolean", "constant.language.null", "support.constant"], c.constant, "bold"),
      rule(["keyword", "storage", "storage.type", "storage.modifier", "keyword.control"], c.keyword),
      rule(["keyword.operator", "punctuation.accessor"], c.operator),
      rule(["entity.name.function", "support.function", "meta.function-call"], c.fn),
      rule(["entity.name.type", "entity.name.class", "support.class", "support.type"], c.type),
      rule(["entity.name.tag", "punctuation.definition.tag"], c.tag),
      rule(["entity.other.attribute-name"], c.attr),
      rule(["variable", "variable.other", "variable.parameter"], c.variable),
      rule(["markup.inserted", "meta.diff.header.to-file"], c.inserted),
      rule(["markup.deleted", "meta.diff.header.from-file"], c.deleted),
    ],
  };
}

export const folioDark = build("folio-dark", "dark", {
  fg: "#d6d3cd",
  comment: "#6b7280",
  punctuation: "#78716c",
  key: "#fbbf24",
  string: "#86efac",
  number: "#93c5fd",
  keyword: "#f472b6",
  constant: "#c4b5fd",
  fn: "#67e8f9",
  type: "#fdba74",
  tag: "#f472b6",
  attr: "#fbbf24",
  variable: "#e7e5e4",
  operator: "#fb923c",
  inserted: "#86efac",
  deleted: "#fca5a5",
});

export const folioLight = build("folio-light", "light", {
  fg: "#292524",
  comment: "#9ca3af",
  punctuation: "#a8a29e",
  key: "#b45309",
  string: "#15803d",
  number: "#1d4ed8",
  keyword: "#be185d",
  constant: "#7c3aed",
  fn: "#0e7490",
  type: "#c2410c",
  tag: "#be185d",
  attr: "#b45309",
  variable: "#44403c",
  operator: "#ea580c",
  inserted: "#15803d",
  deleted: "#b91c1c",
});
