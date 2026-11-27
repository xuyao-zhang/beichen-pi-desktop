"use strict";

const { createHash } = require("node:crypto");
const { capture, isCurrent } = require("../workbench-control-authority.cjs");
const { object, normalizePolicy, fetchGrant, fetchInput, sourceUrl } = require("./policy.cjs");

function createWebToolsDiagnosticApproval(dialog) {
  return async (window, { kind, target, authenticated, locale, signal }) => {
    const chinese = locale === "zh";
    const question = kind === "credential"
      ? chinese ? "把此桌面凭据关联到已保存的搜索来源？" : "Link this desktop credential to the saved search origin?"
      : kind === "fetch"
      ? chinese ? "读取此已授权的网页以测试连接？" : "Fetch this approved page to test the connection?"
      : authenticated
        ? chinese ? "使用已保存的凭据向此搜索服务发送测试查询？" : "Send a test query with the saved credential?"
        : chinese ? "向此搜索服务发送测试查询？" : "Send a test query to this search service?";
    const answer = await dialog.showMessageBox(window, {
      type: "question", title: kind === "credential" ? (chinese ? "Web 凭据" : "Web credential") :
        (chinese ? "Web 连接测试" : "Web connection test"), message: question, detail: target,
      buttons: kind === "credential" ? (chinese ? ["取消", "关联"] : ["Cancel", "Link"]) :
        (chinese ? ["取消", "执行测试"] : ["Cancel", "Run test"]), defaultId: 0, cancelId: 0, noLink: true, signal,
    });
    return answer.response === 1 && !signal.aborted;
  };
}

function diagnosticTarget(input, policy) {
  if (input.kind === "search" && input.url === undefined && policy.search) {
    return { target: policy.search.endpoint, authenticated: Boolean(policy.search.credentialId) };
  }
  if (input.kind === "fetch") {
    const { url } = fetchInput({ url: input.url });
    fetchGrant(url, policy.fetch);
    if (url.search) throw new Error("web_settings_invalid_diagnostic");
    return { target: sourceUrl(url), authenticated: false };
  }
  throw new Error("web_settings_invalid_diagnostic");
}

function registerWebToolsSettingsIpc({ ipcMain, recordForEvent, scopeForRecord, scopeGenerationForRecord, configuration, service, approve,
  credentialAliases, readDesktopCredential }) {
  if (![recordForEvent, scopeForRecord, scopeGenerationForRecord, approve, credentialAliases,
    readDesktopCredential].every((method) => typeof method === "function")) {
    throw new Error("Web settings need trusted desktop bindings.");
  }
  const checks = new Map();
  let closing = false;
  const aliasPattern = /^[A-Z0-9_]{1,54}$/;
  const aliases = () => credentialAliases().filter((value) => typeof value === "string" && aliasPattern.test(value)).slice(0, 24);
  const withAliases = (settings) => ({ ...settings, credentialAliases: settings.secureStorage ? aliases() : [] });
  async function withApproval(record, operation) {
    if (checks.has(record)) throw new Error("web_settings_diagnostic_busy");
    const controller = new AbortController();
    checks.set(record, controller);
    const cancel = () => controller.abort();
    record.window.once("closed", cancel);
    try { return await operation(controller.signal); }
    finally {
      record.window.removeListener("closed", cancel);
      if (checks.get(record) === controller) checks.delete(record);
    }
  }
  const routes = {
    async inspect({ scope }, _input, current) { return withAliases(await configuration.inspect(scope, current)); },
    async save({ scope }, input, current) { return withAliases(await configuration.save(scope, input, current)); },
    async importCredential({ record, scope }, input, current) {
      object(input, ["alias", "revision", "locale"]);
      if (!Number.isSafeInteger(input.revision) || !aliases().includes(input.alias)) throw new Error("web_settings_credential_unavailable");
      return withApproval(record, async (signal) => {
        const settings = await configuration.inspect(scope, current);
        const provider = normalizePolicy(settings.policy).search;
        if (settings.revision !== input.revision || !settings.secureStorage || !provider) throw new Error("web_settings_revision_changed");
        const locale = input.locale === "zh" ? "zh" : "en";
        const allowed = await approve(record.window, { kind: "credential", target: provider.origin + "\n" + input.alias, locale, signal });
        const revisionCurrent = async () => !signal.aborted && await current() &&
          (await configuration.inspect(scope, current)).revision === settings.revision;
        if (allowed !== true || signal.aborted) return { cancelled: true };
        if (!await revisionCurrent()) throw new Error("web_settings_revision_changed");
        const authorization = readDesktopCredential(input.alias);
        const id = "desktop-" + createHash("sha256").update(provider.origin + "\0" + input.alias).digest("hex");
        await configuration.storeCredential(scope, { id, label: input.alias, origin: provider.origin,
          allowLoopback: provider.loopback, authorization }, revisionCurrent);
        return withAliases(await configuration.inspect(scope, revisionCurrent));
      });
    },
    async diagnostic(binding, input, current) {
      object(input, ["kind", "url", "revision", "locale"]);
      if (!Number.isSafeInteger(input.revision) || input.revision < 0) throw new Error("web_settings_invalid");
      const { record, scope } = binding;
      return withApproval(record, async (signal) => {
        const settings = await configuration.inspect(scope, current);
        if (settings.revision !== input.revision) throw new Error("web_settings_revision_changed");
        const { target, authenticated } = diagnosticTarget(input, normalizePolicy(settings.policy));
        const locale = input.locale === "zh" ? "zh" : "en";
        const allowed = await approve(record.window, { kind: input.kind, target, authenticated, locale, signal });
        const approvedRevision = async () => !signal.aborted && await current() &&
          (await configuration.inspect(scope, current)).revision === settings.revision;
        if (allowed !== true || signal.aborted) return { cancelled: true };
        if (!await approvedRevision()) throw new Error("web_settings_revision_changed");
        const started = performance.now();
        const options = { signal, scopeCurrent: approvedRevision };
        const result = input.kind === "search"
          ? await service.search(scope, { query: locale === "zh" ? "连接测试" : "connection test", limit: 1 }, options)
          : await service.fetch(scope, { url: target, maxCharacters: 128 }, options);
        if (!await approvedRevision()) throw new Error("web_settings_revision_changed");
        const elapsedMs = Math.round(performance.now() - started);
        if (!result.ok) return { ok: false, issue: result.issue, elapsedMs, ...(result.status ? { status: result.status } : {}) };
        return result.kind === "web-search-evidence"
          ? { ok: true, kind: "search", elapsedMs, resultCount: result.sources.length }
          : { ok: true, kind: "fetch", elapsedMs, status: result.source.status, contentType: result.source.contentType };
      });
    },
  };

  const channels = { inspect: "web-settings:inspect", save: "web-settings:save", diagnostic: "web-settings:diagnostic",
    importCredential: "web-settings:credential-link" };
  for (const [name, channel] of Object.entries(channels)) {
    ipcMain.handle(channel, async (event, input) => {
      if (closing) throw new Error("web_settings_scope_unavailable");
      const binding = await capture(recordForEvent(event), scopeForRecord, scopeGenerationForRecord);
      const current = async () => !closing && await isCurrent(binding, scopeForRecord, scopeGenerationForRecord) && !closing;
      if (!await current()) throw new Error("web_settings_scope_unavailable");
      const result = await routes[name](binding, input, current);
      if (!await current()) throw new Error("web_settings_scope_unavailable");
      return result;
    });
  }
  return {
    revoke(record) { checks.get(record)?.abort(); },
    dispose() {
      if (closing) return;
      closing = true;
      for (const channel of Object.values(channels)) ipcMain.removeHandler(channel);
      for (const controller of checks.values()) controller.abort();
    },
  };
}

module.exports = { registerWebToolsSettingsIpc, createWebToolsDiagnosticApproval };
