import { Layers } from "lucide-react";
import { sessionControlsCopy } from "./sessionControlsCopy";
import { formatTokens } from "./sessionControlsState";
import { useTranscriptDisclosure } from "./transcript/TranscriptDisclosure";
import { TranscriptMarkdown } from "./transcript/TranscriptMarkdown";
import type { Locale } from "./types";
import "./sessionControls.css";

/**
 * Pi's compaction node as it appears in the active context. Turns before it stay
 * in the native session file; the Rewind timeline and forks can reopen them.
 */
export function WorkbenchCompactionMarker({ summary, tokensBefore, locale }: {
  summary: string;
  tokensBefore?: unknown;
  locale: Locale;
}) {
  const text = sessionControlsCopy(locale);
  const [open, setOpen] = useTranscriptDisclosure("compaction-summary");
  const before = typeof tokensBefore === "number" ? formatTokens(tokensBefore, locale) : undefined;
  return <details className="wb-compaction-marker" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>
      <Layers size={14} aria-hidden="true" />
      <strong>{text.compactedTitle}</strong>
      {before ? <span>{text.compactedBefore(before)}</span> : null}
    </summary>
    <p className="wb-compaction-note">{text.compactedNote}</p>
    {open ? <TranscriptMarkdown source={summary} /> : null}
  </details>;
}
