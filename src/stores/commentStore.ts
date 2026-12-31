import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { anchorOf, formatPrompt, groupByFile, isUnresolved, parseComments, redactQuote, relocate, type Comment } from "../lib/comments";
import { relocateCells } from "../lib/locateRows";
import { Redactor } from "../lib/redact";
import { useSettingsStore } from "./settingsStore";
import { copyText } from "../lib/clipboard";
import { readMarkdown } from "../lib/markdownCommands";
import type { Passage } from "../lib/passage";
import { supportsLine } from "../lib/quickOpen";
import { readText } from "../lib/textCommands";
import { useFolderStore } from "./folderStore";
import { showError, showInfo } from "./toastStore";

const STORAGE_KEY = "comments";

interface CommentState {
  comments: Comment[];
  isOpen: boolean;
  /** これからコメントを書く箇所 */
  draft: Passage | null;
  draftBody: string;
  setOpen: (isOpen: boolean) => void;
  startDraft: (passage: Passage) => void;
  setDraftBody: (body: string) => void;
  cancelDraft: () => void;
  addDraft: () => Promise<void>;
  edit: (id: string, body: string) => void;
  remove: (id: string) => void;
  /** 対応済みにする。その id のコメントが無ければ false */
  resolve: (id: string, note: string) => boolean;
  reopen: (id: string) => void;
  clear: () => void;
  clearResolved: () => void;
  /** ファイルが書き換わっていたら、コメントの行を今の内容に合わせ直す */
  refresh: () => Promise<void>;
  copyAll: () => Promise<void>;
  loadFromDisk: () => Promise<void>;
}

function redacted(redactor: Redactor | null): string {
  if (!redactor) return "AI エージェントに貼り付けて使えます";
  const summary = redactor.summary();
  return `引用の${summary ? `${summary}を伏せました` : "中に、伏せるものは見つかりませんでした"}。見つけられないものもあるので、貼り付ける前に確かめてください`;
}

/** 行で場所を指す形式の、今の内容。読めなければ null */
async function readSource(path: string): Promise<string | null> {
  if (!supportsLine(path)) return null;
  try {
    return /\.(md|markdown)$/i.test(path) ? (await readMarkdown(path)).raw : (await readText(path)).text;
  } catch {
    return null;
  }
}

export const useCommentStore = create<CommentState>((set, get) => {
  const save = (comments: Comment[]) => {
    set({ comments });
    invoke("save_app_data", { key: STORAGE_KEY, value: JSON.stringify(comments) }).catch((e) =>
      showError(`コメントを保存できませんでした: ${String(e)}`)
    );
  };

  const drop = (matches: (comment: Comment) => boolean) => {
    const removed = get().comments.filter(matches);
    save(get().comments.filter((c) => !matches(c)));
    showInfo(`${removed.length} 件のコメントを消しました`, {
      action: { label: "元に戻す", onClick: () => save([...removed, ...get().comments]) },
    });
  };

  return {
    comments: [],
    isOpen: false,
    draft: null,
    draftBody: "",

    setOpen: (isOpen) => set({ isOpen }),
    // 書きかけの文は、箇所を選び直しても残す
    startDraft: (draft) => set({ draft, isOpen: true }),
    setDraftBody: (draftBody) => set({ draftBody }),
    cancelDraft: () => set({ draft: null, draftBody: "" }),

    addDraft: async () => {
      const { draft, draftBody } = get();
      if (!draft || !draftBody.trim()) return;
      set({ draft: null, draftBody: "" });
      const { filePath, place, quote } = draft;
      const source = place.kind === "lines" ? (draft.source ?? (await readSource(filePath))) : null;
      const comment: Comment = {
        id: crypto.randomUUID(),
        filePath,
        place,
        quote,
        body: draftBody.trim(),
        anchor: draft.anchor !== undefined ? draft.anchor : source === null ? null : anchorOf(source, place),
        stale: false,
      };
      save([...get().comments, comment]);
    },

    // 書き直したら、また対応してもらうものとして扱う
    edit: (id, body) => save(get().comments.map((c) => (c.id === id ? { ...c, body, resolved: undefined } : c))),
    remove: (id) => save(get().comments.filter((c) => c.id !== id)),
    resolve: (id, note) => {
      if (!get().comments.some((c) => c.id === id)) return false;
      save(get().comments.map((c) => (c.id === id ? { ...c, resolved: { note } } : c)));
      return true;
    },
    reopen: (id) => save(get().comments.map((c) => (c.id === id ? { ...c, resolved: undefined } : c))),
    clear: () => drop(() => true),
    clearResolved: () => drop((c) => !isUnresolved(c)),

    refresh: async () => {
      const anchored = get().comments.filter((c) => c.anchor !== null);
      const paths = [...new Set(anchored.filter((c) => c.place.kind === "lines").map((c) => c.filePath))];
      const tables = groupByFile(anchored.filter((c) => c.place.kind === "cells"));
      const moved = new Map((await Promise.all(tables.map(([path, list]) => relocateCells(path, list)))).flat().map((c) => [c.id, c]));
      const sources = new Map(await Promise.all(paths.map(async (p) => [p, await readSource(p)] as const)));
      let changed = false;
      const next = get().comments.map((c) => {
        const cells = moved.get(c.id);
        if (cells && c.place.kind === "cells") {
          if (cells.place === c.place && cells.stale === c.stale) return c;
          changed = true;
          return { ...c, place: cells.place, stale: cells.stale };
        }
        const source = sources.get(c.filePath);
        if (typeof source !== "string") return c;
        const now = relocate(c, source);
        if (now.stale === c.stale && now.place === c.place) return c;
        changed = true;
        return { ...c, ...now };
      });
      if (changed) save(next);
    },

    copyAll: async () => {
      await get().refresh();
      const { clear } = get();
      const redactor = useSettingsStore.getState().redactQuotes ? new Redactor() : null;
      const comments = get()
        .comments.filter(isUnresolved)
        .map((c) => (redactor ? redactQuote(c, redactor) : c));
      try {
        await copyText(formatPrompt(comments, useFolderStore.getState().root));
        showInfo(`${comments.length} 件のコメントをコピーしました。${redacted(redactor)}`, {
          action: { label: "コメントを消す", onClick: clear },
        });
      } catch (e) {
        showError(`コピーできませんでした: ${String(e)}`);
      }
    },

    loadFromDisk: async () => {
      try {
        const raw = await invoke<string | null>("load_app_data", { key: STORAGE_KEY });
        const saved = raw ? parseComments(JSON.parse(raw)) : [];
        // 読み込む間に付けたコメントを消さない
        if (saved.length > 0) set((s) => ({ comments: [...saved, ...s.comments] }));
      } catch (e) {
        console.warn("Failed to load comments:", e);
      }
    },
  };
});
