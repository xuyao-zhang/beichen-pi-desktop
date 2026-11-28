import { useEffect, useId, useState } from "react";
import { FileWarning, ShieldAlert, ShieldCheck } from "lucide-react";
import type { Locale } from "./types";
import { BYPASS_CONSENT, type SafetyApi, type SafetyStatus } from "./safetyTypes";
import { WorkbenchSandboxTools } from "./WorkbenchSandboxTools";
import { WorkbenchPermissionRules } from "./WorkbenchPermissionRules";
import "./workbenchSafetySettings.css";

const copy = {
  zh: {
    kicker: "SAFETY", title: "安全", intro: "这些开关只影响本机北辰。所有规则都由主进程执行，界面只负责显示和询问。",
    bypassTitle: "跳过逐项审批（Bypass）",
    bypassBody: "解锁后，权限菜单才会出现“跳过逐项审批”。开启后工作树内的编辑和命令不再逐项询问，Windows 沙箱仍阻止写入工作树外。该模式从不保存：北辰重启或新开窗口都会回到文件夹记住的模式。",
    locked: "已锁定", unlocked: "已解锁", unlock: "解锁…", lock: "重新锁定",
    confirmTitle: "确认解锁", confirmBody: "我了解：开启后 Agent 在工作树内的写入和命令不会再请求我的批准，受保护文件除外。",
    confirm: "确认解锁", cancel: "取消",
    inUse: "仍有窗口处于跳过逐项审批模式。请先在该窗口恢复手动审批，再重新锁定。",
    settingsTitle: "设置文件", settingsOk: "设置文件完好，每次保存都以原子方式写入（临时文件、落盘、替换）。",
    recoveredBackup: "设置文件曾无法读取，已从上一次完好的副本恢复。",
    recoveredDefaults: "设置文件曾无法读取，且没有可用副本，已使用默认设置。",
    preserved: "原文件已保留：",
    failed: "无法读取安全设置。", retry: "重试", loading: "正在读取安全设置…",
    trustTitle: "项目信任", trustBody: "这些文件夹有已保存的信任决定。撤回后，Agent 下次在该文件夹启动时会重新询问。",
    trustEmpty: "还没有已保存的项目信任决定。", trusted: "已信任", untrusted: "未信任", revoke: "撤回",
    issues: {
      safety_bypass_in_use: "仍有窗口处于跳过逐项审批模式。", safety_bypass_consent_required: "需要先确认风险。",
      safety_unavailable: "安全设置暂不可用。",
    } as Record<string, string>,
  },
  en: {
    kicker: "SAFETY", title: "Safety", intro: "These switches affect Beichen on this computer only. The main process enforces every rule; this page only shows and asks.",
    bypassTitle: "Bypass Permissions",
    bypassBody: "Bypass Permissions appears in the permission menu only after you unlock it here. While it is on, edits and commands inside the Worktree run without asking; the Windows sandbox still blocks writes outside it. The mode is never saved: a restart or a new window returns to the folder's remembered mode.",
    locked: "Locked", unlocked: "Unlocked", unlock: "Unlock…", lock: "Lock again",
    confirmTitle: "Confirm unlock", confirmBody: "I understand that while it is on, the agent's writes and commands inside the Worktree no longer ask for my approval, except protected files.",
    confirm: "Unlock", cancel: "Cancel",
    inUse: "A window is still in Bypass Permissions. Return it to Manual there, then lock again.",
    settingsTitle: "Settings file", settingsOk: "The settings file is intact. Every save is written atomically (temporary file, flush, replace).",
    recoveredBackup: "The settings file could not be read and was restored from the last good copy.",
    recoveredDefaults: "The settings file could not be read and no good copy existed, so defaults are in use.",
    preserved: "The unreadable file was kept at:",
    failed: "Safety settings could not be read.", retry: "Retry", loading: "Reading safety settings…",
    trustTitle: "Project trust", trustBody: "These folders have a saved trust decision. After you revoke one, the agent asks again the next time it starts there.",
    trustEmpty: "No saved project trust decisions yet.", trusted: "Trusted", untrusted: "Not trusted", revoke: "Revoke",
    issues: {
      safety_bypass_in_use: "A window is still in Bypass Permissions.", safety_bypass_consent_required: "Confirm the risk first.",
      safety_unavailable: "Safety settings are unavailable right now.",
    } as Record<string, string>,
  },
} as const;

function issueText(text: (typeof copy)[Locale], reason: unknown) {
  const code = /safety_[a-z_]+/.exec(String(reason))?.[0] ?? "safety_unavailable";
  return text.issues[code] ?? text.issues.safety_unavailable;
}

export function WorkbenchSafetySettings({ api, locale }: { api: SafetyApi; locale: Locale }) {
  const text = copy[locale];
  const [status, setStatus] = useState<SafetyStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const confirmId = useId();

  useEffect(() => api.onChanged(() => setRevision((value) => value + 1)), [api]);
  useEffect(() => {
    let live = true;
    void api.status().then((value) => { if (live) { setStatus(value); setLoadError(undefined); } },
      (reason) => { if (live) setLoadError(String(reason)); });
    return () => { live = false; };
  }, [api, revision]);

  async function act(operation: () => Promise<SafetyStatus>) {
    setBusy(true);
    setActionError(undefined);
    try {
      setStatus(await operation());
      setConfirming(false);
    } catch (reason) {
      setActionError(issueText(text, reason));
    } finally { setBusy(false); }
  }
  const apply = (input: Parameters<SafetyApi["setBypass"]>[0]) => act(() => api.setBypass(input));

  if (loadError && !status) {
    return <div className="settings-section wb-safety-settings">
      <p role="alert">{text.failed}</p>
      <button type="button" className="outline-button" onClick={() => setRevision((value) => value + 1)}>{text.retry}</button>
    </div>;
  }
  if (!status) return <div className="settings-section wb-safety-settings"><p role="status">{text.loading}</p></div>;
  const settings = status.settings;
  return <div className="settings-section wb-safety-settings">
    <div className="section-kicker">{text.kicker}</div>
    <h3>{text.title}</h3>
    <p>{text.intro}</p>

    <section className="wb-safety-card" aria-labelledby={`${confirmId}-bypass`} data-bypass={status.bypassUnlocked ? "unlocked" : "locked"}>
      <header>
        {status.bypassUnlocked ? <ShieldAlert size={16} aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />}
        <strong id={`${confirmId}-bypass`}>{text.bypassTitle}</strong>
        <span className="wb-safety-state">{status.bypassUnlocked ? text.unlocked : text.locked}</span>
      </header>
      <p>{text.bypassBody}</p>
      {actionError ? <p className="wb-safety-error" role="alert">{actionError}</p> : null}
      {status.bypassUnlocked ? <>
        {status.bypassInUse ? <p role="status">{text.inUse}</p> : null}
        <button type="button" className="outline-button" disabled={busy || status.bypassInUse}
          onClick={() => void apply({ unlocked: false })}>{text.lock}</button>
      </> : confirming ? <div className="wb-safety-confirm" role="group" aria-labelledby={`${confirmId}-confirm`}>
        <strong id={`${confirmId}-confirm`}>{text.confirmTitle}</strong>
        <p>{text.confirmBody}</p>
        <div className="wb-safety-actions">
          <button type="button" className="outline-button" disabled={busy} onClick={() => setConfirming(false)}>{text.cancel}</button>
          <button type="button" className="wb-safety-danger" disabled={busy} autoFocus
            onClick={() => void apply({ unlocked: true, consent: BYPASS_CONSENT })}>{text.confirm}</button>
        </div>
      </div> : <button type="button" className="outline-button" disabled={busy} onClick={() => setConfirming(true)}>{text.unlock}</button>}
    </section>

    <section className="wb-safety-card" aria-labelledby={`${confirmId}-trust`}>
      <header><ShieldCheck size={16} aria-hidden="true" /><strong id={`${confirmId}-trust`}>{text.trustTitle}</strong></header>
      <p>{status.trust?.length ? text.trustBody : text.trustEmpty}</p>
      {status.trust?.length ? <ul className="wb-safety-trust">
        {status.trust.map((entry) => <li key={entry.path}>
          <code className="wb-path" title={entry.path}>{entry.path}</code>
          <span>{entry.decision === "trusted" ? text.trusted : text.untrusted}</span>
          {api.revokeTrust ? <button type="button" className="outline-button" disabled={busy} aria-label={`${text.revoke} · ${entry.path}`}
            onClick={() => void act(() => api.revokeTrust!({ path: entry.path }))}>{text.revoke}</button> : null}
        </li>)}
      </ul> : null}
    </section>

    {/* r3-safety: allow/ask/deny rules applied on top of the permission mode. */}
    <WorkbenchPermissionRules api={api} locale={locale} status={status} onStatus={setStatus} />
    <WorkbenchSandboxTools api={api} locale={locale} />

    <section className="wb-safety-card" aria-labelledby={`${confirmId}-settings`} data-settings={settings.state}>
      <header>
        {settings.state === "ok" ? <ShieldCheck size={16} aria-hidden="true" /> : <FileWarning size={16} aria-hidden="true" />}
        <strong id={`${confirmId}-settings`}>{text.settingsTitle}</strong>
      </header>
      {settings.state === "ok" ? <p>{text.settingsOk}</p> : <p role="status">
        {settings.recovered === "backup" ? text.recoveredBackup : text.recoveredDefaults}
        {settings.preserved ? <> {text.preserved} <code className="wb-path">{settings.preserved}</code></> : null}
      </p>}
    </section>
  </div>;
}
