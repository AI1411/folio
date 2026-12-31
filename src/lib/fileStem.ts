/** 拡張子を除いたファイル名 */
export const fileStem = (path: string): string => path.split(/[/\\]/).pop()!.replace(/(?!^)\.[^.]*$/, "");
