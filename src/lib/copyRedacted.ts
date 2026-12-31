import { showError, showInfo, showWarning } from "../stores/toastStore";
import { copyText } from "./clipboard";
import { Redactor } from "./redact";

/** build が作った文字をコピーし、伏せたものを知らせる */
export async function copyRedacted(build: (redactor: Redactor) => string | Promise<string>): Promise<void> {
  const redactor = new Redactor();
  try {
    await copyText(await build(redactor));
  } catch (e) {
    showError(`コピーできませんでした: ${String(e)}`);
    return;
  }
  (redactor.summary() ? showInfo : showWarning)(redactor.message());
}

/** 選択中の文字を伏せてコピーする。入力欄の中で選んだものも使う */
export function copySelectionRedacted(): void {
  const el = document.activeElement;
  const text =
    el instanceof HTMLTextAreaElement
      ? el.value.slice(el.selectionStart, el.selectionEnd)
      : (window.getSelection()?.toString() ?? "");
  if (!text.trim()) showInfo("コピーする文字を選んでから、もう一度実行してください");
  else void copyRedacted((r) => r.text(text));
}
