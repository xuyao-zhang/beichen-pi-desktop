import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { Check, GitCommitHorizontal, GitPullRequest, RefreshCw, Upload } from "lucide-react";
import type {
  ChecksDraft, ChecksPreview, CiWorkflowDraft, CommitMessagePreview, CommitPreview, GitRemote, GitReviewerModel, PublicationHistory, PublicationRecord,
  PullRequestPreview, PushPreview,
} from "../electron/git-publish/contracts";
import type { Locale } from "./types";
import type { GitPublishPanelApi } from "./workbenchGitPublishTypes";
import { gitPublishCopy, publicationIssue, type GitPublishCopy } from "./workbenchGitPublishCopy";
import { WorkbenchCiRepair } from "./WorkbenchCiRepair";
import "./workbenchGitPublish.css";

export interface WorkbenchGitPublishPanelProps {
  scopeKey: string;
  locale: Locale;
  api: GitPublishPanelApi;
  currentModel?: GitReviewerModel;
  repairModels?: CiWorkflowDraft["models"];
  onOpenLink?(url: string): void | Promise<void>;
  onOpenWorkflow?(id: string): void | Promise<void>;
}

const VIEWS = ["commit", "push", "pull-request", "checks"] as const;
const ICONS = { commit: GitCommitHorizontal, push: Upload, "pull-request": GitPullRequest, checks: Check };
type View = typeof VIEWS[number];
const EMPTY_PR = { remote: "", head: "", base: "", title: "", body: "", draft: false };
const ref = (value: string) => value.trim() ? value.trim().startsWith("refs/heads/") ? value.trim() : "refs/heads/" + value.trim() : undefined;
const approve = ({ id, fingerprint }: PublicationRecord) => ({ id, fingerprint });

export function WorkbenchGitPublishPanel(props: WorkbenchGitPublishPanelProps) {
  return <ScopedPublication key={props.scopeKey} {...props} />;
}

function ScopedPublication({ locale, api, currentModel, repairModels, onOpenLink, onOpenWorkflow }: WorkbenchGitPublishPanelProps) {
  const copy = gitPublishCopy(locale);
  const [view, setView] = useState<View>("commit");
  const [history, setHistory] = useState<PublicationHistory[]>([]);
  const [remotes, setRemotes] = useState<GitRemote[]>([]);
  const [selected, setSelected] = useState("");
  const [stageText, setStageText] = useState("");
  const [message, setMessage] = useState<CommitMessagePreview>();
  const [commit, setCommit] = useState<CommitPreview>();
  const [push, setPush] = useState<PushPreview>();
  const [pushRemote, setPushRemote] = useState("");
  const [pushRef, setPushRef] = useState("");
  const [pull, setPull] = useState<PullRequestPreview>();
  const [pullInput, setPullInput] = useState(EMPTY_PR);
  const [checks, setChecks] = useState<ChecksPreview>();
  const [checksKind, setChecksKind] = useState<"remote" | "pull">("remote");
  const [checksRemote, setChecksRemote] = useState("");
  const [checksPull, setChecksPull] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<string[]>([]);
  const active = useRef(false);
  const catalogEpoch = useRef(0);
  const selectionEpoch = useRef(0);
  const locks = useRef(new Set<string>());
  const apiRef = useRef(api);
  apiRef.current = api;

  const refresh = useCallback(async () => {
    const ticket = ++catalogEpoch.current;
    const service = apiRef.current;
    try {
      const [saved, configured] = await Promise.all([service.history(), service.remotes()]);
      if (!active.current || ticket !== catalogEpoch.current) return;
      setHistory(saved);
      setRemotes(configured);
    } catch (failure) {
      if (active.current && ticket === catalogEpoch.current) setError(failure);
    }
  }, []);
  useEffect(() => {
    active.current = true;
    void refresh();
    const remove = api.onChange?.(refresh);
    return () => { active.current = false; catalogEpoch.current++; selectionEpoch.current++; remove?.(); };
  }, [api.onChange, refresh]);

  async function run<T>(key: string, action: () => Promise<T>, done?: (result: T) => void) {
    if (locks.current.has(key)) return;
    const currentSelection = selectionEpoch.current;
    locks.current.add(key);
    setBusy([...locks.current]);
    setError(undefined);
    try {
      const result = await action();
      if (active.current && currentSelection === selectionEpoch.current) done?.(result);
    } catch (failure) {
      if (active.current && currentSelection === selectionEpoch.current) setError(failure);
    } finally {
      locks.current.delete(key);
      if (active.current) {
        setBusy([...locks.current]);
        void refresh();
      }
    }
  }

  function recordAction<T extends PublicationRecord>(key: string, action: () => Promise<T>, setter: (item: NoInfer<T>) => void) {
    return run(key, action, (item) => { setter(item); setSelected(item.id); });
  }

  async function reopen(id: string) {
    const item = history.find((entry) => entry.id === id);
    const ticket = ++selectionEpoch.current;
    setSelected(id);
    setError(undefined);
    if (!item) return;
    setView(item.kind === "message" ? "commit" : item.kind);
    const binding = { id };
    const current = () => active.current && ticket === selectionEpoch.current;
    try {
      switch (item.kind) {
        case "message": {
          setMessage(undefined);
          const loaded = await api.message?.details(binding);
          if (loaded && current()) setMessage(loaded);
          break;
        }
        case "commit": {
          setCommit(undefined);
          const loaded = await api.commit.details(binding);
          if (current()) { setCommit(loaded); setStageText(loaded.message); }
          break;
        }
        case "push": {
          setPush(undefined);
          const loaded = await api.push.details(binding);
          if (current()) { setPush(loaded); setPushRemote(loaded.remote); setPushRef(loaded.destinationRef); }
          break;
        }
        case "pull-request": {
          setPull(undefined);
          const loaded = await api.pullRequest.details(binding);
          if (current()) {
            setPull(loaded);
            setPullInput({ remote: loaded.remote, head: loaded.headRef, base: loaded.baseRef, title: loaded.title, body: loaded.body, draft: loaded.draft });
          }
          break;
        }
        case "checks": {
          setChecks(undefined);
          const loaded = await api.checks.details(binding);
          if (current()) {
            setChecks(loaded);
            setChecksRemote(loaded.remote);
            setChecksKind(loaded.pullRequestId ? "pull" : "remote");
            setChecksPull(loaded.pullRequestId ?? "");
          }
        }
      }
    } catch (failure) {
      if (current()) setError(failure);
    }
  }

  const normalizedMessage = stageText.replaceAll("\r\n", "\n");
  const commitAligned = commit?.message === (normalizedMessage.endsWith("\n") ? normalizedMessage : normalizedMessage + "\n");
  const pushAligned = push && push.remote === pushRemote && push.destinationRef === (ref(pushRef) ?? push.sourceRef);
  const pullAligned = pull && pull.remote === pullInput.remote && pull.headRef === (ref(pullInput.head) ?? pull.sourceRef) &&
    pull.baseRef === ref(pullInput.base) && pull.title === pullInput.title && pull.body === pullInput.body && pull.draft === pullInput.draft;
  const checksAligned = checks && (checksKind === "pull" ? checks.pullRequestId === checksPull : !checks.pullRequestId && checks.remote === checksRemote);
  const appliedPulls = history.filter((entry) => entry.kind === "pull-request" && entry.status === "applied");
  const activeError = error ? publicationIssue(copy, error) : undefined;
  const showMessage = !commit || selected === message?.id || busy.includes("confirm-message");
  const displayTime = (time: number) => new Date(time).toLocaleString(locale === "zh" ? "zh-CN" : "en-US");
  const links = (name: string, url: string | undefined) => url ? onOpenLink ?
    <button className="wb-btn" type="button" onClick={() => void run("open-link", async () => onOpenLink(url))}>{name}</button>
    : <span className="wb-git-publish-link"><span>{name}</span><code>{url}</code></span> : null;

  return <section className="wb-git-publish" aria-label={copy.title}>
    <header><h2>{copy.title}</h2><button type="button" className="wb-icon-btn wb-git-publish-icon" aria-label={copy.refresh} title={copy.refresh}
      onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></button></header>
    <nav className="wb-segmented" aria-label={copy.title}>{VIEWS.map((item) => {
      const Icon = ICONS[item];
      return <button type="button" className="wb-segment" key={item} aria-pressed={view === item} onClick={() => { setView(item); setError(undefined); }}>
        <Icon size={14} />{copy.kinds[item]}
      </button>;
    })}</nav>
    {history.length ? <label>{copy.history}<PaneSelect label={copy.history} value={selected} onChange={(next) => void reopen(next)}>
      <option value="">{copy.chooseHistory}</option>
      {history.filter((item) => item.kind !== "message" || api.message).map((item) => <option key={item.id} value={item.id}>
        {[copy.kinds[item.kind], item.subject ?? item.ref, copy.states[item.status], displayTime(item.createdAt)].filter(Boolean).join(" · ")}
      </option>)}
    </PaneSelect></label> : null}
    {activeError ? <p className="wb-git-publish-error" role="alert">{activeError}</p> : null}

    {view === "commit" ? <>
      <form className="wb-git-publish-commit" onSubmit={(event) => {
        event.preventDefault();
        void recordAction("preview-commit", () => api.commit.preview({ message: stageText }), setCommit);
      }}>
        <label>{copy.message}<textarea rows={4} placeholder={copy.messageHint} maxLength={16384} value={stageText}
          onChange={(event) => setStageText(event.currentTarget.value)} /></label>
        <div className="wb-git-publish-actions">
          {api.message && currentModel ? <button className="wb-btn" type="button" disabled={busy.includes("preview-message")}
            onClick={() => void recordAction("preview-message", () => api.message!.preview({ selection: currentModel }), setMessage)}>
            {copy.previewMessage}
          </button> : null}
          <button className="wb-btn wb-btn--primary" type="submit" disabled={!stageText.trim() || busy.includes("preview-commit")}>{copy.previewCommit}</button>
        </div>
      </form>
      {message && api.message && showMessage ? <PublicationCard copy={copy} item={message} label={copy.kinds.message}>
        <code>{message.selection.provider} / {message.selection.modelId} · {message.selection.thinkingLevel}</code>
        <Facts entries={[[copy.tree, message.tree], [copy.evidenceBytes, String(message.evidenceBytes)]]} />
        {message.truncated ? <p>{copy.bounded}</p> : null}
        <Files copy={copy} changes={message.changes} />
        {message.status === "preview" ? <Confirm copy={copy} label={copy.generateMessage} aligned busy={busy.includes("confirm-message")}
          onConfirm={() => void recordAction("confirm-message", () => api.message!.confirm(approve(message)), setMessage)} /> : null}
        {message.status === "applying" || busy.includes("confirm-message") ?
          <button className="wb-btn" type="button" disabled={busy.includes("cancel-message")}
            onClick={() => void recordAction("cancel-message", () => api.message!.cancel({ id: message.id }), setMessage)}>{copy.cancelMessage}</button> : null}
        {message.receipt ? <>
          <pre>{message.receipt.message}</pre>
          <button className="wb-btn" type="button" onClick={() => setStageText(message.receipt!.message)}>{copy.useMessage}</button>
        </> : null}
      </PublicationCard> : null}
      {commit && (!message || !showMessage) ? <PublicationCard copy={copy} item={commit} label={copy.kinds.commit}>
        <Facts entries={[[copy.commitRef, commit.ref], [copy.parent, commit.head ?? copy.firstCommit], [copy.tree, commit.tree], [copy.author, commit.author]]} />
        <Files copy={copy} changes={commit.changes} />
        <pre>{commit.message}</pre>
        {commit.receipt ? <Facts entries={[[copy.expectedSha, commit.receipt.oid]]} /> : null}
        {commit.status === "preview" ? <Confirm copy={copy} label={copy.confirmCommit} aligned={commitAligned} busy={busy.includes("confirm-commit")}
          onConfirm={() => void recordAction("confirm-commit", () => api.commit.confirm(approve(commit)), setCommit)} /> : null}
      </PublicationCard> : null}
    </> : null}
    {view === "push" ? <>
      <form onSubmit={(event) => {
        event.preventDefault();
        void recordAction("preview-push", () => api.push.preview({ remote: pushRemote, targetRef: ref(pushRef) }), setPush);
      }}>
        <RemoteSelect copy={copy} remotes={remotes} chosen={pushRemote} choose={setPushRemote} />
        <label>{copy.refTarget}<input value={pushRef} placeholder={copy.currentBranch} maxLength={1024} onChange={(event) => setPushRef(event.currentTarget.value)} /></label>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={!pushRemote || busy.includes("preview-push")}>{copy.previewPush}</button>
      </form>
      {push ? <PublicationCard copy={copy} item={push} label={copy.kinds.push}>
        <Facts entries={[[copy.dest, push.destination], [copy.refTarget, push.destinationRef], [copy.expectedSha, push.commit]]} />
        {push.receipt ? <p>{copy.pushOutcomes[push.receipt.result]}</p> : null}
        {push.status === "preview" ? <Confirm copy={copy} label={copy.confirmPush} aligned={pushAligned === true} busy={busy.includes("confirm-push")}
          onConfirm={() => void recordAction("confirm-push", () => api.push.confirm(approve(push)), setPush)} /> : null}
      </PublicationCard> : null}
    </> : null}
    {view === "pull-request" ? <>
      <form onSubmit={(event) => {
        event.preventDefault();
        const baseRef = ref(pullInput.base);
        if (!baseRef) return;
        const { remote, head, title, body, draft } = pullInput;
        void recordAction("preview-pr", () => api.pullRequest.preview({ remote, headRef: ref(head), baseRef, title, body, draft }), setPull);
      }}>
        <RemoteSelect copy={copy} remotes={remotes.filter(({ protocol }) => protocol === "https")} chosen={pullInput.remote}
          choose={(remote) => setPullInput((prior) => ({ ...prior, remote }))} />
        <label>{copy.head}<input value={pullInput.head} placeholder={copy.currentBranch} maxLength={1024}
          onChange={(event) => setPullInput({ ...pullInput, head: event.currentTarget.value })} /></label>
        <label>{copy.base}<input value={pullInput.base} placeholder={copy.branchHint} maxLength={1024}
          onChange={(event) => setPullInput({ ...pullInput, base: event.currentTarget.value })} /></label>
        <label>{copy.prTitle}<input value={pullInput.title} maxLength={240}
          onChange={(event) => setPullInput({ ...pullInput, title: event.currentTarget.value })} /></label>
        <label>{copy.prBody}<textarea value={pullInput.body} maxLength={24576} rows={3}
          onChange={(event) => setPullInput({ ...pullInput, body: event.currentTarget.value })} /></label>
        <label className="wb-git-publish-checkbox"><input type="checkbox" checked={pullInput.draft}
          onChange={(event) => setPullInput({ ...pullInput, draft: event.currentTarget.checked })} />{copy.draftPr}</label>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={!pullInput.remote || !pullInput.base.trim() || !pullInput.title.trim() || busy.includes("preview-pr")}>{copy.previewPr}</button>
      </form>
      {pull ? <PublicationCard copy={copy} item={pull} label={pull.title}>
        <Facts entries={[[copy.dest, pull.target.owner + "/" + pull.target.repo], [copy.head, pull.headRef], [copy.base, pull.baseRef], [copy.expectedSha, pull.commit]]} />
        {pull.draft ? <p>{copy.draftPr}</p> : null}
        {pull.body ? <pre>{pull.body}</pre> : null}
        {pull.status === "preview" ? <Confirm copy={copy} label={copy.confirmPr} aligned={pullAligned === true} busy={busy.includes("confirm-pr")}
          onConfirm={() => void recordAction("confirm-pr", () => api.pullRequest.confirm(approve(pull)), setPull)} /> : null}
        {pull.receipt ? <>
          <div className="wb-git-publish-actions">{links(copy.kinds["pull-request"] + " #" + pull.receipt.number, pull.receipt.url)}
            {links(copy.discussion, pull.receipt.commentsUrl)}{links(copy.statusLink, pull.receipt.statusesUrl)}</div>
          {!pull.receipt.matchedHead ? <p role="alert">{copy.prHeadWarning} <code>{pull.receipt.head}</code></p> : null}
          {!pull.receipt.matchedBase ? <p>{copy.prBaseWarning} <code>{pull.receipt.base}</code></p> : null}
        </> : null}
      </PublicationCard> : null}
    </> : null}
    {view === "checks" ? <>
      <form onSubmit={(event) => {
        event.preventDefault();
        const request: ChecksDraft = checksKind === "remote" ? { remote: checksRemote } : { pullRequestId: checksPull };
        void recordAction("preview-checks", () => api.checks.preview(request), setChecks);
      }}>
        <label>{copy.chooseChecks}<PaneSelect label={copy.chooseChecks} value={checksKind} onChange={(next) => setChecksKind(next === "pull" ? "pull" : "remote")}>
          <option value="remote">{copy.fromRemote}</option><option value="pull">{copy.fromPr}</option>
        </PaneSelect></label>
        {checksKind === "remote" ?
          <RemoteSelect copy={copy} remotes={remotes.filter(({ protocol }) => protocol === "https")} chosen={checksRemote} choose={setChecksRemote} />
          : <label>{copy.pickPr}<PaneSelect label={copy.pickPr} value={checksPull} onChange={setChecksPull}>
            <option value="">{copy.pickPr}</option>
            {appliedPulls.map((entry) => <option key={entry.id} value={entry.id}>{entry.subject ?? entry.ref} · {displayTime(entry.createdAt)}</option>)}
          </PaneSelect></label>}
        <button className="wb-btn wb-btn--primary" type="submit" disabled={!(checksKind === "remote" ? checksRemote : checksPull) || busy.includes("preview-checks")}>{copy.previewChecks}</button>
      </form>
      {checks ? <PublicationCard copy={copy} item={checks} label={copy.kinds.checks}>
        <Facts entries={[[copy.dest, checks.target.owner + "/" + checks.target.repo], [copy.head, checks.headRef], [copy.expectedSha, checks.commit]]} />
        {checks.status === "preview" ? <Confirm copy={copy} label={copy.confirmChecks} aligned={checksAligned === true} busy={busy.includes("confirm-checks")}
          onConfirm={() => void recordAction("confirm-checks", () => api.checks.confirm(approve(checks)), setChecks)} /> : null}
        {checks.receipt ? <ChecksReceipt copy={copy} receipt={checks.receipt} displayTime={displayTime} link={links} /> : null}
      </PublicationCard> : null}
      {checks?.receipt && api.ci ? <WorkbenchCiRepair checks={checks} api={api.ci} locale={locale}
        models={repairModels ?? (currentModel ? { executor: currentModel, reviewer: currentModel } : undefined)}
        openWorkflow={onOpenWorkflow} /> : null}
    </> : null}
  </section>;
}

function Facts({ entries }: { entries: [string, string][] }) {
  return <dl>{entries.map(([name, value]) => <div key={name}><dt>{name}</dt><dd><code>{value}</code></dd></div>)}</dl>;
}

function RemoteSelect({ copy, remotes, chosen, choose }: { copy: GitPublishCopy; remotes: GitRemote[]; chosen: string; choose: (name: string) => void }) {
  return <label>{copy.remote}<PaneSelect label={copy.remote} value={chosen} onChange={choose}>
    <option value="">{copy.pickRemote}</option>
    {remotes.map(({ name, issue: problem, destination }) => <option key={name} value={name} disabled={Boolean(problem)}>
      {name} · {destination ?? copy.unavailable}
    </option>)}
  </PaneSelect></label>;
}

function Files({ copy, changes }: { copy: GitPublishCopy; changes: CommitPreview["changes"] }) {
  return <details className="wb-disclosure" open><summary>{copy.stagedFiles} · {changes.length}</summary><ul className="wb-git-publish-file-list">
    {changes.map(({ status, path, from }) => <li key={path}><code>{status} {from ? from + " → " : ""}{path}</code></li>)}
  </ul></details>;
}

function PublicationCard({ item, label, copy, children }: { item: PublicationRecord; label: string; copy: GitPublishCopy; children: ReactNode }) {
  return <article className="wb-git-publish-record">
    <header><h3>{label}</h3><span role="status" data-state={item.status}>{copy.states[item.status]}</span></header>
    {item.issue ? <p role="alert" className="wb-git-publish-error">{publicationIssue(copy, item.issue)}</p>
      : item.status === "uncertain" ? <p role="alert">{copy.unknown}</p> : null}
    {children}
  </article>;
}

function Confirm({ copy, label, aligned, busy, onConfirm }: { copy: GitPublishCopy; label: string; aligned: boolean; busy: boolean; onConfirm: () => void }) {
  return <div className="wb-git-publish-actions">
    <button type="button" className="wb-btn wb-btn--primary wb-git-publish-primary" disabled={!aligned || busy} aria-busy={busy} onClick={onConfirm}>{label}</button>
    {!aligned ? <small role="status">{copy.refreshNeeded}</small> : null}
  </div>;
}

function ChecksReceipt({ copy, receipt, displayTime, link }: {
  copy: GitPublishCopy; receipt: NonNullable<ChecksPreview["receipt"]>; displayTime: (time: number) => string;
  link: (name: string, url: string | undefined) => ReactNode;
}) {
  return <div className="wb-git-publish-checks">
    <small>{copy.observed} · {displayTime(receipt.observedAt)}</small>
    {receipt.checkCount ? <section>
      <h4>{copy.checkRun} · {receipt.checkCount}</h4>
      {receipt.checkCount > receipt.checks.length ? <small>{copy.countShown(receipt.checks.length, receipt.checkCount)}</small> : null}
      <ul>{receipt.checks.map((entry) => <li key={entry.id}>
        {entry.url ? link(entry.name, entry.url) : <span>{entry.name}</span>}
        <code data-check-state={entry.conclusion ?? entry.status}>{entry.conclusion ?? entry.status}</code>
      </li>)}</ul>
    </section> : null}
    {receipt.legacy.total ? <section>
      <h4>{copy.legacy} · <code data-check-state={receipt.legacy.state}>{receipt.legacy.state}</code></h4>
      {receipt.legacy.total > receipt.legacy.statuses.length ? <small>{copy.countShown(receipt.legacy.statuses.length, receipt.legacy.total)}</small> : null}
      <ul>{receipt.legacy.statuses.map((entry, index) => <li key={entry.context + index}>
        {entry.url ? link(entry.context, entry.url) : <span>{entry.context}</span>}<code data-check-state={entry.state}>{entry.state}</code>
      </li>)}</ul>
    </section> : null}
    {!receipt.checkCount && !receipt.legacy.total ? <p>{copy.noChecks}</p> : null}
  </div>;
}
