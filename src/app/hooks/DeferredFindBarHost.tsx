import { useMemo } from "react";
import { FindBar } from "../../shell/FindBar";
import { plainMessageText } from "../../shell/findText";
import type { AgentMessage, Locale } from "../../types";

export function DeferredFindBarHost({
  locale,
  rows,
  reveal,
  onClose,
  focusToken,
}: {
  locale: Locale;
  rows: Array<{ id: string; message: AgentMessage }>;
  reveal: (id: string) => void;
  onClose: () => void;
  focusToken: number;
}) {
  const findRows = useMemo(
    () => rows.map((row) => ({ id: row.id, text: plainMessageText(row.message) })),
    [rows],
  );
  return <FindBar locale={locale} rows={findRows} reveal={reveal} onClose={onClose} focusToken={focusToken} />;
}
