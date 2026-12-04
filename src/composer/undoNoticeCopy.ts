import type { Locale } from "../types.ts";

export const UNDO_NOTICE_MS = 6_000;

const COPY = { zh: { undo: "撤销" }, en: { undo: "Undo" } } as const;

export const undoNoticeCopy = (locale: Locale) => COPY[locale];

export interface UndoOffer { id: number; message: string; undo: () => void | Promise<void> }
