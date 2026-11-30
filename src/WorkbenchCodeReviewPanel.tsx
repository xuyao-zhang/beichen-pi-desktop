import { useCallback, useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { ChevronRight, FileDiff, GitBranch, MessageSquarePlus, RefreshCw } from "lucide-react";
import type {
  CodeReview, CodeReviewDetails, CodeReviewMode, CodeReviewStart,
} from "../electron/code-review/contracts";
import { codeReviewCopy, codeReviewIssue, type CodeReviewCopy } from "./workbenchCodeReviewCopy";
import type { CodeReviewPanelApi, CodeReviewPanelIntent, CodeReviewSource } from "./workbenchCodeReviewTypes";
import type { Locale, ModelInfo } from "./types";
import "./workbenchCodeReview.css";

export interface WorkbenchCodeReviewPanelProps {
  scopeKey: string;
  locale: Locale;
  api: CodeReviewPanelApi;
  models: ModelInfo[];
  currentModel?: CodeReviewStart["model"];
  allowedThinkingLevels?: readonly string[];
  intent?: CodeReviewPanelIntent;
  onOpenSource?(source: CodeReviewSource): void | Promise<void>;
}

const MODES: CodeReviewMode[] = ["all", "staged", "unstaged"];
const SEVERITIES = ["critical", "high", "medium", "low"] as const;
const LIVE = new Set<CodeReview["state"]>(["starting", "active", "cancelling"]);
const pathsFrom = (text: string) => [...new Set(text.split(/\r?\n/).map((row) => row.trim()).filter(Boolean))];
const modelKey = (model: { provider: string; id: string }) => JSON.stringify([model.provider, model.id]);

export function WorkbenchCodeReviewPanel(props: WorkbenchCodeReviewPanelProps) {
  return <ScopedCodeReview key={props.scopeKey} {...props} />;
}

function ScopedCodeReview({ locale, api, models, currentModel, allowedThinkingLevels, intent, onOpenSource }: WorkbenchCodeReviewPanelProps) {
  const copy = codeReviewCopy(locale);
  const [reviews, setReviews] = useState<CodeReview[]>([]);
  const [details, setDetails] = useState<CodeReviewDetails>();
  const [mode, setMode] = useState<CodeReviewMode>("all");
  const [paths, setPaths] = useState("");
  const [focus, setFocus] = useState("");
  const [model, setModel] = useState<CodeReviewStart["model"]>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const selected = useRef("");
  const generation = useRef(0);
  const mounted = useRef(false);
  const locks = useRef(new Set<string>());
  const seenIntent = useRef<string | undefined>(undefined);
  const startButton = useRef<HTMLButtonElement>(null);
  const apiRef = useRef(api);
  apiRef.current = api;

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++generation.current;
    const client = apiRef.current;
    try {
      const rows = await client.list();
      if (request !== generation.current) return;
      setReviews(rows);
      setLoaded(true);
      const id = rows.find((entry) => entry.id === selected.current)?.id ?? rows[0]?.id ?? "";
      selected.current = id;
      if (!id) { setDetails(undefined); return; }
      const result = await client.details({ id });
      if (request === generation.current && result.review.id === id) setDetails(result);
    } catch (failure) {
      if (request === generation.current) setError(failure);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const off = api.onChange?.(refresh);
    return () => { mounted.current = false; generation.current++; off?.(); };
  }, [api.onChange, refresh]);
  const live = reviews.some((item) => LIVE.has(item.state)) || busy.includes("start");
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => { void refresh(); }, 1500);
    return () => clearInterval(timer);
  }, [live, refresh]);
  useEffect(() => {
    if (!intent || intent.requestId === seenIntent.current) return;
    seenIntent.current = intent.requestId;
    setMode(intent.mode);
    setPaths(intent.paths?.join("\n") ?? "");
    setFocus(intent.instruction);
    setError(undefined);
    // `/code-review` freezes the current Diff right away. Starting the Reviewer stays an explicit action.
    if (intent.capture) void capture(intent.mode, intent.paths ?? []);
  }, [intent]);

  async function run<T>(kind: string, action: () => Promise<T>, success?: (value: T) => void) {
    if (locks.current.has(kind)) return;
    locks.current.add(kind);
    setBusy([...locks.current]);
    setError(undefined);
    try {
      const value = await action();
      if (mounted.current) success?.(value);
    } catch (failure) {
      if (mounted.current) setError(failure);
    } finally {
      locks.current.delete(kind);
      if (mounted.current) {
        setBusy([...locks.current]);
        void refresh();
      }
    }
  }

  function capture(selectedMode: CodeReviewMode, selectedPaths: string[]) {
    return run("capture", () => apiRef.current.create({ mode: selectedMode, ...(selectedPaths.length ? { paths: selectedPaths } : {}) }), (created) => {
      selected.current = created.id;
      setDetails({ review: created, findings: [] });
      setReviews((prior) => [created, ...prior.filter(({ id }) => id !== created.id)]);
      requestAnimationFrame(() => startButton.current?.focus());
    });
  }

  function select(id: string) {
    selected.current = id;
    setDetails((previous) => previous?.review.id === id ? previous : undefined);
    setError(undefined);
    void refresh();
  }

  const review = details?.review;
  const findings = details?.findings ?? [];
  const errorText = error ? codeReviewIssue(copy, error) : review?.issue ? codeReviewIssue(copy, review.issue) : undefined;
  const files = pathsFrom(paths);
  const selectedModel = models.find((item) => item.provider === model?.provider && item.id === model.modelId);
  const isCurrent = model && currentModel?.provider === model.provider && currentModel.modelId === model.modelId;
  const levels = [...new Set(["off", ...(isCurrent ? allowedThinkingLevels ?? [] : selectedModel?.reasoning ? ["minimal", "low", "medium", "high"] : []),
    ...(model ? [model.thinkingLevel] : [])])];

  return <section className="wb-code-review" aria-label={copy.title}>
    <header>
      <h2>{copy.title}</h2>
      <button type="button" className="wb-icon-btn wb-code-review-icon" title={copy.refresh} aria-label={copy.refresh}
        onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></button>
    </header>
    <form className="wb-code-review-capture" onSubmit={(event) => {
      event.preventDefault();
      void capture(mode, files);
    }}>
      <label>{copy.source}<PaneSelect label={copy.source} value={mode} onChange={(next) => setMode(next as CodeReviewMode)}>
        {MODES.map((option) => <option key={option} value={option}>{copy[option]}</option>)}
      </PaneSelect></label>
      <details className="wb-disclosure" open={paths ? true : undefined}>
        <summary>{copy.paths}</summary>
        <textarea aria-label={copy.pathHint} placeholder={copy.pathHint} rows={2} maxLength={12_000}
          value={paths} onChange={(event) => setPaths(event.currentTarget.value)} />
      </details>
      <button className="wb-btn wb-btn--primary" type="submit" disabled={busy.includes("capture")}><FileDiff size={15} />{copy.capture}</button>
    </form>
    {errorText ? <p className="wb-code-review-error" role="alert">{errorText}</p> : null}
    {reviews.length ? <label>{copy.history}
      <PaneSelect label={copy.history} value={selected.current} onChange={select}>
        {reviews.map((item) => <option key={item.id} value={item.id}>{[
          new Date(item.createdAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US"),
          copy[item.selection.mode ?? "all"], copy[item.state],
        ].join(" · ")}</option>)}
      </PaneSelect>
    </label> : loaded ? <p className="wb-code-review-meta">{copy.empty}</p> : !error ? <p role="status">{copy.load}</p> : null}
    {review ? <article className="wb-code-review-detail">
      <div className="wb-code-review-title-row">
        <span><GitBranch size={14} />{review.branch ?? copy.sourceBranch}</span>
        <span role="status" data-state={review.state}>{copy[review.state]}</span>
      </div>
      <code className="wb-code-review-fingerprint" title={review.fingerprint}>{review.fingerprint.slice(0, 7)}</code>
      <ReviewFiles review={review} copy={copy} open={onOpenSource ? (source) => void run("open", async () => onOpenSource(source)) : undefined} />
      {review.state === "draft" ? <form className="wb-code-review-start" onSubmit={(event) => {
        event.preventDefault();
        void run("start", () => api.start({ id: review.id, fingerprint: review.fingerprint, instruction: focus.trim(), ...(model ? { model } : {}) }));
      }}>
        <label>{copy.focus}<textarea value={focus} maxLength={8192} rows={3} placeholder={copy.focusHint}
          onChange={(event) => setFocus(event.currentTarget.value)} /></label>
        <div className="wb-code-review-models">
          <label>{copy.model}<PaneSelect label={copy.model} value={model ? modelKey({ provider: model.provider, id: model.modelId }) : ""}
            onChange={(next) => {
              const option = models.find((entry) => modelKey(entry) === next);
              setModel(option ? { provider: option.provider, modelId: option.id,
                thinkingLevel: currentModel?.provider === option.provider && currentModel.modelId === option.id ? currentModel.thinkingLevel : "off" } : undefined);
            }}>
            <option value="">{currentModel ? copy.useCurrent + " · " + currentModel.modelId : copy.useCurrent}</option>
            {model && !selectedModel ? <option value={modelKey({ provider: model.provider, id: model.modelId })}>{model.modelId}</option> : null}
            {models.map((entry) => <option key={modelKey(entry)} value={modelKey(entry)}>{entry.name} · {entry.provider}</option>)}
          </PaneSelect></label>
          {model && levels.length > 1 ? <label>{copy.thinking}<PaneSelect label={copy.thinking} value={model.thinkingLevel}
            onChange={(next) => setModel({ ...model, thinkingLevel: next })}>
            {levels.map((level) => <option key={level} value={level}>{level}</option>)}
          </PaneSelect></label> : null}
        </div>
        <button className="wb-btn wb-btn--primary wb-code-review-primary" type="submit" ref={startButton} disabled={busy.includes("start")}>{copy.start}</button>
      </form> : null}
      {review.state === "starting" || review.state === "active" ? <button className="wb-btn" type="button" disabled={busy.includes("cancel")}
        onClick={() => void run("cancel", () => api.cancel({ id: review.id }))}>{copy.stop}</button> : null}
      {review.state !== "draft" ? <section className="wb-code-review-findings" aria-label={copy.findings}>
        <h3>{copy.findings} <span>{findings.length}</span>{findings.length ? <small className="wb-code-review-severity-summary">
          {SEVERITIES.filter((level) => findings.some(({ severity }) => severity === level)).map((level) =>
            copy[level] + " " + findings.filter(({ severity }) => severity === level).length).join(" · ")}
        </small> : null}</h3>
        {findings.length ? <ul>{findings.map((finding) => {
          const { path, staged, revision, hunkId, side, line, quote } = finding;
          const location = path + ":" + line + " · " + copy[staged ? "staged" : "unstaged"];
          return <li key={finding.id}>
            <div className="wb-code-review-title-row">
              <strong>{finding.title}</strong><span data-severity={finding.severity}>{copy[finding.severity]}</span>
            </div>
            {onOpenSource ? <button type="button" className="wb-code-review-source" onClick={() => void run("open",
              async () => onOpenSource({ path, staged, revision, hunkId, side, line, quote }))}>{location}<ChevronRight size={14} /></button>
              : <code>{location}</code>}
            <code className="wb-code-review-quote">{quote}</code>
            <p>{finding.body}</p>
            {finding.commentId ? <small>{copy.attached}</small> : <button className="wb-btn" type="button" disabled={busy.includes(finding.id)}
              onClick={() => void run(finding.id, () => api.attachComment({ id: review.id, findingId: finding.id, fingerprint: finding.fingerprint }))}>
              <MessageSquarePlus size={14} />{copy.attach}
            </button>}
          </li>;
        })}</ul> : <p className="wb-code-review-meta">{copy.noneRecorded}</p>}
      </section> : null}
    </article> : null}
  </section>;
}

function ReviewFiles({ review, copy, open }: { review: CodeReview; copy: CodeReviewCopy; open?: (source: CodeReviewSource) => void }) {
  return <div className="wb-code-review-files">
    <details className="wb-disclosure" open><summary>{copy.changes} · {review.files.length}</summary>
      <ul>{review.files.map(({ id, path, previousPath, staged, revision, hunkCount }) => <li key={id} title={previousPath ? copy.renamedFrom + " " + previousPath : undefined}>
        {open ? <button className="wb-code-review-source" type="button" onClick={() => open({ path, staged, revision })}>{path}<ChevronRight size={14} /></button>
          : <code>{path}</code>}
        <small>{copy[staged ? "staged" : "unstaged"]} · {hunkCount === 1 ? copy.hunk : copy.hunks.replace("{n}", String(hunkCount))}</small>
      </li>)}</ul>
    </details>
    {review.skipped.length ? <details className="wb-disclosure"><summary>{copy.skipped} · {review.skipped.length}</summary>
      <ul>{review.skipped.map(({ path, staged, reason }, index) => <li key={index}><code>{path ?? copy.privatePath}</code>
        <small>{copy[staged ? "staged" : "unstaged"]} · {copy[reason]}</small>
      </li>)}</ul>
    </details> : null}
  </div>;
}
