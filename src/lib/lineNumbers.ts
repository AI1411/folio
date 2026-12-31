import type { ShikiTransformer } from "shiki";

/** 色付けした各行に、左端に出す行番号を持たせる */
export const lineNumbers: ShikiTransformer = {
  line(node, line) {
    node.properties["data-number"] = line;
  },
};
