import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { answerAgent, type AgentRequest } from "../lib/agentBridge";
import { releaseTables } from "../lib/agentTables";
import { errorMessage } from "../lib/errorUtils";
import { useSettingsStore } from "../stores/settingsStore";
import { showError } from "../stores/toastStore";

/** 設定で許している間だけ、AI エージェントからの依頼を受け付けて答える。ready は、設定とコメントを読み終えたか */
export function useAgentBridge(
  ready: boolean,
  open: (path: string, line: number | null) => Promise<boolean>
): void {
  const enabled = useSettingsStore((s) => s.agentAccess);

  // 渡すのをやめたら、エージェントのために写した表を残さない
  const givesView = useSettingsStore((s) => s.agentAccess && s.agentView);
  useEffect(() => (givesView ? releaseTables : undefined), [givesView]);

  useEffect(() => {
    if (!ready || !enabled) return;
    let cancelled = false;
    const listening = listen<AgentRequest & { id: number }>("agent-request", async ({ payload }) => {
      let result: unknown = null;
      let error: string | null = null;
      try {
        result = await answerAgent(payload, open);
      } catch (e) {
        error = errorMessage(e);
      }
      invoke("agent_reply", { id: payload.id, result, error }).catch((e) => console.error("agent_reply:", e));
    });
    // 受け付ける前に、答えられるようにしておく
    listening
      .then(() => (cancelled ? undefined : invoke("set_agent_access", { enabled: true })))
      .catch((e) => {
        if (!cancelled) showError(`AI エージェントからの操作を受け付けられません: ${errorMessage(e)}`);
      });
    return () => {
      cancelled = true;
      void listening.then((stop) => stop());
      invoke("set_agent_access", { enabled: false }).catch((e) => console.error("set_agent_access:", e));
    };
  }, [ready, enabled, open]);
}
