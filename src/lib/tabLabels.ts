interface Titled {
  id: string;
  title: string;
  filePath: string;
}

/**
 * 同じ名前のタブを見分けるための、親フォルダの名前。名前が重ならないタブには付けない。
 * すぐ上のフォルダ名まで同じなら、違いが出るところまで上の階層を足す (例: "a/docs" と "b/docs")。
 */
export function duplicateTabFolders(tabs: Titled[]): Record<string, string> {
  const byTitle = new Map<string, Titled[]>();
  for (const tab of tabs) byTitle.set(tab.title, [...(byTitle.get(tab.title) ?? []), tab]);

  const labels: Record<string, string> = {};
  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    const folders = group.map((t) => t.filePath.split(/[\\/]/).slice(0, -1).filter(Boolean));
    const deepest = Math.max(...folders.map((f) => f.length));
    const suffix = (depth: number) => folders.map((f) => f.slice(-depth).join("/"));
    let depth = 1;
    while (depth < deepest && new Set(suffix(depth)).size < group.length) depth++;
    suffix(depth).forEach((label, i) => {
      labels[group[i].id] = label || "/";
    });
  }
  return labels;
}
