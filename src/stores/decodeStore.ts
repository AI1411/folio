import { create } from "zustand";
import type { Reading } from "../lib/decodeValue";

/** 読み解いた値。画面を閉じると捨て、どこにも保存しない */
export const useDecodeStore = create<{ readings: Reading[] | null }>(() => ({ readings: null }));
