import { useEffect, useRef, useState, type FormEvent } from "react";
import { PaneSelect } from "./design/MenuSelect";
import type { WebFetchGrant, WebSearchConfiguration, WebToolsPolicy } from "../electron/web-tools/contracts";
import type { WebToolsCheck, WebToolsSettings, WebToolsSettingsApi } from "./webToolsSettingsTypes";
import type { Locale } from "./types";
import "./workbenchWebToolsSettings.css";

const copy = {
  en: {
    title: "Web evidence", disabled: "Disabled", search: "Search provider", endpoint: "SearXNG JSON endpoint", credential: "Saved credential",
    none: "No credential", loopback: "Allow this loopback address", origin: "Approved origin", path: "Allowed path prefix",
    fetch: "Fetch permissions", add: "Add origin", remove: "Remove origin", save: "Save Web settings", saved: "Web settings saved.",
    diagnostic: "Connection diagnostics", testSearch: "Test search provider", testFetch: "Test an approved page", page: "Approved page URL",
    pending: "Loading Web settings…", failure: "The connection test failed.", success: "Connection verified.",
    unavailable: "Web settings are unavailable for this session.", stale: "Settings changed in another window. Reload before saving.",
    invalid: "Check the configured endpoint, origin and path before saving.",
    cancelled: "Connection test canceled.", reload: "Reload saved settings", changeFirst: "Save your changes to test this configuration.",
    referencesUnavailable: "Secure credential storage is unavailable.", noReferences: "No saved credential for this endpoint.",
    noGrants: "Fetch is disabled until an origin and path are saved.", issue: "Reason", resultCount: "Search results", http: "HTTP status",
    time: "Elapsed", checking: "Waiting for connection test…",
    alias: "Desktop credential alias", noAlias: "Choose an alias", link: "Link secure credential",
    linked: "Credential linked. Choose it under Saved credential and save.", linkCancelled: "Credential linking canceled.",
  },
  zh: {
    title: "Web 来源", disabled: "关闭", search: "搜索服务", endpoint: "SearXNG JSON 端点", credential: "已保存凭据",
    none: "不使用凭据", loopback: "允许此环回地址", origin: "授权来源", path: "授权路径前缀",
    fetch: "网页读取权限", add: "添加来源", remove: "移除来源", save: "保存 Web 设置", saved: "Web 设置已保存。",
    diagnostic: "连接诊断", testSearch: "测试搜索服务", testFetch: "测试已授权网页", page: "已授权网页 URL",
    pending: "正在读取 Web 设置…", failure: "连接测试失败。", success: "连接已验证。",
    unavailable: "此会话暂无法使用 Web 设置。", stale: "设置已在其他窗口变更，请重新载入后再保存。",
    invalid: "请检查端点、来源和路径后保存。",
    cancelled: "连接测试已取消。", reload: "重新载入已保存设置", changeFirst: "保存修改后即可测试当前配置。",
    referencesUnavailable: "安全凭据存储不可用。", noReferences: "此端点暂无可用的已保存凭据。",
    noGrants: "保存来源和路径后即可读取网页。", issue: "原因", resultCount: "搜索结果数", http: "HTTP 状态",
    time: "耗时", checking: "正在等待连接测试…",
    alias: "桌面凭据别名", noAlias: "选择别名", link: "关联安全凭据",
    linked: "凭据已关联。请在已保存凭据中选择并保存。", linkCancelled: "凭据关联已取消。",
  },
};

type DraftGrant = WebFetchGrant & { key: number };
type Draft = { search?: WebSearchConfiguration; grants: DraftGrant[] };
type Notice = "saved" | "unavailable" | "stale" | "invalid" | "linked" | "linkCancelled";
const normalizeDraft = (draft: Draft): WebToolsPolicy => ({
  ...(draft.search ? { search: draft.search } : {}),
  fetch: draft.grants.map(({ origin, pathPrefix, allowLoopback }) => ({ origin, pathPrefix, allowLoopback })),
});

function endpointOrigin(endpoint: string | undefined) {
  try { return endpoint ? new URL(endpoint).origin : ""; }
  catch { return ""; }
}

export function WorkbenchWebToolsSettings({ api, locale, scopeKey }: {
  api: WebToolsSettingsApi;
  locale: Locale;
  scopeKey: string;
}) {
  return <WebToolsSettingsPane key={scopeKey} api={api} locale={locale} />;
}

function WebToolsSettingsPane({ api, locale }: { api: WebToolsSettingsApi; locale: Locale }) {
  const text = copy[locale];
  const [saved, setSaved] = useState<WebToolsSettings>();
  const [draft, setDraft] = useState<Draft>({ grants: [] });
  const [changed, setChanged] = useState(false);
  const [pending, setPending] = useState<"load" | "save" | "diagnostic" | "credential">();
  const [notice, setNotice] = useState<Notice>();
  const [check, setCheck] = useState<WebToolsCheck>();
  const [url, setUrl] = useState("");
  const [alias, setAlias] = useState("");
  const current = useRef(0);
  const id = useRef(0);

  function adopt(settings: WebToolsSettings) {
    setSaved(settings);
    setDraft({ ...(settings.policy.search ? { search: settings.policy.search } : {}),
      grants: (settings.policy.fetch ?? []).map((grant) => ({ ...grant, key: ++id.current })) });
    setChanged(false);
  }

  const load = () => {
    const generation = ++current.current;
    setPending("load");
    setNotice(undefined);
    setCheck(undefined);
    void api.inspect().then((settings) => {
      if (generation === current.current) adopt(settings);
    }, () => { if (generation === current.current) setNotice("unavailable"); })
      .finally(() => { if (generation === current.current) setPending(undefined); });
  };
  useEffect(() => {
    load();
    return () => { current.current++; };
  }, [api]);

  const update = (apply: (draft: Draft) => Draft) => {
    setDraft(apply);
    setChanged(true);
    setNotice(undefined);
    setCheck(undefined);
  };
  const updateGrant = (key: number, patch: Partial<WebFetchGrant>) => update((value) => ({
    ...value, grants: value.grants.map((grant) => grant.key === key ? { ...grant, ...patch } : grant),
  }));
  const editSearch = (patch: Partial<WebSearchConfiguration>) => update((value) => value.search
    ? { ...value, search: { ...value.search, ...patch } } : value);
  const references = saved?.credentials.filter((item) => item.origin === endpointOrigin(draft.search?.endpoint)) ?? [];

  const failed = (error: unknown, generation: number) => {
    if (generation !== current.current) return;
    const message = error instanceof Error ? error.message : "";
    setNotice(message.includes("web_settings_revision_changed") ? "stale" :
      /invalid_input|origin_denied|path_denied/.test(message) ? "invalid" : "unavailable");
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!saved || pending || !changed) return;
    const generation = ++current.current;
    setPending("save");
    void api.save({ revision: saved.revision, policy: normalizeDraft(draft) }).then((settings) => {
      if (generation !== current.current) return;
      adopt(settings);
      setNotice("saved");
    }, (error) => failed(error, generation)).finally(() => { if (generation === current.current) setPending(undefined); });
  };

  const diagnose = (kind: "search" | "fetch") => {
    if (!saved || pending || changed) return;
    const generation = ++current.current;
    setPending("diagnostic");
    setCheck(undefined);
    setNotice(undefined);
    const target = kind === "fetch" ? { url: url.trim() } : {};
    void api.diagnostic({ kind, revision: saved.revision, locale, ...target }).then((result) => {
      if (generation === current.current) setCheck(result);
    }, (error) => failed(error, generation)).finally(() => { if (generation === current.current) setPending(undefined); });
  };
  const linkCredential = () => {
    if (!saved?.policy.search || !alias || changed || pending) return;
    const generation = ++current.current;
    setPending("credential");
    setNotice(undefined);
    void api.importCredential({ alias, revision: saved.revision, locale }).then((result) => {
      if (generation !== current.current) return;
      if ("cancelled" in result) setNotice("linkCancelled");
      else {
        adopt(result);
        setAlias("");
        setNotice("linked");
      }
    }, (error) => failed(error, generation)).finally(() => { if (generation === current.current) setPending(undefined); });
  };
  const statusNotice = notice === "saved" || notice === "linked" || notice === "linkCancelled";

  return <section className="wb-web-settings" aria-label={text.title}>
    {!saved && pending ? <p role="status">{text.pending}</p> : null}
    {saved ? <form onSubmit={save}>
      <fieldset disabled={Boolean(pending)}>
        <legend>{text.search}</legend>
        <PaneSelect label={text.search} value={draft.search?.provider ?? ""} onChange={(next) => {
          const enabled = next === "searxng";
          update((value) => ({ ...value, search: enabled ? { provider: "searxng", endpoint: "" } : undefined }));
        }}>
          <option value="">{text.disabled}</option><option value="searxng">SearXNG</option>
        </PaneSelect>
        {draft.search ? <>
          <label>{text.endpoint}
            <input type="url" required autoComplete="off" spellCheck={false} value={draft.search.endpoint}
              placeholder="https://search.example.org/search" maxLength={2048}
              onChange={(event) => {
                const endpoint = event.currentTarget.value;
                editSearch({ endpoint, ...(endpointOrigin(endpoint) === endpointOrigin(draft.search?.endpoint) ? {} : { credentialId: undefined }) });
              }} />
          </label>
          <label className="wb-web-settings-check">
            <input type="checkbox" checked={Boolean(draft.search.allowLoopback)}
              onChange={(event) => editSearch({ allowLoopback: event.currentTarget.checked || undefined })} />{text.loopback}
          </label>
          <label>{text.credential}
            <PaneSelect label={text.credential} disabled={!saved.secureStorage || !references.length} value={draft.search.credentialId ?? ""}
              onChange={(next) => editSearch({ credentialId: next || undefined })}>
              <option value="">{text.none}</option>
              {references.map((reference) => <option key={reference.id} value={reference.id}>{reference.label}</option>)}
            </PaneSelect>
          </label>
          {!saved.secureStorage || !references.length ? <p>{saved.secureStorage ? text.noReferences : text.referencesUnavailable}</p> : null}
          {saved.policy.search && saved.credentialAliases.length ? <>
            <label>{text.alias}<PaneSelect label={text.alias} value={alias} disabled={changed} onChange={setAlias}>
              <option value="">{text.noAlias}</option>
              {saved.credentialAliases.map((item) => <option key={item}>{item}</option>)}
            </PaneSelect></label>
            <button className="wb-btn" type="button" disabled={changed || !alias} onClick={linkCredential}>{text.link}</button>
          </> : null}
        </> : null}
      </fieldset>
      <fieldset disabled={Boolean(pending)}>
        <legend>{text.fetch}</legend>
        {!draft.grants.length ? <p>{text.noGrants}</p> : null}
        {draft.grants.map((grant) => <div className="wb-web-settings-grant" key={grant.key}>
          <label>{text.origin}<input required type="url" value={grant.origin} maxLength={2048}
            placeholder="https://docs.example.org" onChange={(event) => updateGrant(grant.key, { origin: event.currentTarget.value })} /></label>
          <label>{text.path}<input required type="text" value={grant.pathPrefix ?? "/"} maxLength={380}
            onChange={(event) => updateGrant(grant.key, { pathPrefix: event.currentTarget.value })} /></label>
          <label className="wb-web-settings-check"><input type="checkbox" checked={Boolean(grant.allowLoopback)}
            onChange={(event) => updateGrant(grant.key, { allowLoopback: event.currentTarget.checked || undefined })} />{text.loopback}</label>
          <button className="wb-btn" type="button" onClick={() => update((value) => ({
            ...value, grants: value.grants.filter((item) => item.key !== grant.key),
          }))}>{text.remove}</button>
        </div>)}
        <button className="wb-btn" type="button" disabled={draft.grants.length >= 20} onClick={() => {
          const key = ++id.current;
          update((value) => ({ ...value, grants: [...value.grants, { key, origin: "", pathPrefix: "/" }] }));
        }}>{text.add}</button>
      </fieldset>
      <button className="wb-btn wb-btn--primary" type="submit" disabled={!changed || Boolean(pending)}>{text.save}</button>
    </form> : null}
    {notice ? <p className={statusNotice ? "" : "wb-error"} role={statusNotice ? "status" : "alert"}>{text[notice]}</p> : null}
    {notice === "stale" || notice === "unavailable" ? <button className="wb-btn" type="button" disabled={Boolean(pending)}
      onClick={load}>{text.reload}</button> : null}
    {saved?.policy.search || saved?.policy.fetch?.length ? <fieldset disabled={Boolean(pending) || changed}>
      <legend>{text.diagnostic}</legend>
      {changed ? <p>{text.changeFirst}</p> : null}
      {saved.policy.search ? <button className="wb-btn" type="button" onClick={() => diagnose("search")}>{text.testSearch}</button> : null}
      {saved.policy.fetch?.length ? <>
        <label>{text.page}<input type="url" spellCheck={false} value={url} maxLength={2048}
          onChange={(event) => setUrl(event.currentTarget.value)} /></label>
        <button className="wb-btn" type="button" disabled={!url.trim()} onClick={() => diagnose("fetch")}>{text.testFetch}</button>
      </> : null}
    </fieldset> : null}
    {pending === "diagnostic" ? <p role="status">{text.checking}</p> : null}
    {check ? <p role="status">
      {"cancelled" in check ? text.cancelled : <>
        {check.ok ? text.success : text.failure} {text.time} {check.elapsedMs} ms.
        {!check.ok ? <> {text.issue} <code>{check.issue}</code></>
          : check.kind === "search" ? <> {text.resultCount} {check.resultCount}</> : <> {text.http} {check.status}</>}
      </>}
    </p> : null}
  </section>;
}
