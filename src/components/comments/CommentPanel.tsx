import { useEffect, useRef, useState } from "react";
import { groupByFile, isUnresolved, placeLabel, shortPath, type Comment } from "../../lib/comments";
import { pickPassage, type PassagePlace } from "../../lib/passage";
import { useCommentStore } from "../../stores/commentStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useFolderStore } from "../../stores/folderStore";
import { useTabStore } from "../../stores/tabStore";
import { showInfo } from "../../stores/toastStore";

const buttonClass = "text-xs px-2 h-6 rounded border shrink-0 disabled:opacity-40";
const buttonStyle = { borderColor: "var(--border)", color: "var(--text-secondary)" };
const primaryStyle = { borderColor: "var(--accent)", color: "var(--accent-fg)", backgroundColor: "var(--accent)" };

/** 選択中の文章にコメントを書き始める。何も選んでいなければ、一覧を開閉する */
export function commentOnSelection(): void {
  const { tabs, activeTabId } = useTabStore.getState();
  const { isOpen, setOpen, startDraft, comments } = useCommentStore.getState();
  const passage = pickPassage(tabs.find((t) => t.id === activeTabId));
  if (passage) {
    startDraft(passage);
  } else {
    setOpen(!isOpen);
    if (!isOpen && comments.length === 0) {
      showInfo("コメントを付ける文章を選んでから、もう一度押してください（Markdown、PDF、テキスト、差分、表のセル）");
    }
  }
}

function Quote({ text }: { text: string }) {
  return (
    <blockquote
      className="my-1 pl-2 text-xs whitespace-pre-wrap break-words line-clamp-3 border-l-2"
      style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
    >
      {text}
    </blockquote>
  );
}

function BodyInput({ value, onChange, onSubmit, onCancel, focusKey, submitLabel, label }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  /** 変わるたびに入力欄へ移る */
  focusKey: unknown;
  submitLabel: string;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), [focusKey]);
  return (
    <>
      <textarea
        ref={ref}
        aria-label={label}
        value={value}
        rows={4}
        placeholder="直してほしいことや、気になったこと"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            onCancel();
          }
        }}
        className="block w-full px-2 py-1.5 text-sm rounded border outline-none resize-y"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--viewer-bg)", color: "var(--text-primary)" }}
      />
      <div className="flex justify-end gap-2 mt-1.5">
        <button className={buttonClass} style={buttonStyle} onClick={onCancel}>やめる</button>
        <button
          className={buttonClass}
          style={primaryStyle}
          disabled={!value.trim()}
          title={`${submitLabel} (⌘Return)`}
          onClick={onSubmit}
        >
          {submitLabel}
        </button>
      </div>
    </>
  );
}

function CommentItem({ comment, onJump }: { comment: Comment; onJump: () => void }) {
  const { edit, remove, reopen } = useCommentStore.getState();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <li className="px-3 py-2 border-b" style={{ borderColor: "var(--border-color)", opacity: comment.resolved ? 0.65 : 1 }}>
      <div className="flex items-center gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
        <button className="hover:underline" style={{ color: "var(--accent)" }} onClick={onJump}>
          {placeLabel(comment.place) || "開く"}
        </button>
        {comment.stale && <span title="付けた箇所が書き換わったか、消えています">（書き換わりました）</span>}
        {comment.resolved && <span>対応済み</span>}
        {comment.resolved ? (
          <button className="ml-auto px-1 hover:underline" onClick={() => reopen(comment.id)}>未対応に戻す</button>
        ) : (
          <button className="ml-auto px-1 hover:underline" onClick={() => setEditing(comment.body)}>編集</button>
        )}
        <button className="px-1 hover:underline" onClick={() => remove(comment.id)}>削除</button>
      </div>
      <Quote text={comment.quote} />
      {editing === null ? (
        <p className="text-sm whitespace-pre-wrap break-words">{comment.body}</p>
      ) : (
        <BodyInput
          label="コメントを編集"
          submitLabel="保存"
          focusKey={comment.id}
          value={editing}
          onChange={setEditing}
          onCancel={() => setEditing(null)}
          onSubmit={() => {
            if (!editing.trim()) return;
            edit(comment.id, editing.trim());
            setEditing(null);
          }}
        />
      )}
      {comment.resolved?.note && (
        <p className="mt-1 text-xs whitespace-pre-wrap break-words" style={{ color: "var(--text-secondary)" }}>
          AI エージェントより: {comment.resolved.note}
        </p>
      )}
    </li>
  );
}

/** 文章に付けたコメントの一覧。画面の右に出る */
export function CommentPanel({ onJump }: { onJump: (path: string, place: PassagePlace) => void }) {
  const { comments, draft, draftBody } = useCommentStore();
  const { setOpen, setDraftBody, cancelDraft, addDraft, clear, clearResolved, copyAll } = useCommentStore.getState();
  const root = useFolderStore((s) => s.root);
  const redactQuotes = useSettingsStore((s) => s.redactQuotes);
  const unresolved = comments.filter(isUnresolved).length;
  const resolved = comments.length - unresolved;

  return (
    <aside
      aria-label="コメント"
      className="w-80 shrink-0 flex flex-col border-l"
      style={{ borderColor: "var(--border-color)", backgroundColor: "var(--sidebar-bg)" }}
    >
      <div
        className="flex items-center gap-2 px-3 h-9 shrink-0 border-b text-xs"
        style={{ borderColor: "var(--border-color)", backgroundColor: "var(--toolbar-bg)" }}
      >
        <span className="font-semibold">コメント</span>
        <span style={{ color: "var(--text-secondary)" }}>{resolved > 0 ? `未対応 ${unresolved} 件 · 対応済み ${resolved} 件` : `${unresolved} 件`}</span>
        <button
          onClick={() => setOpen(false)}
          aria-label="コメントを閉じる"
          className="ml-auto px-1 text-sm"
          style={{ color: "var(--text-secondary)" }}
        >
          ×
        </button>
      </div>
      {draft && (
        <div className="px-3 py-2 border-b shrink-0" style={{ borderColor: "var(--border-color)" }}>
          <div className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
            {[draft.filePath.split("/").pop(), placeLabel(draft.place)].filter(Boolean).join(" · ")}
          </div>
          <Quote text={draft.quote} />
          <BodyInput
            label="コメント"
            submitLabel="追加"
            focusKey={draft}
            value={draftBody}
            onChange={setDraftBody}
            onSubmit={() => void addDraft()}
            onCancel={cancelDraft}
          />
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        {comments.length === 0 && !draft && (
          <p className="px-3 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
            Markdown、PDF、テキスト、差分の文章か、CSV と Excel のセルを選び、⇧⌘M か右クリックからコメントを付けます。まとめてコピーすると、AI
            エージェントへの指示として貼り付けられます。
          </p>
        )}
        {groupByFile(comments).map(([path, list]) => (
          <section key={path}>
            <h3
              className="px-3 py-1 text-xs truncate sticky top-0"
              title={path}
              style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}
            >
              {shortPath(path, root)}
            </h3>
            <ul>
              {list.map((c) => (
                <CommentItem key={c.id} comment={c} onJump={() => onJump(path, c.place)} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {comments.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 py-2 shrink-0 border-t" style={{ borderColor: "var(--border-color)" }}>
          <label className="w-full flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            <input
              type="checkbox"
              checked={redactQuotes}
              onChange={(e) => useSettingsStore.getState().setRedactQuotes(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            引用の API キーやメールアドレスなどを伏せる
          </label>
          <button className={buttonClass} style={buttonStyle} onClick={clear}>すべて消す</button>
          {resolved > 0 && (
            <button className={buttonClass} style={buttonStyle} onClick={clearResolved}>対応済みを消す</button>
          )}
          <button className={`${buttonClass} ml-auto`} style={primaryStyle} disabled={unresolved === 0} onClick={() => void copyAll()}>
            まとめてコピー
          </button>
        </div>
      )}
    </aside>
  );
}
