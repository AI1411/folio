import { create } from "zustand";
import type { ChartSettings } from "../lib/chart";

/** SQL パネルのグラフ。ほかはタブの ID を使う */
export const SQL_CHART = "sql";

interface ChartState {
  /** 表の代わりにグラフを出しているもの。タブの ID か SQL_CHART */
  open: Record<string, boolean>;
  /** 利用者が変えた軸と形。別の列の表になったら使わない */
  settings: Record<string, { columns: string; value: ChartSettings }>;
}

export const useChartStore = create<ChartState>(() => ({ open: {}, settings: {} }));

export const toggleChart = (key: string) =>
  useChartStore.setState((s) => ({ open: { ...s.open, [key]: !s.open[key] } }));

export const keepChartSettings = (key: string, columns: string, value: ChartSettings) =>
  useChartStore.setState((s) => ({ settings: { ...s.settings, [key]: { columns, value } } }));

export function forgetChart(tabId: string): void {
  useChartStore.setState((s) => {
    const open = { ...s.open }, settings = { ...s.settings };
    delete open[tabId];
    delete settings[tabId];
    return { open, settings };
  });
}
