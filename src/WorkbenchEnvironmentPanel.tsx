import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { Box, Cable, Monitor, RefreshCw, TerminalSquare } from "lucide-react";
import type { Locale } from "./types";
import type { EnvironmentDraft, EnvironmentKind, EnvironmentProfile, EnvironmentState, WorkbenchEnvironmentApi, WorkbenchEnvironmentView } from "./environmentTypes";
import { friendlyIssue } from "./projectEnvironmentCopy";
import "./workbenchEnvironment.css";

const copy = {
  en: {
    title: "Execution environment", host: "Host", local: "Local", wsl: "WSL 2", container: "Docker container", ssh: "SSH", refresh: "Refresh",
    ready: "Verified", detected: "Client detected", unavailable: "Unavailable", selected: "Selected", renew: "Verification required", active: "Use environment",
    useLocal: "Use local", profiles: "Saved profiles", add: "Add profile", save: "Save profile", label: "Name", kind: "Environment", cancel: "Cancel",
    distro: "Distribution", noDistro: "No WSL 2 distribution is available.", digest: "Preloaded image ID", uid: "User ID", gid: "Group ID", endpoint: "Local engine",
    hostAddress: "Host name", user: "SSH user", port: "Port", hostKey: "Pinned public host key", identity: "Existing key file path",
    verify: "Verify execution", config: "Verify local settings", connect: "Connect and verify", noRemote: "Remote Workbench scope unavailable",
    confirmedConfig: "Local configuration verified", profileOnly: "Saved configuration", failed: "Verification failed", loading: "Reading actual capabilities…",
    localScope: "Worktree and scratch folders only", net: "Network isolated", toolsOnly: "A native verification checks filesystem scope and cancellation.",
    confirmHost: "Connect to the selected host using its pinned key and verify the remote Workbench scope.", approve: "Confirm verification",
    internet: "Internet client allowed for this session", routeOnly: "Verification only on this build. Commands are not routed to this environment.",
  },
  zh: {
    title: "执行环境", host: "宿主系统", local: "本机", wsl: "WSL 2", container: "Docker 容器", ssh: "SSH", refresh: "刷新",
    ready: "已核验", detected: "已检测客户端", unavailable: "不可用", selected: "已选择", renew: "需要重新核验", active: "使用此环境",
    useLocal: "使用本机", profiles: "已保存配置", add: "添加配置", save: "保存配置", label: "名称", kind: "环境", cancel: "取消",
    distro: "发行版", noDistro: "当前没有可用的 WSL 2 发行版。", digest: "已加载镜像 ID", uid: "用户 ID", gid: "组 ID", endpoint: "本地引擎",
    hostAddress: "主机名", user: "SSH 用户", port: "端口", hostKey: "已确认的主机公钥", identity: "现有密钥文件路径",
    verify: "核验执行能力", config: "核验本地配置", connect: "连接并核验", noRemote: "远端工作台作用域不可用",
    confirmedConfig: "本地配置已核验", profileOnly: "配置已保存", failed: "核验失败", loading: "正在读取实际能力…",
    localScope: "仅工作树与临时目录", net: "网络已隔离", toolsOnly: "原生核验会检查文件系统作用域和取消行为。",
    confirmHost: "使用已确认的主机公钥连接，并核验远端的工作台作用域。", approve: "确认核验",
    internet: "此会话已允许 Internet 客户端访问", routeOnly: "此版本只提供核验，命令不会路由到该环境。",
  },
};

type Copy = typeof copy.en;
type Form = { kind: EnvironmentKind; label: string; distribution: string; imageId: string; uid: string; gid: string;
  endpoint: "default" | "desktop-linux"; host: string; user: string; port: string; hostKey: string; identityFile: string };
const blank = (): Form => ({ kind: "wsl", label: "", distribution: "", imageId: "", uid: "1000", gid: "1000",
  endpoint: "default", host: "", user: "", port: "22", hostKey: "", identityFile: "" });

function describe(profile: EnvironmentProfile) {
  if (profile.kind === "ssh") return `${profile.summary.user}@${profile.summary.host}:${profile.summary.port}`;
  if (profile.kind === "wsl") return profile.summary.distribution;
  return profile.summary.imageId?.slice(0, 20);
}

function stateName(state: EnvironmentState, labels: Copy) {
  if (state.verified) return labels.ready;
  return state.state === "detected" ? labels.detected : labels.unavailable;
}

function draft(form: Form): EnvironmentDraft {
  if (form.kind === "wsl") return { kind: "wsl", label: form.label, configuration: { distribution: form.distribution } };
  if (form.kind === "container") return { kind: "container", label: form.label, configuration: {
    imageId: form.imageId.trim(), uid: Number(form.uid), gid: Number(form.gid), endpoint: form.endpoint,
  } };
  return { kind: "ssh", label: form.label, configuration: { host: form.host.trim(), user: form.user.trim(), port: Number(form.port),
    hostKey: form.hostKey.trim(), identityFile: form.identityFile.trim() } };
}

// Operating-system names as a person says them, not as Node reports them.
const PLATFORM: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

export function WorkbenchEnvironmentPanel({ api, locale, scopeKey, localNetwork }: {
  api: WorkbenchEnvironmentApi; locale: Locale; scopeKey: string; localNetwork?: "blocked" | "internet-client";
}) {
  const text = copy[locale];
  const [current, setCurrent] = useState<{ scope: string; value: WorkbenchEnvironmentView }>();
  const [error, setError] = useState<{ scope: string; issue: string }>();
  const [notice, setNotice] = useState<{ scope: string; id: string }>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [formState, setFormState] = useState<{ scope: string; value: Form }>();
  const [confirmation, setConfirmation] = useState<{ scope: string; profile: EnvironmentProfile }>();
  const active = useRef(scopeKey);
  const data = current?.scope === scopeKey ? current.value : undefined;
  const pending = busy === scopeKey;
  const problem = error?.scope === scopeKey ? error.issue : undefined;
  const form = formState?.scope === scopeKey ? formState.value : undefined;
  const setForm = (value?: Form) => setFormState(value ? { scope: scopeKey, value } : undefined);
  const refresh = () => setRevision((value) => value + 1);

  useLayoutEffect(() => {
    active.current = scopeKey;
    setFormState(undefined);
    setConfirmation(undefined);
  }, [scopeKey]);
  useEffect(() => {
    let live = true;
    void api.view().then((value) => { if (live) setCurrent({ scope: scopeKey, value }); }, (failure) => {
      if (live) setError({ scope: scopeKey, issue: failure instanceof Error ? failure.message : String(failure) });
    });
    return () => { live = false; };
  }, [api, scopeKey, revision]);

  useEffect(() => {
    const next = Math.min(...(data?.profiles.map(({ verifiedUntil }) => verifiedUntil ?? Infinity) ?? []));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setRevision((value) => value + 1), Math.max(0, next - Date.now()) + 30);
    return () => window.clearTimeout(timer);
  }, [data]);

  async function mutate<T>(action: () => Promise<T>, complete?: (value: T) => void) {
    setBusy(scopeKey);
    setError(undefined);
    try {
      const result = await action();
      if (active.current === scopeKey) { complete?.(result); refresh(); }
    } catch (failure) {
      if (active.current === scopeKey) setError({ scope: scopeKey, issue: failure instanceof Error ? failure.message : String(failure) });
    } finally { setBusy((value) => value === scopeKey ? undefined : value); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (form) void mutate(() => api.save(draft(form)), (profile) => { setForm(undefined); setNotice({ scope: scopeKey, id: profile.id }); });
  }

  const cap = data?.capabilities;
  const checked = confirmation?.scope === scopeKey ? confirmation.profile : undefined;
  const distributions = cap?.wsl.distributions?.filter(({ version }) => version === 2) ?? [];

  return <section className="wb-environment-panel" aria-label={text.title}>
    <header><strong>{text.title}</strong><button className="wb-icon-btn" type="button" aria-label={text.refresh} title={text.refresh} disabled={pending}
      onClick={() => { setError(undefined); refresh(); }}><RefreshCw size={14} /></button></header>
    {problem ? <p className="wb-environment-error" role="alert" title={problem}>{friendlyIssue(locale, problem, problem).message}</p> : null}
    {!cap && !problem ? <p role="status">{text.loading}</p> : null}
    {cap && data ? <>
      <div className="wb-environment-host"><span>{text.host}</span><code>{PLATFORM[cap.host.platform] ?? cap.host.platform} · {cap.host.arch} · {cap.host.release}</code></div>
      <dl className="wb-environment-capabilities">
        {([
          ["local", Monitor, cap.local], ["wsl", TerminalSquare, cap.wsl], ["container", Box, cap.container], ["ssh", Cable, cap.ssh],
        ] as const).map(([key, Icon, observed]) => <div key={key}>
          <dt><Icon size={14} />{text[key]}</dt><dd className={observed.verified ? "wb-environment-good" : ""} title={observed.reason}>{stateName(observed, text)}</dd>
          {observed.backend || observed.version ? <small>{observed.backend === "windows-appcontainer" ? (locale === "zh" ? "沙箱" : "Sandboxed") : observed.backend ?? observed.version}</small> : null}
          {key === "local" && observed.verified ? <div className="wb-environment-boundary"><span>{text.localScope}</span>
            <span>{localNetwork === "internet-client" ? text.internet : text.net}{data.selection.id === "local" ? ` · ${text.selected}` : ""}</span></div> : null}
        </div>)}
      </dl>
      {data.selection.id !== "local" ? <button className="wb-btn" type="button" disabled={pending || !cap.local.verified}
        onClick={() => void mutate(() => api.activate({ id: "local" }))}>{text.useLocal}</button> : null}
      {data.profiles.length ? <div className="wb-environment-profiles" aria-label={text.profiles}>
        {data.profiles.map((profile) => {
          const latest = profile.observation;
          const selected = data.selection.id === profile.id;
          const configured = latest?.state === "configured" || latest?.state === "verified";
          const canProbe = profile.kind === "wsl" ? distributions.some((item) => item.name === profile.summary.distribution) :
            profile.kind === "container" ? Boolean(cap.container.clients?.some(({ engine }) => engine === "docker")) :
              data.remoteScopeSupported && cap.ssh.state === "detected" && configured;
          return <details className="wb-environment-card" key={profile.id} open={notice?.scope === scopeKey && notice.id === profile.id}>
            <summary><strong>{profile.label}</strong><span>{profile.verifiedNow ? text.ready : selected ? text.renew : text[profile.kind]}</span></summary>
            <div>
              <code>{describe(profile)}</code>
              {latest ? <small title={latest.reason}>{latest.state === "failed" ? text.failed : latest.state === "configured" ? text.confirmedConfig :
                profile.verifiedNow ? text.ready : text.renew}</small> : <small>{text.profileOnly}</small>}
              {selected && data.selection.verified ? <small>{text.selected}</small> : null}
              {latest?.networking && profile.verifiedNow ? <small>{text.net}</small> : null}
              {profile.kind === "ssh" && !data.remoteScopeSupported ? <small>{text.noRemote}</small> : null}
              {data.nonLocalExecution === false ? <small>{text.routeOnly}</small> : null}
              <div className="wb-environment-actions">
                {profile.kind === "ssh" ? <button className="wb-btn" type="button" disabled={pending || cap.ssh.state !== "detected"}
                  onClick={() => void mutate(() => api.verifyConfig({ id: profile.id, revision: profile.revision }))}>{text.config}</button> : null}
                <button className="wb-btn" type="button" disabled={pending || !canProbe} title={profile.kind === "ssh" && !data.remoteScopeSupported ? text.noRemote : undefined}
                  onClick={() => setConfirmation({ scope: scopeKey, profile })}>{profile.kind === "ssh" ? text.connect : text.verify}</button>
                <button className="wb-btn" type="button" disabled={pending || !profile.verifiedNow || selected || data.nonLocalExecution === false}
                  title={data.nonLocalExecution === false ? text.routeOnly : undefined}
                  onClick={() => void mutate(() => api.activate({ id: profile.id, revision: profile.revision }))}>{text.active}</button>
              </div>
            </div>
          </details>;
        })}
      </div> : null}
      {checked ? <div className="wb-environment-confirm">
        <strong>{checked.label}</strong><p>{checked.kind === "ssh" ? text.confirmHost : text.toolsOnly}</p>
        <div className="wb-environment-actions"><button className="wb-btn" type="button" disabled={pending} onClick={() => setConfirmation(undefined)}>{text.cancel}</button>
          <button className="wb-btn" type="button" disabled={pending} onClick={() => void mutate(() => api.verify({ id: checked.id, revision: checked.revision,
            consent: checked.kind === "ssh" ? "connect-trusted-host" : "run-native-probe" }), () => setConfirmation(undefined))}>{text.approve}</button></div>
      </div> : null}
      {form ? <form className="wb-environment-form" onSubmit={submit}>
        <label>{text.kind}<PaneSelect label={text.kind} value={form.kind} onChange={(next) => setForm({ ...form, kind: next as EnvironmentKind })}>
          <option value="wsl">{text.wsl}</option><option value="container">{text.container}</option><option value="ssh">{text.ssh}</option>
        </PaneSelect></label>
        <label>{text.label}<input required maxLength={80} value={form.label} onChange={(event) => setForm({ ...form, label: event.currentTarget.value })} /></label>
        {form.kind === "wsl" ? <label>{text.distro}<PaneSelect label={text.distro} value={form.distribution} onChange={(next) => setForm({ ...form, distribution: next })}>
          <option value="">{distributions.length ? "—" : text.noDistro}</option>
          {distributions.map(({ name }) => <option key={name}>{name}</option>)}
        </PaneSelect></label> : null}
        {form.kind === "container" ? <>
          <label>{text.digest}<input required pattern="sha256:[a-f0-9]{64}" value={form.imageId} onChange={(event) => setForm({ ...form, imageId: event.currentTarget.value })} /></label>
          <label>{text.uid}<input required type="number" min="1" max="65534" value={form.uid} onChange={(event) => setForm({ ...form, uid: event.currentTarget.value })} /></label>
          <label>{text.gid}<input required type="number" min="1" max="65534" value={form.gid} onChange={(event) => setForm({ ...form, gid: event.currentTarget.value })} /></label>
          {cap.host.platform === "win32" ? <label>{text.endpoint}<PaneSelect label={text.endpoint} value={form.endpoint} onChange={(next) => setForm({ ...form, endpoint: next as Form["endpoint"] })}>
            <option value="default">Docker Engine</option><option value="desktop-linux">Docker Desktop Linux</option>
          </PaneSelect></label> : null}
        </> : null}
        {form.kind === "ssh" ? <>
          <label>{text.hostAddress}<input required maxLength={253} value={form.host} onChange={(event) => setForm({ ...form, host: event.currentTarget.value })} /></label>
          <label>{text.user}<input required maxLength={80} value={form.user} onChange={(event) => setForm({ ...form, user: event.currentTarget.value })} /></label>
          <label>{text.port}<input required type="number" min="1" max="65535" value={form.port} onChange={(event) => setForm({ ...form, port: event.currentTarget.value })} /></label>
          <label>{text.hostKey}<textarea required rows={2} maxLength={12_000} value={form.hostKey} onChange={(event) => setForm({ ...form, hostKey: event.currentTarget.value })} /></label>
          <label>{text.identity}<input required autoComplete="off" value={form.identityFile} onChange={(event) => setForm({ ...form, identityFile: event.currentTarget.value })} /></label>
        </> : null}
        <div className="wb-environment-actions"><button className="wb-btn" type="button" disabled={pending} onClick={() => setForm(undefined)}>{text.cancel}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={pending || (form.kind === "wsl" && (!distributions.length || !form.distribution))}>{text.save}</button></div>
      </form> : <button className="wb-btn" type="button" disabled={pending} onClick={() => setForm(blank())}>{text.add}</button>}
    </> : null}
  </section>;
}
