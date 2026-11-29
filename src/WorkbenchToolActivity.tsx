import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { usePreference } from "./settings/usePreferences.ts";
import { textFromContent } from "./messageUtils";
import type { Locale, ToolRun } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import { useTranscriptDisclosure } from "./transcript/TranscriptDisclosure";
import {
  classifyToolRun,
  describeToolSummary,
  formatToolDuration,
  summarizeToolRuns,
  toolKindLabel,
  toolRunCommand,
  toolRunDetail,
} from "./toolActivitySummary";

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

function argumentsText(run: ToolRun) {
  const command = toolRunCommand(run);
  if (command) return command;
  if (run.args === undefined || run.args === null) return "";
  return typeof run.args === "string" ? run.args : JSON.stringify(run.args, null, 2);
}

function ToolStep({ run, text, locale }: { run: ToolRun; text: WorkbenchText; locale: Locale }) {
  const [open, setOpen] = useTranscriptDisclosure(`tool:${run.id}`);
  const [copied, setCopied] = useState(false);
  const kind = classifyToolRun(run);
  const detail = toolRunDetail(run);
  const input = open ? argumentsText(run) : "";
  const evidence = run.result ?? run.partial;
  const output = open && evidence !== undefined ? outputText(evidence) : "";
  // Round 4: finished steps carry no "Completed" text; only a failure or a running step says so.
  const label = run.status === "unreported" ? text.requested : run.status === "error" ? text.failed
    : run.status === "done" ? "" : text.running;

  return (
    <details className="wb-tool-step" data-kind={kind} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-status={run.status} title={detail || run.name}>
        <ChevronRight size={13} aria-hidden="true" />
        <code>{run.name}</code>
        {detail ? <span className="wb-tool-detail">{detail}</span> : null}
        {label ? <span className="wb-tool-state">{label}</span> : null}
      </summary>
      {open ? (
        <div className="wb-tool-evidence">
          {input ? <div className="wb-tool-input" role="group" aria-label={toolKindLabel(locale, kind)}><code>{input}</code></div> : null}
          {output ? (
            <>
              <pre className="wb-tool-output">{output.length > MAX_VISIBLE_OUTPUT ? `${output.slice(0, MAX_VISIBLE_OUTPUT)}\n…` : output}</pre>
              {output.length > MAX_VISIBLE_OUTPUT ? (
                <button type="button" onClick={() => void navigator.clipboard.writeText(output).then(() => setCopied(true), () => setCopied(false))}>
                  {copied ? text.copied : text.copyResult}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

export function WorkbenchToolActivity({ runs, text, locale = "en" }: { runs: ToolRun[]; text: WorkbenchText; locale?: Locale }) {
  // interface.toolDetail: collapsed shows only "Worked for", summary adds the counts, detailed starts expanded.
  const [detail] = usePreference("interface.toolDetail");
  const [open, setOpen] = useTranscriptDisclosure("activity", detail === "detailed");
  const summary = useMemo(() => summarizeToolRuns(runs), [runs]);
  if (!runs.length) return null;
  const running = summary.status === "running";
  const worked = running ? (locale === "zh" ? "正在工作" : "Working")
    : summary.durationMs !== null ? (locale === "zh" ? `已工作 ${formatToolDuration(locale, summary.durationMs)}` : `Worked for ${formatToolDuration(locale, summary.durationMs)}`)
      : (locale === "zh" ? "已完成的步骤" : "Steps");
  return (
    <details className="wb-tool-group" data-tool-total={summary.total} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label={describeToolSummary(locale, text.toolWork, summary)} data-status={summary.status}>
        <ChevronRight className="wb-tool-chevron" size={14} aria-hidden="true" />
        <span className="wb-tool-worked">{worked}</span>
        <span className="wb-tool-counts">
          {summary.counts.map(({ kind, count }) => (
            <span key={kind} data-kind={kind}>{toolKindLabel(locale, kind)} <strong>{count}</strong></span>
          ))}
          {summary.failed ? <span className="wb-tool-failed">{text.failed} <strong>{summary.failed}</strong></span> : null}
        </span>
      </summary>
      {open ? <div className="wb-tool-steps">{runs.map((run) => <ToolStep run={run} text={text} locale={locale} key={run.id} />)}</div> : null}
    </details>
  );
}
