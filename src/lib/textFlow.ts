const BLOCKS = new Set([
  "ADDRESS", "BLOCKQUOTE", "BR", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6",
  "HR", "LI", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL",
]);
const SKIPPED = new Set(["SCRIPT", "STYLE"]);

/** 要素の中の文字をつないだもの。色付けなどで分かれた文字を、ひと続きとして扱うために使う */
export interface TextFlow {
  text: string;
  nodes: { node: Text; start: number }[];
}

/** 隣り合うセルや段落の文字がくっつかないよう、区切りには改行を入れる */
export function readTextFlow(root: Node): TextFlow {
  const nodes: TextFlow["nodes"] = [];
  const parts: string[] = [];
  let length = 0;
  let last = "\n";
  const add = (text: string) => {
    if (text === "") return;
    parts.push(text);
    length += text.length;
    last = text[text.length - 1];
  };
  const breakLine = () => {
    if (last !== "\n") add("\n");
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      nodes.push({ node: node as Text, start: length });
      add((node as Text).data);
      return;
    }
    if (SKIPPED.has(node.nodeName)) return;
    const block = BLOCKS.has(node.nodeName);
    if (block) breakLine();
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    if (block) breakLine();
  };
  visit(root);
  return { text: parts.join(""), nodes };
}

/** pos の文字が入っているノードの番号 */
function nodeIndexAt(flow: TextFlow, pos: number): number {
  let low = 0;
  let high = flow.nodes.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (flow.nodes[mid].start <= pos) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function flowRange(flow: TextFlow, start: number, end: number): Range {
  const range = document.createRange();
  const first = flow.nodes[nodeIndexAt(flow, start)];
  const last = flow.nodes[nodeIndexAt(flow, end - 1)];
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}
