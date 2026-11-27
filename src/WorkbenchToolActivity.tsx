import { useState } from "react";
import { ChevronRight, SquareTerminal } from "lucide-react";
import { textFromContent } from "./messageUtils";
import type { ToolRun } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import { useTranscriptDisclosure } from "./transcript/TranscriptDisclosure";

const EXPLORATION = new Set(["read", "grep", "find", "ls", "glob"]);
const COMMANDS = new Set(["bash", "powershell", "shell", "terminal"]);
const EDITS = new Set(["write", "edit", "apply_patch", "multiedit"]);
const MAX_VISIBLE_OUTPUT = 20_000;

function outputText(value: unknown) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const content = textFromContent(value);
    if (content) return content;
  }
  if (value && typeof value === "object" && "content" in value) {
    const content = textFromContent(value.content);
    if (content) return content;
  }
  return value === undefined ? "" : JSON.stringify(value, null, 2);
}

function ToolStep({ run, text }: { run: ToolRun; text: WorkbenchText }) {
  const [open, setOpen] = useTranscriptDisclosure(`tool:${run.id}`);
  const [copied, setCopied] = useState(false);
  const output = open ? outputText(run.result ?? run.partial ?? run.args) : "";
  const label = run.status === "unreported" ? text.requested : run.status === "error" ? text.failed
    : run.status === "done" ? text.completed : text.running;

  return (
    <details className="wb-tool-step" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-status={run.status}>
        <ChevronRight size={13} /><code>{run.name}</code><span>{label}</span>
      </summary>
      {output ? (
        <>
          <pre>{output.length > MAX_VISIBLE_OUTPUT ? `${output.slice(0, MAX_VISIBLE_OUTPUT)}\n…` : output}</pre>
          {output.length > MAX_VISIBLE_OUTPUT ? (
            <button type="button" onClick={() => void navigator.clipboard.writeText(output).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? text.copied : text.copyResult}
            </button>
          ) : null}
        </>
      ) : null}
    </details>
  );
}

export function WorkbenchToolActivity({ runs, text }: { runs: ToolRun[]; text: WorkbenchText }) {
  const [open, setOpen] = useTranscriptDisclosure("activity");
  if (!runs.length) return null;
  const tally = { explore: 0, commandRuns: 0, editRuns: 0, otherRuns: 0 };
  let startedAt = Infinity;
  let endedAt = 0;
  let active = false;
  let failed = false;
  for (const run of runs) {
    const name = run.name.toLowerCase();
    const kind = EXPLORATION.has(name) ? "explore" : COMMANDS.has(name) ? "commandRuns" : EDITS.has(name) ? "editRuns" : "otherRuns";
    tally[kind] += 1;
    startedAt = Math.min(startedAt, run.startedAt ?? Infinity);
    endedAt = Math.max(endedAt, run.endedAt ?? 0);
    active ||= run.status === "running";
    failed ||= run.status === "error";
  }
  const outcome = failed ? "error" : active ? "running" : "idle";
  return (
    <details className="wb-tool-group" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label={text.toolWork} data-status={outcome}>
        <i /><SquareTerminal size={15} />
        <span className="wb-tool-counts">
          {(Object.keys(tally) as Array<keyof typeof tally>).filter((key) => tally[key]).map((key) => (
            <span key={key}>{text[key]} <strong>{tally[key]}</strong></span>
          ))}
        </span>
        {endedAt > startedAt && !active ? <time>{((endedAt - startedAt) / 1000).toFixed(1)} s</time> : null}
        <ChevronRight className="wb-tool-chevron" size={14} />
      </summary>
      {open ? <div className="wb-tool-steps">{runs.map((run) => <ToolStep run={run} text={text} key={run.id} />)}</div> : null}
    </details>
  );
}
