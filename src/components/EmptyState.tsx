import { Fragment } from "react";
import { useRecentFilesStore } from "../stores/recentFilesStore";
import { showOpenDialog, showOpenImagesDialog } from "../lib/fileCommands";
import { useFolderStore } from "../stores/folderStore";
import { useImageStore } from "../stores/imageStore";
import { showError } from "../stores/toastStore";
import { errorMessage } from "../lib/errorUtils";

interface Props {
  onOpenFile?: (path: string) => void;
  onOpenFolder?: () => void;
}

/** 開くための操作。フォルダを開いた後は、中から探す操作を先に出す */
const HINTS = [
  { keys: "⌘O", text: "ファイルを開く" },
  { keys: "⌘P", text: "名前で開く" },
  { keys: "⇧⌘F", text: "フォルダ内を検索" },
];

export function EmptyState({ onOpenFile, onOpenFolder }: Props) {
  const recentFiles = useRecentFilesStore((s) => s.recentFiles);
  const hasFolder = useFolderStore((s) => s.root !== null);
  const hints = hasFolder ? [HINTS[1], HINTS[2], HINTS[0]] : HINTS.slice(0, 2);

  const handleSelectFile = async () => {
    const path = await showOpenDialog();
    if (path && onOpenFile) onOpenFile(path);
  };

  const handleBatchConvert = async () => {
    try {
      const paths = await showOpenImagesDialog();
      if (paths.length > 0) useImageStore.getState().openBatch(paths);
    } catch (err) {
      showError(`ファイルを選択できませんでした: ${errorMessage(err)}`);
    }
  };

  return (
    <div className="flex-1 flex flex-col items-center justify-center h-full gap-6">
      <div className="flex flex-col items-center gap-2">
        <svg
          width="48"
          height="48"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ color: "var(--text-secondary)", opacity: 0.4 }}
        >
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
        <p
          className="text-base font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          {hasFolder ? "左の一覧からファイルを選んでください" : "ファイルを開いてください"}
        </p>
      </div>

      <div className="flex gap-2">
      <button
        type="button"
        onClick={handleSelectFile}
        className="px-4 py-2 rounded-md text-sm font-medium cursor-pointer transition-colors"
        style={{
          backgroundColor: "var(--accent)",
          color: "var(--accent-fg)",
        }}
        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--accent-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "var(--accent)")}
      >
        ファイルを選択
      </button>
      {onOpenFolder && (
        <button
          type="button"
          onClick={onOpenFolder}
          className="px-4 py-2 rounded-md text-sm font-medium cursor-pointer"
          style={{ border: "1px solid var(--border)", color: "var(--text-primary)" }}
        >
          {hasFolder ? "別のフォルダを開く" : "フォルダを開く"}
        </button>
      )}
      </div>

      <button
        type="button"
        onClick={handleBatchConvert}
        className="px-3 py-1 rounded text-xs cursor-pointer"
        style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-primary)" }}
      >
        画像を一括で変換・圧縮...
      </button>

      <div
        className="flex flex-col items-center gap-2 text-sm"
        style={{ color: "var(--text-secondary)" }}
      >
        <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-1.5 m-0">
          {hints.map(({ keys, text }) => (
            <Fragment key={keys}>
              <dt className="text-right">
                <kbd className="px-1.5 py-0.5 rounded text-xs border" style={{ borderColor: "var(--border-color)" }}>
                  {keys}
                </kbd>
              </dt>
              <dd className="m-0">{text}</dd>
            </Fragment>
          ))}
        </dl>
        <p>ファイルやフォルダの ドラッグ&ドロップ でも開けます</p>
      </div>

      {recentFiles.length > 0 && onOpenFile && (
        <div className="mt-2 w-72">
          <p className="text-xs font-semibold mb-2 text-center" style={{ color: "var(--text-secondary)" }}>
            最近開いたファイル
          </p>
          <ul className="space-y-1">
            {recentFiles.slice(0, 5).map((f) => (
              <li key={f.path}>
                <button
                  className="w-full px-3 py-1.5 text-left text-sm rounded flex items-center gap-2 cursor-pointer"
                  style={{ color: "var(--text-primary)" }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--bg-hover)")}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "")}
                  onClick={() => onOpenFile(f.path)}
                  title={f.path}
                >
                  <span
                    className="shrink-0 text-xs px-1 rounded"
                    style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}
                  >
                    {f.format.toUpperCase()}
                  </span>
                  <span className="truncate">{f.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
