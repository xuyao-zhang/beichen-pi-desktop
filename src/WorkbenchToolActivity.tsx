import { useMemo, useState, type MouseEvent } from "react";
import { Check, ChevronRight, FilePen, FileText, FolderOpen, Globe, Search, Shrink, SquareTerminal, TriangleAlert, Wrench, type LucideIcon } from "lucide-react";
import { usePreference } from "./settings/usePreferences.ts";
import { textFromContent } from "./messageUtils";
import type { Locale, ToolRun } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import { useTranscriptDisclosure } from "./transcript/TranscriptDisclosure";
import { classifyToolRun, describeToolSummary, formatToolDuration, summarizeToolRuns, toolRunCommand, toolRunDetail, type ToolKind } from "./toolActivitySummary";
import {
  groupToolRuns,
  middleEllipsis,
  toolCountPhrase,
  toolEditStats,
  toolFailedLabel,
  toolGroupLabel,
  toolOtherFailures,
  toolTestOutcome,
  toolTestOutcomeLabel,
  toolTestPassed,
  toolVerb,
  toolWorkedLabel,
} from "./toolActivityWords";
import "./transcript/toolActivity.css";
import "./welcome/surfaceCraft.css";

const MAX_VISIBLE_OUTPUT = 20_000;
const HEAVY_OUTPUT_TOKENS = 1_500;
const HIGH_OUTPUT_TOKENS = 4_000;

function estimateOutputTokens(value: unknown): number {
  const raw = outputText(value);
  if (!raw) return 0;
  return Math.ceil(raw.length / 3.6);
}

function formatTokenWeight(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`;
  return String(tokens);
}

/** One 14 px icon per kind of step. */
const KIND_ICONS: Record<ToolKind, LucideIcon> = {
  read: FileText, search: Search, list: FolderOpen, test: SquareTerminal, command: SquareTerminal, edit: FilePen, web: Globe, other: Wrench,
};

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

/** The right-hand result of a step: a failure, the running state, the changed lines, the test result or the time it took. */
function stepResult(run: ToolRun, kind: ToolKind, locale: Locale, text: WorkbenchText) {
  // A failed step is a warning mark; the word stays for screen readers.
  if (run.status === "error") return { tone: "fail", content: <><TriangleAlert size={12} strokeWidth={1.75} aria-hidden="true" /><span className="wb-visually-hidden">{text.failed}</span></> };
  if (run.status === "running") return { tone: "meta", content: <>{text.running}</> };
  if (run.status === "unreported") return { tone: "meta", content: <>{text.requested}</> };
  if (kind === "edit") {
    const stats = toolEditStats(run);
    if (stats) return { tone: "meta", content: <><span className="wb-tool-add">+{stats.added}</span> <span className="wb-tool-remove">−{stats.removed}</span></> };
  }
  if (kind === "test") {
    const passed = toolTestPassed(locale, outputText(run.result));
    if (passed) return { tone: "good", content: <><Check size={12} aria-hidden="true" />{passed}</> };
  }
  // Only a step that took a second or more says how long: "1 ms" on thirty reads is noise.
  if (typeof run.startedAt === "number" && typeof run.endedAt === "number" && run.endedAt - run.startedAt >= 1000) {
    return { tone: "meta", content: <>{formatToolDuration(locale, run.endedAt - run.startedAt)}</> };
  }
  return undefined;
}

/**
 * A step inside a group: one flat 24 px line (target and result), the last level of nesting. Only a failed step keeps the
 * disclosure that shows its output.
 */
function ToolStepLine({ run, text, locale }: { run: ToolRun; text: WorkbenchText; locale: Locale }) {
  if (run.status === "error") return <ToolStep run={run} text={text} locale={locale} />;
  const kind = classifyToolRun(run);
  const target = toolRunDetail(run, 400);
  const shown = kind === "read" || kind === "edit" || kind === "list" ? middleEllipsis(target, 72) : target;
  const result = stepResult(run, kind, locale, text);
  return (
    <div className="wb-tool-line" data-kind={kind} title={target}>
      {shown ? <code className="wb-tool-detail">{shown}</code> : <span className="wb-tool-verb">{toolVerb(locale, kind, run.status === "running")}</span>}
      {result ? <span className="wb-tool-result" data-tone={result.tone}>{result.content}</span> : null}
    </div>
  );
}

/** "30 reads" with the number in its own element, so the count is addressable. */
function CountPhrase({ kind, phrase }: { kind: ToolKind; phrase: string }) {
  const [, before = "", count = "", after = ""] = /^(\D*)(\d+)(.*)$/.exec(phrase) ?? [];
  return <span data-kind={kind}>{before}<strong>{count}</strong>{after}</span>;
}

function ToolStep({ run, text, locale }: { run: ToolRun; text: WorkbenchText; locale: Locale }) {
  const [open, setOpen] = useTranscriptDisclosure(`tool:${run.id}`, run.status === "error");
  const [copied, setCopied] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compacted, setCompacted] = useState(false);
  const kind = classifyToolRun(run);
  const Icon = KIND_ICONS[kind];
  const target = toolRunDetail(run, 400);
  const shown = kind === "read" || kind === "edit" || kind === "list" ? middleEllipsis(target, 72) : target;
  const verb = toolVerb(locale, kind, run.status === "running");
  const result = stepResult(run, kind, locale, text);
  // The row's own target already says what was read, searched or run; the raw arguments appear only for a step whose row has no target.
  const input = open && !shown ? argumentsText(run) : "";
  const evidence = run.result ?? run.partial;
  const output = open && evidence !== undefined ? outputText(evidence) : "";
  const outputTokens = useMemo(
    () => (evidence !== undefined ? estimateOutputTokens(evidence) : 0),
    [evidence],
  );
  const isHeavy = outputTokens > HEAVY_OUTPUT_TOKENS;

  const compactInContext = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const api = window.beichen?.contextXray?.applyDirective;
    if (!api || compacting) return;
    setCompacting(true);
    void api({ entryId: run.id, action: compacted ? "restore" : "mask" })
      .then(() => setCompacted((current) => !current))
      .catch(() => undefined)
      .finally(() => setCompacting(false));
  };

  return (
    <details className="wb-tool-step" data-kind={kind} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-status={run.status} title={target ? `${verb} ${target}` : verb}>
        <Icon className="wb-tool-icon" size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="wb-tool-verb">{verb}</span>
        {shown ? <code className="wb-tool-detail">{shown}</code> : null}
        {isHeavy ? (
          <>
            <span
              className="wb-tool-token-pill"
              data-heavy={outputTokens >= HIGH_OUTPUT_TOKENS ? "high" : "medium"}
              data-testid="tool-token-weight"
              title={locale === "zh" ? `约 ${outputTokens.toLocaleString()} tokens` : `~${outputTokens.toLocaleString()} tokens`}
            >
              {formatTokenWeight(outputTokens)}
            </span>
            <button
              type="button"
              className="wb-tool-compact-btn"
              data-testid="tool-compact-context"
              data-compacted={compacted ? "true" : undefined}
              disabled={compacting}
              onClick={compactInContext}
            >
              <Shrink size={12} strokeWidth={1.75} aria-hidden="true" />
              {compacted
                ? (locale === "zh" ? "已在上下文精简" : "Compacted")
                : (locale === "zh" ? "在上下文中精简" : "Compact in context")}
            </button>
          </>
        ) : null}
        {result ? <span className="wb-tool-result" data-tone={result.tone}>{result.content}</span> : null}
      </summary>
      {open ? (
        <div className="wb-tool-evidence">
          {input ? <div className="wb-tool-input" role="group" aria-label={verb}><code>{input}</code></div> : null}
          {output ? (
            <>
              <pre className="wb-tool-output">{output.length > MAX_VISIBLE_OUTPUT ? `${output.slice(0, MAX_VISIBLE_OUTPUT)}\n…` : output}</pre>
              <button type="button" className="wb-tool-copy" onClick={() => void navigator.clipboard.writeText(output).then(() => setCopied(true), () => setCopied(false))}>
                {copied ? text.copied : locale === "zh" ? "复制输出" : "Copy output"}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

/** Three or more steps of one kind in a row, folded into one row such as "Read 30 files". */
function ToolStepGroup({ kind, runs, text, locale, id }: { kind: ToolKind; runs: ToolRun[]; text: WorkbenchText; locale: Locale; id: string }) {
  const failed = runs.filter((run) => run.status === "error").length;
  const running = runs.some((run) => run.status === "running");
  const [open, setOpen] = useTranscriptDisclosure(`tool-group:${id}`, failed > 0);
  const Icon = KIND_ICONS[kind];
  return (
    <details className="wb-tool-step wb-tool-substeps" data-kind={kind} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-status={failed ? "error" : running ? "running" : "done"}>
        <ChevronRight className="wb-tool-group-chevron" size={12} aria-hidden="true" />
        <Icon className="wb-tool-icon" size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="wb-tool-verb">{toolGroupLabel(locale, kind, runs.length)}</span>
        {failed ? <span className="wb-tool-result" data-tone="fail"><TriangleAlert size={12} strokeWidth={1.75} aria-hidden="true" />
          <span className="wb-visually-hidden">{toolFailedLabel(locale, failed)}</span></span>
          : running ? <span className="wb-tool-result" data-tone="meta">{text.running}</span> : null}
      </summary>
      {open ? <div className="wb-tool-nested">{runs.map((run) => <ToolStepLine run={run} text={text} locale={locale} key={run.id} />)}</div> : null}
    </details>
  );
}

function publishedArtifactMeta(run: ToolRun): { id: string; kind: string; title: string } | null {
  if (run.name !== "publish_artifact" || run.status !== "done") return null;
  const args = run.args && typeof run.args === "object" ? (run.args as Record<string, unknown>) : {};
  const kind = typeof args.kind === "string" ? args.kind.trim() : "";
  const title = typeof args.title === "string" ? args.title.trim() : "";
  return { id: run.id, kind: kind || "artifact", title };
}

function publishedArtifactKindLabel(locale: Locale, kind: string): string {
  if (locale === "zh") {
    if (kind === "interactive") return "交互交付物";
    if (kind === "canvas") return "实时画布";
    if (kind === "verification") return "验证报告";
    if (kind === "plan") return "实施计划";
    return "交付物";
  }
  if (kind === "interactive") return "Interactive";
  if (kind === "canvas") return "Canvas";
  if (kind === "verification") return "Verification";
  if (kind === "plan") return "Plan";
  return "Artifact";
}

export function WorkbenchToolActivity({ runs, text, locale = "en" }: { runs: ToolRun[]; text: WorkbenchText; locale?: Locale }) {
  // interface.toolDetail: collapsed shows only "Worked for", summary adds the counts, detailed starts expanded.
  const [detail] = usePreference("interface.toolDetail");
  const [open, setOpen] = useTranscriptDisclosure("activity", detail === "detailed");
  const summary = useMemo(() => summarizeToolRuns(runs), [runs]);
  const rows = useMemo(() => groupToolRuns(runs), [runs]);
  const published = useMemo(
    () => runs.map(publishedArtifactMeta).filter((item): item is NonNullable<typeof item> => item !== null),
    [runs],
  );
  if (!runs.length) return null;
  const outcome = toolTestOutcome(runs);
  const otherFailures = toolOtherFailures(runs);
  const revealArtifacts = () => {
    window.dispatchEvent(new CustomEvent("beichen:open-inspector-tab", { detail: { tab: "artifacts" } }));
  };
  return (
    <>
      <details className="wb-tool-group" data-tool-total={summary.total} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary aria-label={describeToolSummary(locale, text.toolWork, summary)} data-status={summary.status}>
          <ChevronRight className="wb-tool-chevron" size={14} aria-hidden="true" />
          <span className="wb-tool-worked">{toolWorkedLabel(locale, summary)}</span>
          <span className="wb-tool-counts">
            {summary.counts.filter(({ kind }) => kind !== "test").map(({ kind, count }) => (
              <CountPhrase key={kind} kind={kind} phrase={toolCountPhrase(locale, kind, count)} />
            ))}
            {outcome ? <span className="wb-tool-outcome" data-outcome={outcome}>
              {outcome === "passed" ? <Check size={12} aria-hidden="true" /> : null}{toolTestOutcomeLabel(locale, outcome)}
            </span> : null}
            {otherFailures ? <span className="wb-tool-failed">{toolFailedLabel(locale, otherFailures)}</span> : null}
          </span>
        </summary>
        {open ? <div className="wb-tool-steps">{rows.map((row) => row.kind === "group"
          ? <ToolStepGroup kind={row.toolKind} runs={row.runs} text={text} locale={locale} id={row.runs[0].id} key={row.runs[0].id} />
          : <ToolStep run={row.run} text={text} locale={locale} key={row.run.id} />)}</div> : null}
      </details>
      {published.length > 0 ? (
        <div className="wb-artifact-reveal-strip">
          {published.map((item) => (
            <button
              key={item.id}
              type="button"
              className="wb-artifact-reveal-pill"
              data-artifact-kind={item.kind}
              onClick={revealArtifacts}
            >
              <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className="wb-artifact-reveal-kind">{publishedArtifactKindLabel(locale, item.kind)}</span>
              {item.title ? <span className="wb-artifact-reveal-title">{middleEllipsis(item.title, 48)}</span> : null}
              <span className="wb-artifact-reveal-cta">{locale === "zh" ? "打开交付物" : "Open artifact"}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
