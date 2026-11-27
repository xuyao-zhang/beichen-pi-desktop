import { createContext, useCallback, useContext, useState } from "react";

export type TranscriptDisclosures = Map<string, Map<string, boolean>>;

export const TranscriptDisclosureRow = createContext<{ id: string; store: TranscriptDisclosures } | undefined>(undefined);

export function useTranscriptDisclosure(key: string, initiallyOpen = false) {
  const row = useContext(TranscriptDisclosureRow);
  const [open, setOpen] = useState(() => row?.store.get(row.id)?.get(key) ?? initiallyOpen);
  const update = useCallback((value: boolean) => {
    if (row) {
      let entries = row.store.get(row.id);
      if (!entries) {
        entries = new Map();
        row.store.set(row.id, entries);
      }
      if (value === initiallyOpen) {
        entries.delete(key);
        if (!entries.size) row.store.delete(row.id);
      } else {
        entries.set(key, value);
      }
    }
    setOpen(value);
  }, [initiallyOpen, key, row]);
  return [open, update] as const;
}
