import { useSyncExternalStore } from "react";
import { useSettingsStore } from "../stores/settingsStore";

const lightQuery = () => window.matchMedia?.("(prefers-color-scheme: light)");

function subscribe(onChange: () => void): () => void {
  const query = lightQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** いま暗い配色で表示しているか。設定と、「システム」のときは OS の切り替えに追従する */
export function useIsDark(): boolean {
  const theme = useSettingsStore((s) => s.theme);
  const systemLight = useSyncExternalStore(subscribe, () => lightQuery()?.matches ?? false);
  return theme === "system" ? !systemLight : theme === "dark";
}
