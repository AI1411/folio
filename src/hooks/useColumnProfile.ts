import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Profiles } from "../types";

/** これより早く終わる計算は、ファイルが書き換わるたびにやり直す */
const QUICK_MS = 500;
let lastJob = 0;

interface Loaded {
  source: string;
  version: number;
  result: Profiles | null;
  error: string | null;
}

/**
 * ファイル全体から計算した、列ごとの要約。active の間だけ計算する。
 * version は、ファイルが書き換わるたびに変わる番号
 */
export function useColumnProfile(
  target: { path: string; delimiter: string | null; sheet: string | null },
  version: number,
  active: boolean
) {
  const { path, delimiter, sheet } = target;
  const source = JSON.stringify([path, delimiter, sheet]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [running, setRunning] = useState<number | null>(null);
  const jobRef = useRef<number | null>(null);

  const cancel = useCallback(() => {
    const job = jobRef.current;
    if (job === null) return;
    jobRef.current = null;
    setRunning(null);
    invoke("cancel_profile", { job }).catch(() => {});
  }, []);

  const run = useCallback(async () => {
    cancel();
    const job = ++lastJob;
    jobRef.current = job;
    setRunning(job);
    const finish = (result: Profiles | null, error: string | null) => {
      if (jobRef.current !== job) return;
      jobRef.current = null;
      setRunning(null);
      setLoaded({ source, version, result, error });
    };
    try {
      finish(await invoke<Profiles>("profile_columns", { path, delimiter, sheet, job }), null);
    } catch (e) {
      finish(null, String(e));
    }
  }, [cancel, path, delimiter, sheet, source, version]);

  const current = loaded?.source === source ? loaded : null;
  const changed = current !== null && current.version !== version;
  const [stoppedAt, setStoppedAt] = useState<string | null>(null);
  const key = `${source}\n${version}`;
  const wanted =
    active && stoppedAt !== key && (current === null || (changed && (current.result?.elapsed_ms ?? 0) < QUICK_MS));
  useEffect(() => {
    if (!wanted) return;
    // 計算の始まりは画面に出すので、この効果の後で始める
    const timer = setTimeout(() => void run());
    return () => clearTimeout(timer);
  }, [wanted, run]);

  // 別のタブに移ったり閉じたりしたら、計算を続けない
  useEffect(() => (active ? cancel : undefined), [active, cancel, source]);

  return {
    result: current?.result ?? null,
    error: current?.error ?? null,
    running: running !== null || (wanted && current === null),
    /** 出している要約の後に、ファイルが書き換わった */
    changed,
    run: () => {
      setStoppedAt(null);
      void run();
    },
    stop: () => {
      setStoppedAt(key);
      cancel();
    },
  };
}
