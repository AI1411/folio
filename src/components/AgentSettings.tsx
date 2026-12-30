import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { copyText } from "../lib/clipboard";
import { errorMessage } from "../lib/errorUtils";
import { useSettingsStore } from "../stores/settingsStore";
import { showError, showInfo } from "../stores/toastStore";

const shellQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

function Snippet({ title, text }: { title: string; text: string }) {
  const copy = () =>
    copyText(text).then(
      () => showInfo("コピーしました"),
      (e) => showError(`コピーできませんでした: ${errorMessage(e)}`)
    );
  return (
    <div>
      <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
        {title}
        <button
          className="px-2 h-6 rounded border"
          style={{ borderColor: "var(--border)" }}
          aria-label={`${title}をコピー`}
          onClick={() => void copy()}
        >
          コピー
        </button>
      </div>
      <pre
        className="mt-1 p-2 text-xs rounded border whitespace-pre-wrap break-all select-text"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-primary)" }}
      >
        {text}
      </pre>
    </div>
  );
}

/** 設定の「AI 連携」 */
export function AgentSettings() {
  const { agentAccess, setAgentAccess } = useSettingsStore();
  const [command, setCommand] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<string>("agent_command").then(setCommand, (e) => setError(errorMessage(e)));
  }, []);

  return (
    <div className="space-y-3 text-sm">
      <label className="flex items-center justify-between py-1">
        AI エージェントからの操作を許可する
        <input
          type="checkbox"
          checked={agentAccess}
          onChange={(e) => setAgentAccess(e.target.checked)}
          style={{ width: 16, height: 16, accentColor: "var(--accent)" }}
        />
      </label>
      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
        Claude Code などが、付けたコメントと引用を読み、対応したものを対応済みにし、ファイルを Folio
        で開けるようになります。読まれた内容は、そのエージェントの提供元に送られます。Folio
        を起動している間だけ、この Mac の中でつながります。
      </p>
      {error && <p className="text-xs" style={{ color: "var(--text-secondary)" }}>{error}</p>}
      {command && (
        <>
          <Snippet
            title="Claude Code に登録するコマンド"
            text={`claude mcp add --scope user folio -- ${shellQuote(command)} mcp`}
          />
          <Snippet
            title="ほかのエージェントの MCP の設定"
            text={JSON.stringify({ mcpServers: { folio: { command, args: ["mcp"] } } }, null, 2)}
          />
        </>
      )}
    </div>
  );
}
