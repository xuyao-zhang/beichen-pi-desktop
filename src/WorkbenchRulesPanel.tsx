import { useEffect, useRef, useState, type FormEvent } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { FileText, RefreshCw, Workflow } from "lucide-react";
import type { Locale } from "./types";
import { hookEvents, ruleStandards, type GlobalRuleDraft, type HookDefinition, type HookDraft, type HookView,
  type RuleSnapshot, type RuleSource, type WorkbenchRulesApi } from "./workbenchRulesTypes";
import "./workbenchRules.css";

const copy = {
  zh: {
    instructions: "规则", hooks: "钩子", refresh: "刷新", loading: "正在读取作用域…", global: "全局", selected: "当前目录", ready: "隔离可用",
    targets: "限定规则的路径", pathPlaceholder: "每行一个路径", pathHelp: "相对仓库根目录。路径规则会针对这些文件加载。", saveTargets: "更新范围",
    higher: "后列规则在重叠范围内优先。", none: "这个目录暂无规则。", noHooks: "这个项目暂无钩子。", file: "名称", applies: "适用目标",
    active: "已纳入", empty: "空文件", disabled: "已停用", omitted: "超出预算", refused: "无法读取", "out-of-scope": "目标未匹配", shadowed: "已被覆盖",
    issue: "读取问题", override: "覆盖同目录中的 AGENTS.md", overlap: "同名章节内容不同", priority: "优先规则", exact: "查看本次预览",
    current: "与上次准备的请求一致", drift: "与上次准备的请求不同", noReceipt: "等待首次请求", preserved: "保留的 Pi 上层规则",
    importGlobal: "导入全局规则", selectStandard: "规则标准", body: "规则文本", previewImport: "预览导入", confirmImport: "确认导入",
    replace: "此操作将替换同名规则。", enable: "启用", disable: "停用", cancel: "取消", included: "已展开", edit: "编辑",
    newHook: "新建钩子", manage: "钩子草稿", event: "生命周期事件", matchTool: "工具名（可选）", script: "PowerShell 脚本",
    includeText: "允许钩子读取本次文本", writes: "确认此脚本及版本。脚本可以写入当前工作树。",
    textConsent: "此钩子会接收本次提示词或工具结果的文本。", saveHook: "保存草稿", approve: "批准此版本并启用",
    worktreeRequired: "绑定工作树 后可启用钩子。", unavailable: "Windows 原生隔离不可用。", enabled: "已批准", draft: "待批准", audit: "执行记录",
    statuses: { allowed: "已通过", blocked: "已拦截", transformed: "已格式化", failed: "失败", skipped: "已跳过", unavailable: "隔离不可用", interrupted: "已中断", started: "运行中" },
  },
  en: {
    instructions: "Rules", hooks: "Hooks", refresh: "Refresh", loading: "Reading scope…", global: "Global", selected: "Current folder", ready: "Isolation available",
    targets: "Limit rules to paths", pathPlaceholder: "One path per line", pathHelp: "Paths are relative to the repository root and select matching path rules.", saveTargets: "Update scope",
    higher: "Later rules take precedence where scopes overlap.", none: "This directory has no rules.", noHooks: "This project has no hooks.", file: "Name", applies: "Matching paths",
    active: "Included", empty: "Empty", disabled: "Disabled", omitted: "Over budget", refused: "Unavailable", "out-of-scope": "Unmatched", shadowed: "Overridden",
    issue: "Read issues", override: "Overrides AGENTS.md in the same directory", overlap: "Different text in a matching section", priority: "Higher priority", exact: "View this preview",
    current: "Matches the last prepared request", drift: "Differs from the last prepared request", noReceipt: "Waiting for the first request", preserved: "Inherited Pi rules retained",
    importGlobal: "Import global rule", selectStandard: "Rule standard", body: "Rule text", previewImport: "Preview import", confirmImport: "Confirm import",
    replace: "This replaces the existing rule with the same name.", enable: "Enable", disable: "Disable", cancel: "Cancel", included: "Expanded", edit: "Edit",
    newHook: "New hook", manage: "Hook draft", event: "Lifecycle event", matchTool: "Tool name (optional)", script: "PowerShell script",
    includeText: "Allow access to the current event text", writes: "Review this script and revision. The script can write inside the managed Worktree.",
    textConsent: "This hook receives text from the current prompt or tool result.", saveHook: "Save draft", approve: "Approve and enable this revision",
    worktreeRequired: "A managed Worktree is required to enable hooks.", unavailable: "Windows native isolation is unavailable.", enabled: "Approved", draft: "Awaiting approval", audit: "Execution log",
    statuses: { allowed: "Allowed", blocked: "Blocked", transformed: "Formatted", failed: "Failed", skipped: "Skipped", unavailable: "Isolation unavailable", interrupted: "Interrupted", started: "Running" },
  },
};

const standards = { gemini: "GEMINI", claude: "CLAUDE", agents: "AGENTS", guardrails: "GUARDRAILS" };
const blankGlobal = (): GlobalRuleDraft => ({ standard: "agents", label: "", content: "" });
const blankHook = (): HookDraft => ({ label: "", event: "PreToolUse", script: "", tool: null, position: 100 });
type Labels = typeof copy.en;

function ruleName(source?: RuleSource) {
  return source?.file ?? source?.label ?? "";
}

function SourceRow({ source, text, busy, toggle }: { source: RuleSource; text: Labels; busy: boolean; toggle: () => void }) {
  const name = ruleName(source);
  const scope = source.origin === "global" ? text.global : source.scope.directory || ".";
  return (
    <details className="wb-rule-entry">
      <summary>
        <code title={name}>{name}</code>
        <span>{standards[source.standard]}</span>
        <span className={source.state === "active" ? "wb-rule-good" : ""}>{text[source.state]}</span>
      </summary>
      <div className="wb-rule-detail">
        <div className="wb-rule-chips"><code>{scope}</code>
          {source.scope.selected && source.origin === "project" ? <span>{text.selected}</span> : null}
          {source.sha256 ? <code title={source.sha256}>{source.sha256.slice(0, 12)}</code> : null}
        </div>
        {source.scope.rulePaths?.length ? <div className="wb-rule-chips">{source.scope.rulePaths.map((value) => <code key={value}>{value}</code>)}</div> : null}
        {source.scope.targets.length ? <div className="wb-rule-chips"><span>{text.applies}</span>{source.scope.targets.map((file) => <code key={file}>{file}</code>)}</div> : null}
        {source.includes?.length ? <ul className="wb-rule-list">{source.includes.map((item, index) =>
          <li key={`${item.file}-${index}`}><code>{item.file}</code><span>{item.state === "included" ? text.included : item.state}</span></li>)}</ul> : null}
        {source.body ? <pre>{source.body}</pre> : null}
        {source.storageId ? <button className="wb-btn" type="button" disabled={busy} onClick={toggle}>{source.state === "disabled" ? text.enable : text.disable}</button> : null}
      </div>
    </details>
  );
}

type View = { scope: string; data: RuleSnapshot } | undefined;
type LoadedHooks = { scope: string; data: HookView } | undefined;

export function WorkbenchRulesPanel({ api, locale, scopeKey }: { api: WorkbenchRulesApi; locale: Locale; scopeKey: string }) {
  const text = copy[locale];
  const [tab, setTab] = useState<"rules" | "hooks">("rules");
  const [view, setView] = useState<View>();
  const [loadedHooks, setLoadedHooks] = useState<LoadedHooks>();
  const [revision, setRevision] = useState(0);
  const [scopeDraft, setScopeDraft] = useState("");
  const [globalDraft, setGlobalDraft] = useState(blankGlobal);
  const [globalConfirmation, setGlobalConfirmation] = useState<{ scope: string; value: GlobalRuleDraft }>();
  const [hookDraft, setHookDraft] = useState<HookDraft>();
  const [approval, setApproval] = useState<{ scope: string; hook: HookDefinition }>();
  const [pending, setPending] = useState<string>();
  const [problem, setProblem] = useState<{ scope: string; message: string }>();
  const active = useRef(scopeKey);
  const busy = pending === scopeKey;
  const rules = view?.scope === scopeKey ? view.data : undefined;
  const hooks = loadedHooks?.scope === scopeKey ? loadedHooks.data : undefined;

  useEffect(() => {
    active.current = scopeKey;
    setHookDraft(undefined);
    setGlobalConfirmation(undefined);
    setApproval(undefined);
    setGlobalDraft(blankGlobal());
  }, [scopeKey]);

  useEffect(() => {
    let current = true;
    async function read() {
      try {
        if (tab === "rules") {
          const data = await api.inspect();
          if (current) { setView({ scope: scopeKey, data }); setScopeDraft((data.savedTargets ?? data.targets).join("\n")); }
        } else {
          const data = await api.hooks();
          if (current) setLoadedHooks({ scope: scopeKey, data });
        }
      } catch (error) {
        if (current) setProblem({ scope: scopeKey, message: error instanceof Error ? error.message : String(error) });
      }
    }
    void read();
    return () => { current = false; };
  }, [api, tab, scopeKey, revision]);

  const refresh = () => setRevision((value) => value + 1);
  async function mutate(operation: () => Promise<unknown>, complete?: () => void) {
    setProblem(undefined);
    setPending(scopeKey);
    try {
      await operation();
      if (active.current === scopeKey) { complete?.(); refresh(); }
    } catch (error) {
      if (active.current === scopeKey) setProblem({ scope: scopeKey, message: error instanceof Error ? error.message : String(error) });
    } finally { setPending((value) => value === scopeKey ? undefined : value); }
  }

  function previewGlobal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = globalDraft.label.trim();
    if (!label || !globalDraft.content.trim()) return;
    const previous = rules?.sources.find((source) => source.origin === "global" && source.standard === globalDraft.standard && source.label === label);
    setGlobalConfirmation({ scope: scopeKey, value: { ...globalDraft, label, ...(previous?.sha256 ? { expectedSha: previous.sha256 } : {}) } });
  }

  const sourceForId = (id: string) => rules?.sources.find((source) => source.id === id);
  const showProblem = problem?.scope === scopeKey;
  const globalConfirm = globalConfirmation?.scope === scopeKey ? globalConfirmation.value : undefined;
  const confirmedHook = approval?.scope === scopeKey ? approval.hook : undefined;

  return (
    <section className="wb-rules-panel" aria-label={`${text.instructions} / ${text.hooks}`}>
      <header className="wb-rule-header">
        <div className="wb-segmented wb-rule-tabs" role="group" aria-label={`${text.instructions} / ${text.hooks}`}>
          <button type="button" className="wb-segment" aria-pressed={tab === "rules"} onClick={() => { setProblem(undefined); setTab("rules"); }}><FileText size={14} />{text.instructions}</button>
          <button type="button" className="wb-segment" aria-pressed={tab === "hooks"} onClick={() => { setProblem(undefined); setTab("hooks"); }}><Workflow size={14} />{text.hooks}</button>
        </div>
        <button className="wb-icon-btn" type="button" title={text.refresh} aria-label={text.refresh} disabled={busy} onClick={() => { setProblem(undefined); refresh(); }}><RefreshCw size={14} /></button>
      </header>
      {showProblem ? <p className="wb-rule-error" role="alert">{problem.message}</p> : null}
      {tab === "rules" ? rules ? <div className="wb-rule-content">
        <div className="wb-rule-overview">
          <code title={rules.root}>{rules.root}</code>
          <span title={rules.digest}>{rules.lastRun ? rules.matchesLastRun ? text.current : text.drift : text.noReceipt}</span>
          <span className="wb-rule-metrics">{(rules.bytes / 1024).toFixed(1)} / {(rules.maxContextBytes / 1024).toFixed(1)} KiB</span>
          {rules.lastRun?.nativePreservedCount ? <span>{text.preserved} {rules.lastRun.nativePreservedCount}</span> : null}
        </div>
        <details className="wb-disclosure wb-rule-section">
          <summary>{text.targets}{rules.targets.length ? ` · ${rules.targets.length}` : ""}</summary>
          <form onSubmit={(event) => {
            event.preventDefault();
            void mutate(() => api.targets({ targetPaths: scopeDraft.split(/\r?\n/).map((value) => value.trim()).filter(Boolean) }));
          }}>
            <label>{text.targets}<textarea rows={3} placeholder={text.pathPlaceholder} value={scopeDraft} onChange={(event) => setScopeDraft(event.currentTarget.value)} /></label>
            <small>{text.pathHelp}</small>
            <button className="wb-btn wb-btn--primary" type="submit" disabled={busy}>{text.saveTargets}</button>
          </form>
        </details>
        {rules.sources.length ? <div className="wb-rule-sources">
          <p>{text.higher}</p>
          {rules.sources.map((source) => <SourceRow key={source.id} source={source} text={text} busy={busy}
            toggle={() => { if (source.storageId) void mutate(() => api.setGlobalEnabled({ id: source.storageId!, enabled: source.state === "disabled" })); }} />)}
        </div> : <p>{text.none}</p>}
        {rules.conflicts.map((item, index) => <div className="wb-rule-conflict" key={`${item.higherPriority}-${index}`}>
          <span>{item.kind === "override" ? text.override : `${text.overlap} “${item.heading}”`}</span>
          <code>{text.priority} · {ruleName(sourceForId(item.higherPriority))}</code>
          {item.kind === "different-section" ? <small>{item.sourceIds.map((id) => ruleName(sourceForId(id))).join(" · ")}</small> : null}
        </div>)}
        {rules.issues.length ? <details className="wb-disclosure wb-rule-section">
          <summary>{text.issue} · {rules.issues.length}</summary>
          <ul className="wb-rule-list">{rules.issues.map((item, index) => <li key={`${item.file}-${index}`}><code>{item.file || ruleName(sourceForId(item.sourceId ?? ""))}</code><span>{item.reason}</span></li>)}</ul>
        </details> : null}
        {rules.context ? <details className="wb-disclosure wb-rule-section"><summary>{text.exact}</summary><pre>{rules.context}</pre></details> : null}
        <details className="wb-disclosure wb-rule-section">
          <summary>{text.importGlobal}</summary>
          {globalConfirm ? <div className="wb-rule-detail">
            <span>{standards[globalConfirm.standard]} · {globalConfirm.label}</span>
            {globalConfirm.expectedSha ? <small>{text.replace}</small> : null}
            <pre>{globalConfirm.content}</pre>
            <div className="wb-rule-actions"><button className="wb-btn" type="button" disabled={busy}
              onClick={() => void mutate(() => api.importGlobal(globalConfirm), () => { setGlobalConfirmation(undefined); setGlobalDraft(blankGlobal()); })}>{text.confirmImport}</button>
            <button className="wb-btn" type="button" onClick={() => setGlobalConfirmation(undefined)}>{text.cancel}</button></div>
          </div> : <form onSubmit={previewGlobal}>
            <label>{text.selectStandard}<PaneSelect label={text.selectStandard} value={globalDraft.standard} onChange={(next) => setGlobalDraft({ ...globalDraft, standard: next as GlobalRuleDraft["standard"] })}>
              {ruleStandards.map((kind) => <option key={kind} value={kind}>{standards[kind]}</option>)}
            </PaneSelect></label>
            <label>{text.file}<input maxLength={120} required value={globalDraft.label} onChange={(event) => setGlobalDraft({ ...globalDraft, label: event.currentTarget.value })} /></label>
            <label>{text.body}<textarea rows={4} maxLength={24 * 1024} required value={globalDraft.content} onChange={(event) => setGlobalDraft({ ...globalDraft, content: event.currentTarget.value })} /></label>
            <button className="wb-btn wb-btn--primary" type="submit" disabled={busy}>{text.previewImport}</button>
          </form>}
        </details>
      </div> : !showProblem ? <p role="status">{text.loading}</p> : null : hooks ? <div className="wb-rule-content">
        <div className="wb-rule-overview">
          <code title={hooks.projectRoot}>{hooks.projectRoot}</code>
          <span className={hooks.available ? "wb-rule-good" : ""} title={hooks.reason}>{hooks.available ? text.ready : hooks.workspaceId ? text.unavailable : text.worktreeRequired}</span>
        </div>
        {hooks.hooks.length ? hooks.hooks.map((hook) => <details key={hook.id} className="wb-rule-entry">
          <summary><code title={hook.label}>{hook.label}</code><span>{hook.event}</span><span className={hook.enabled ? "wb-rule-good" : ""}>{hook.enabled ? text.enabled : text.draft}</span></summary>
          <div className="wb-rule-detail">
            <div className="wb-rule-chips"><code title={hook.revision}>{hook.revision.slice(0, 12)}</code>{hook.tool ? <code>{hook.tool}</code> : null}</div>
            <pre>{hook.script}</pre>
            <div className="wb-rule-actions">
              <button className="wb-btn" type="button" disabled={busy} onClick={() => setHookDraft({ id: hook.id, expectedRevision: hook.revision,
                label: hook.label, event: hook.event, tool: hook.tool, script: hook.script, content: hook.content, position: hook.position })}>{text.edit}</button>
              <button className="wb-btn" type="button" disabled={busy || (!hook.enabled && !hooks.available)} onClick={() => {
                if (!hook.enabled) setApproval({ scope: scopeKey, hook });
                else void mutate(() => api.setHookEnabled({ id: hook.id, expectedRevision: hook.revision, enabled: false }));
              }}>{hook.enabled ? text.disable : text.enable}</button>
            </div>
          </div>
        </details>) : <p>{text.noHooks}</p>}
        {confirmedHook ? <div className="wb-rule-confirm">
          <p>{text.writes}</p>
          {confirmedHook.content ? <p>{text.textConsent}</p> : null}
          <pre>{confirmedHook.script}</pre>
          <div className="wb-rule-actions"><button className="wb-btn" type="button" disabled={busy} onClick={() => void mutate(() => api.setHookEnabled({ id: confirmedHook.id,
            expectedRevision: confirmedHook.revision, enabled: true }), () => setApproval(undefined))}>{text.approve}</button>
          <button className="wb-btn" type="button" onClick={() => setApproval(undefined)}>{text.cancel}</button></div>
        </div> : null}
        {hookDraft ? <form className="wb-rule-confirm" onSubmit={(event) => {
          event.preventDefault(); void mutate(() => api.saveHook(hookDraft), () => setHookDraft(undefined));
        }}>
          <label>{text.file}<input required maxLength={80} value={hookDraft.label} onChange={(event) => setHookDraft({ ...hookDraft, label: event.currentTarget.value })} /></label>
          <label>{text.event}<PaneSelect label={text.event} value={hookDraft.event} onChange={(next) => setHookDraft({ ...hookDraft,
            event: next as HookDraft["event"], content: false, tool: null })}>
            {hookEvents.map((kind) => <option key={kind}>{kind}</option>)}
          </PaneSelect></label>
          {hookDraft.event === "PreToolUse" || hookDraft.event === "PostToolUse" ? <label>{text.matchTool}<input maxLength={64} value={hookDraft.tool ?? ""}
            onChange={(event) => setHookDraft({ ...hookDraft, tool: event.currentTarget.value || null })} /></label> : null}
          {hookDraft.event === "UserPromptSubmit" || hookDraft.event === "PostToolUse" ? <label className="wb-rule-checkbox">
            <input type="checkbox" checked={hookDraft.content ?? false} onChange={(event) => setHookDraft({ ...hookDraft, content: event.currentTarget.checked })} />{text.includeText}
          </label> : null}
          <label>{text.script}<textarea required rows={6} maxLength={2500} value={hookDraft.script} onChange={(event) => setHookDraft({ ...hookDraft, script: event.currentTarget.value })} /></label>
          <div className="wb-rule-actions"><button className="wb-btn wb-btn--primary" type="submit" disabled={busy}>{text.saveHook}</button><button className="wb-btn" type="button" onClick={() => setHookDraft(undefined)}>{text.cancel}</button></div>
        </form> : <button className="wb-rule-new-hook" type="button" disabled={busy} onClick={() => setHookDraft(blankHook())}>{text.newHook}</button>}
        {hooks.audit.length ? <details className="wb-disclosure wb-rule-section">
          <summary>{text.audit} · {hooks.audit.length}</summary>
          <ul className="wb-rule-list">{hooks.audit.map((entry) => <li key={entry.id}>
            <span>{hooks.hooks.find((hook) => hook.id === entry.hookId)?.label ?? entry.event}</span>
            <span title={entry.code ?? undefined}>{text.statuses[entry.state as keyof Labels["statuses"]] ?? entry.state}</span>
            <time dateTime={new Date(entry.started).toISOString()}>{new Date(entry.started).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US")}</time>
          </li>)}</ul>
        </details> : null}
      </div> : !showProblem ? <p role="status">{text.loading}</p> : null}
    </section>
  );
}
