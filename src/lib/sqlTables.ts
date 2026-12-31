import type { SqlTable } from "../types";

/** SQL を書いたときの表の名前と、その元のファイル */
export interface SqlTableRef {
  name: string;
  path: string;
  sheet: string | null;
}

const isNameChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/** 名前が、ほかの名前の一部としてではなく出てくるか。SQL の名前と同じく大文字と小文字を区別しない */
function mentions(sql: string, name: string): boolean {
  for (let at = sql.indexOf(name); at !== -1; at = sql.indexOf(name, at + 1)) {
    if (!isNameChar(sql[at - 1]) && !isNameChar(sql[at + name.length])) return true;
  }
  return false;
}

/** SQL に名前が出てくる表だけを選ぶ */
export function usedTables<T extends { name: string }>(sql: string, tables: T[]): T[] {
  const lower = sql.normalize("NFC").toLowerCase();
  return tables.filter((t) => mentions(lower, t.name.normalize("NFC").toLowerCase()));
}

export interface TableProblems {
  /** 開いていない表 */
  missing: SqlTableRef[];
  /** 開いているが、名前が変わった表 */
  renamed: { from: string; to: string }[];
}

/** 前に書いた SQL の表が、今も同じ名前で使えるかを調べる。書き直して使わなくなった表は数えない */
export function tableProblems(sql: string, refs: SqlTableRef[], tables: SqlTable[]): TableProblems {
  const problems: TableProblems = { missing: [], renamed: [] };
  for (const ref of usedTables(sql, refs)) {
    const now = tables.find((t) => t.path === ref.path && t.sheet === ref.sheet);
    if (now?.name === ref.name) continue;
    if (now) problems.renamed.push({ from: ref.name, to: now.name });
    // 場所が変わっても、同じ名前の表があれば実行はできる
    else if (!tables.some((t) => t.name === ref.name)) problems.missing.push(ref);
  }
  return problems;
}
