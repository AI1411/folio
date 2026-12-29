import { useEffect, useMemo, useRef, useState } from "react";
import { listFolderFiles } from "../lib/dirCommands";
import { errorMessage } from "../lib/errorUtils";
import { comboLabel, commandQuery, findCommands, type AppCommand } from "../lib/appCommands";
import { isImeKey } from "../lib/keyboard";
import {
  makeCandidate,
  parseQuickQuery,
  rankCandidates,
  canGoToLine,
  type Candidate,
  type QuickMatch,
} from "../lib/quickOpen";
import { useFolderStore } from "../stores/folderStore";
import { useRecentFilesStore } from "../stores/recentFilesStore";
import { useTabStore } from "../stores/tabStore";
import { FileTypeIcon } from "./FileTypeIcon";

/** 一度に並べる候補の数。これより下を見て回るより、文字を足すほうが早い */
const MAX_ROWS = 50;

interface Props {
  /** line は 0 始まり。指定がないか、行を指定できない形式なら null */
  onOpen: (path: string, line: number | null) => void;
  onClose: () => void;
  /** 最初から入れておく文字 */
  initialInput?: string;
  /** 入力の先頭が > のときに出す機能 */
  commands?: AppCommand[];
  onRun?: (command: AppCommand) => void;
}

interface FolderFiles {
  root: string;
  candidates: Candidate[];
  truncated: boolean;
}

/** 開いた直後から選べるよう、前回の一覧を出しておき、裏で読み直す */
let lastFiles: FolderFiles | null = null;

const optionId = (index: number) => `quick-open-${index}`;

/** label の [start, end) を、一致した文字を強調して出す */
function Highlighted({ match, start, end }: { match: QuickMatch; start: number; end: number }) {
  const { candidate, positions } = match;
  const parts: React.ReactNode[] = [];
  let from = start;
  for (let i = 0; i < positions.length; i++) {
    const first = positions[i];
    if (first < start || first >= end) continue;
    while (positions[i + 1] === positions[i] + 1 && positions[i + 1] < end) i++;
    parts.push(candidate.label.slice(from, first));
    from = positions[i] + 1;
    parts.push(
      <b key={first} style={{ color: "var(--accent)" }}>
        {candidate.label.slice(first, from)}
      </b>
    );
  }
  parts.push(candidate.label.slice(from, end));
  return <>{parts}</>;
}

export function QuickOpen({ onOpen, onClose, initialInput = "", commands = [], onRun }: Props) {
  const root = useFolderStore((s) => s.root);
  const recentFiles = useRecentFilesStore((s) => s.recentFiles);
  const activePath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath);
  const [input, setInput] = useState(initialInput);
  const [selected, setSelected] = useState(0);
  const [files, setFiles] = useState(lastFiles);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const openedRef = useRef(false);

  // ファイルを開かずに閉じたら、書きかけの Markdown などへフォーカスを戻す。
  // 入力欄へ移ると本文の選択が消える環境があるので、選択も戻す
  useEffect(() => {
    const before = document.activeElement;
    const selection = window.getSelection();
    const range = selection && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
    inputRef.current?.focus();
    return () => {
      if (openedRef.current) return;
      if (before instanceof HTMLElement) before.focus();
      if (range?.startContainer.isConnected && !(before instanceof HTMLTextAreaElement)) {
        selection!.removeAllRanges();
        selection!.addRange(range);
      }
    };
  }, []);

  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    listFolderFiles(root)
      .then((list) => {
        const base = root.endsWith("/") ? root : `${root}/`;
        lastFiles = {
          root,
          candidates: list.files.map((relative) => makeCandidate(base + relative, relative)),
          truncated: list.truncated,
        };
        if (!cancelled) setFiles(lastFiles);
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [root]);

  const folder = files && files.root === root ? files : null;

  /** 最近開いたファイルが先、続けてフォルダの中のファイル */
  const candidates = useMemo(() => {
    const relative = (path: string) => (root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);
    const recent = recentFiles.map((f) => makeCandidate(f.path, relative(f.path), true));
    const seen = new Set(recentFiles.map((f) => f.path));
    return [...recent, ...(folder?.candidates.filter((c) => !seen.has(c.path)) ?? [])];
  }, [root, recentFiles, folder]);

  const command = commandQuery(input);
  const foundCommands = useMemo(() => (command === null ? [] : findCommands(commands, command)), [commands, command]);

  const { text, line } = parseQuickQuery(input, root);
  const matches = useMemo(() => {
    if (command !== null) return [];
    if (text === "" && activePath) {
      // 名前なしの行番号は、表示中のファイルの中の移動
      if (line !== null) return rankCandidates([makeCandidate(activePath, activePath.split("/").pop()!)], "", 1);
      return rankCandidates(candidates.filter((c) => c.path !== activePath), "", MAX_ROWS);
    }
    return rankCandidates(candidates, text, MAX_ROWS);
  }, [candidates, command, text, line, activePath]);
  const count = command === null ? matches.length : foundCommands.length;
  // 一覧の読み直しで候補が減ることがある
  const current = Math.min(selected, count - 1);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current, matches, foundCommands]);

  const runCommand = (found: AppCommand | undefined) => {
    if (!found) return;
    onClose();
    onRun?.(found);
  };

  const open = (match: QuickMatch | undefined) => {
    if (!match) return;
    const { path } = match.candidate;
    openedRef.current = true;
    onClose();
    onOpen(path, canGoToLine(path) ? line : null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) {
      if (count > 0) setSelected((current + step + count) % count);
    } else if (e.key === "Enter") {
      if (command === null) open(matches[current]);
      else runCommand(foundCommands[current]);
    } else if (e.key === "Escape") {
      onClose();
    } else if (e.key !== "Tab") {
      return;
    }
    // 後ろのビューアやダイアログに、同じキーを処理させない
    e.preventDefault();
    e.stopPropagation();
  };

  const muted = { color: "var(--text-secondary)" };
  const notice = command !== null
    ? null
    : !root
    ? "フォルダを開くと、中のファイルも候補に出ます"
    : folder?.truncated
      ? `ファイルが多いため、先頭の ${folder.candidates.length.toLocaleString()} 個だけが候補です`
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center items-start pt-[12vh]"
      style={{ backgroundColor: "rgba(0,0,0,0.25)" }}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={command === null ? "ファイルを素早く開く" : "機能を名前で探す"}
        className="rounded-xl shadow-2xl flex flex-col overflow-hidden text-[0.929rem]"
        style={{
          width: "min(600px, 90vw)",
          maxHeight: "60vh",
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border)",
        }}
        onKeyDown={handleKeyDown}
      >
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded={count > 0}
          aria-controls="quick-open-list"
          aria-activedescendant={count > 0 ? optionId(current) : undefined}
          aria-label="ファイル名"
          placeholder="ファイル名の一部（main.rs:120 で行を指定、> で機能を探す）"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setSelected(0);
          }}
          className="h-11 px-4 text-sm outline-none bg-transparent shrink-0"
          style={{ color: "var(--text-primary)", borderBottom: "1px solid var(--border)" }}
        />
        {error && (
          <div role="alert" className="px-4 py-2 text-xs shrink-0" style={{ color: "var(--danger)" }}>
            フォルダの中を読めませんでした: {error}
          </div>
        )}
        <div ref={listRef} id="quick-open-list" role="listbox" aria-label="候補" className="overflow-y-auto py-1">
          {foundCommands.map((found, i) => (
            <div
              key={found.label}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runCommand(found)}
              className="flex items-center gap-2 h-7 px-4 cursor-default hover:bg-[var(--bg-hover)]"
              style={i === current ? { backgroundColor: "var(--bg-hover)" } : undefined}
            >
              <span className="truncate flex-1">{found.label}</span>
              {found.combo && <kbd className="text-xs shrink-0" style={muted}>{comboLabel(found.combo)}</kbd>}
            </div>
          ))}
          {matches.map((match, i) => {
            const { path, label, nameStart } = match.candidate;
            return (
              <div
                key={path}
                id={optionId(i)}
                role="option"
                aria-selected={i === current}
                title={path}
                // 入力欄からフォーカスを奪わない
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => open(match)}
                className="flex items-center gap-2 h-7 px-4 cursor-default hover:bg-[var(--bg-hover)]"
                style={i === current ? { backgroundColor: "var(--bg-hover)" } : undefined}
              >
                <FileTypeIcon filePath={path} />
                <span className="truncate shrink-0 max-w-[65%]" style={{ color: "var(--text-primary)" }}>
                  <Highlighted match={match} start={nameStart} end={label.length} />
                </span>
                <span className="truncate flex-1 text-xs" style={muted}>
                  <Highlighted match={match} start={0} end={Math.max(nameStart - 1, 0)} />
                </span>
                {line !== null && i === current && (
                  <span className="text-xs shrink-0" style={muted}>
                    {canGoToLine(path)
                      ? `${(line + 1).toLocaleString()} 行へ`
                      : "この形式は行を指定できません"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {count === 0 && !error && (
          <div role="status" className="px-4 pb-3 pt-1 text-xs" style={muted}>
            {command === null && root && !folder ? "読み込み中…" : text || command ? "見つかりませんでした" : "候補がありません"}
          </div>
        )}
        {notice && (
          <div className="px-4 py-1.5 text-xs shrink-0" style={{ ...muted, borderTop: "1px solid var(--border)" }}>
            {notice}
          </div>
        )}
      </div>
    </div>
  );
}
