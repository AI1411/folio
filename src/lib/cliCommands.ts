import { invoke } from "@tauri-apps/api/core";

export function isCliInstalled(): Promise<boolean> {
  return invoke<boolean>("is_cli_installed");
}

/** ターミナル用の folio コマンドを入れる。認証画面でキャンセルされたら false */
export function installCli(): Promise<boolean> {
  return invoke<boolean>("install_cli");
}
