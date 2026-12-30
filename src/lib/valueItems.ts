import type { ContextMenuItem } from "../components/ContextMenu";
import { useDecodeStore } from "../stores/decodeStore";
import { readValue } from "./decodeValue";

/** 選んだ文字やセルの値に対する、右クリックメニューの項目 */
export function valueItems(text: string): ContextMenuItem[] {
  const readings = readValue(text);
  if (readings.length === 0) return [];
  return [{ label: "読み解く", onClick: () => useDecodeStore.setState({ readings }) }];
}
