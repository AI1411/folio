const isMac = /Mac/i.test(navigator.userAgent);

/**
 * macOS では ⌘ だけ、それ以外では Ctrl も ⌘ として扱う。
 * macOS の Ctrl+F や Ctrl+B は、文字入力のカーソル移動に使われるため横取りしない。
 */
export function hasCommandKey(e: { metaKey: boolean; ctrlKey: boolean }, mac = isMac): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.metaKey || e.ctrlKey;
}

/**
 * 日本語などの変換中のキー入力か。
 * WebKit は変換を確定する Enter を isComposing=false で送るので、keyCode の 229 でも見分ける。
 */
export function isImeKey(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}
