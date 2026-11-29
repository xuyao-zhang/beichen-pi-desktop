import { Activity } from "lucide-react";
import type { Locale } from "../types.ts";
import { toolKindLabel } from "../toolActivitySummary.ts";
import { formatContextUsage } from "../contextFormat.ts";
import { formatActiveTime, sessionDetailsCopy } from "./sessionDetailsCopy.ts";
import type { SessionTelemetry } from "./sessionTelemetry.ts";
import "./sessionDetails.css";

const FILES_SHOWN = 12;

/** The Session Details pane (W08): status and identity, then the session's real activity and usage. */
export function SessionDetails({ locale, title, status, workspace, cwd, model, thinking, sessionId, telemetry, labels, onUsage }: {
  locale: Locale;
  title: string;
  status: string;
  workspace: string;
  cwd: string;
  model?: string;
  thinking: string;
  sessionId?: string;
  telemetry: SessionTelemetry;
  labels: { status: string; workspace: string; model: string; thinking: string; sessionId: string; openUsage: string };
  onUsage: () => void;
}) {
  const text = sessionDetailsCopy(locale);
  const numbers = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en");
  const clock = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "numeric", minute: "2-digit" });
  const money = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  const { tokens, context } = telemetry;
  const failures = telemetry.toolFailures ? ` · ${text.toolFailures(telemetry.toolFailures)}` : "";
  return <>
    <h3 title={title}>{title}</h3>
    <dl>
      <div><dt>{labels.status}</dt><dd>{status}</dd></div>
      <div><dt>{labels.workspace}</dt><dd title={cwd}>{workspace}</dd></div>
      {model ? <div><dt>{labels.model}</dt><dd>{model}</dd></div> : null}
      <div><dt>{labels.thinking}</dt><dd>{thinking}</dd></div>
      {sessionId ? <div><dt>{labels.sessionId}</dt><dd title={sessionId}>{sessionId}</dd></div> : null}
    </dl>

    <h4 className="wb-details-heading">{text.activity}</h4>
    <dl data-details-section="activity">
      <div><dt>{text.prompts}</dt><dd>{numbers.format(telemetry.prompts)}</dd></div>
      <div><dt>{text.replies}</dt><dd>{numbers.format(telemetry.replies)}</dd></div>
      <div><dt>{text.toolCalls}</dt><dd>{numbers.format(telemetry.toolCalls)}{failures}</dd></div>
    </dl>
    {telemetry.toolKinds.length ? <ul className="wb-details-kinds" aria-label={text.toolCalls}>
      {telemetry.toolKinds.map(({ kind, count }) => <li key={kind} data-kind={kind}><span>{toolKindLabel(locale, kind)}</span><strong>{numbers.format(count)}</strong></li>)}
    </ul> : null}
    <dl data-details-section="activity-more">
      {telemetry.stopped ? <div><dt>{text.stoppedTurns}</dt><dd>{numbers.format(telemetry.stopped)}</dd></div> : null}
      {telemetry.errors ? <div><dt>{text.failedReplies}</dt><dd>{numbers.format(telemetry.errors)}</dd></div> : null}
      {telemetry.startedAt !== undefined && telemetry.lastActivityAt !== undefined ? <>
        <div><dt>{text.active}</dt><dd>{formatActiveTime(text, telemetry.lastActivityAt - telemetry.startedAt)}</dd></div>
        <div><dt>{text.lastActivity}</dt><dd><time dateTime={new Date(telemetry.lastActivityAt).toISOString()}>{clock.format(telemetry.lastActivityAt)}</time></dd></div>
      </> : null}
    </dl>

    <h4 className="wb-details-heading">{text.usage}</h4>
    {tokens || context ? <dl data-details-section="usage">
      {context ? <div className="wb-details-context">
        <dt>{text.context}</dt>
        <dd>
          <span>{formatContextUsage(context.tokens, context.window, context.percent, locale)}</span>
          <meter min={0} max={100} value={Math.min(100, Math.max(0, context.percent))} aria-label={text.context} />
        </dd>
      </div> : null}
      {tokens ? <>
        <div><dt>{text.input}</dt><dd>{numbers.format(tokens.input)}</dd></div>
        <div><dt>{text.output}</dt><dd>{numbers.format(tokens.output)}</dd></div>
        <div><dt>{text.cacheRead}</dt><dd>{numbers.format(tokens.cacheRead)}</dd></div>
        <div><dt>{text.cacheWrite}</dt><dd>{numbers.format(tokens.cacheWrite)}</dd></div>
        <div><dt>{text.total}</dt><dd>{numbers.format(tokens.total)}</dd></div>
      </> : null}
      {telemetry.cost ? <div><dt>{text.cost}</dt><dd>{money.format(telemetry.cost)}</dd></div> : null}
    </dl> : <p className="wb-empty">{text.noTelemetry}</p>}

    <h4 className="wb-details-heading">{text.files}</h4>
    {telemetry.editedFiles.length ? <ul className="wb-details-files" data-details-section="files">
      {telemetry.editedFiles.slice(0, FILES_SHOWN).map((file) => <li key={file} title={file}><code>{file}</code></li>)}
      {telemetry.editedFiles.length > FILES_SHOWN ? <li className="wb-details-more">{text.moreFiles(telemetry.editedFiles.length - FILES_SHOWN)}</li> : null}
    </ul> : <p className="wb-empty">{text.noFiles}</p>}

    <button className="wb-btn wb-details-usage" type="button" onClick={onUsage}><Activity size={15} />{labels.openUsage}</button>
  </>;
}
