"use strict";

const { randomUUID } = require("node:crypto");
const { createExecutionEnvironmentService } = require("./environment-service.cjs");
const { createEnvironmentProfiles, profileInput, environmentScope, fields } = require("./profile-store.cjs");
const { fault } = require("./process.cjs");

const PREFIX = "environments:";
const LIVE_EVIDENCE_MS = 105_000;
const PROBE_CONSENT = { ssh: "connect-trusted-host", wsl: "run-native-probe", container: "run-native-probe" };

function diagnostic(error) {
  return /^environment_[a-z_]{1,70}$/.test(error?.code ?? "") ? error.code : "environment_unavailable";
}

function registerEnvironmentIpc({ ipcMain, recordForEvent, scopeForRecord, canAccess, getOptions, safeStorage, resolveRemoteScope, notify = () => {},
  nonLocalExecution = true }) {
  if (![recordForEvent, scopeForRecord, canAccess, getOptions].every((value) => typeof value === "function")) throw fault("environment_authority_required");
  let disposed = false;
  let service;
  let store;
  const pending = new Set();
  const grants = new Map();
  const remoteGrants = new Map();
  const evidence = new Map();
  const physical = (value) => environmentScope({ ...value, taskId: null }).key;

  function peer(scope) {
    const grant = grants.get(physical(scope));
    if (!grant || grant.signal.aborted || disposed) throw fault("environment_authorization_required");
    return grant;
  }

  function remotePeer(scope) {
    const grant = remoteGrants.get(scope?.owner);
    if (!grant || grant.signal.aborted || disposed) throw fault("environment_ssh_authorization_required");
    return grant;
  }

  async function confirm(grant, action, kind, profileId) {
    if (grant.action !== action || grant.profile.kind !== kind || (profileId && grant.profile.id !== profileId)) return false;
    await grant.current();
    grant.signal.throwIfAborted();
    return true;
  }

  function runtime() {
    if (service) return { service, store };
    const options = getOptions();
    store = createEnvironmentProfiles({ stateDir: options.stateDir, safeStorage });
    service = createExecutionEnvironmentService({ ...options,
      authorizeWsl: async ({ action, distribution, scope }) => {
        const grant = peer(scope);
        return (await confirm(grant, action, "wsl")) && grant.config.distribution === distribution;
      },
      authorizeContainer: ({ action, scope, profileId }) => confirm(peer(scope), action, "container", profileId),
      getApprovedContainerProfile(profileId, scope) {
        const grant = peer(scope);
        if (grant.profile.kind !== "container" || grant.profile.id !== profileId) throw fault("environment_container_authorization_required");
        return grant.config;
      },
      async resolveRemoteScope(scope) {
        const grant = peer(scope);
        await grant.current();
        if (!resolveRemoteScope || grant.profile.kind !== "ssh") throw fault("environment_ssh_remote_scope_required");
        const remote = await resolveRemoteScope({ record: grant.record, scope: grant.scope, profile: grant.profile, signal: grant.signal });
        await grant.current();
        if (typeof remote?.executionId !== "string") throw fault("environment_ssh_remote_scope_required");
        return { executionId: remote.executionId, owner: grant.id };
      },
      authorize: ({ scope, action, profileId }) => confirm(remotePeer(scope), action, "ssh", profileId),
      getApprovedProfile(profileId, scope) {
        const grant = remotePeer(scope);
        if (grant.profile.id !== profileId || grant.profile.kind !== "ssh") throw fault("environment_ssh_authorization_required");
        return grant.config;
      },
    });
    return { service, store };
  }

  async function scoped(record) {
    if (disposed || !canAccess(record)) throw fault("environment_scope_unavailable");
    const scope = environmentScope(await scopeForRecord(record));
    if (disposed || !canAccess(record)) throw fault("environment_scope_unavailable");
    return scope;
  }

  async function track(operation) {
    const promise = Promise.resolve().then(operation);
    pending.add(promise);
    try { return await promise; } finally { pending.delete(promise); }
  }

  function viewKey(scope, profile) { return `${scope.key}:${profile.id}:${profile.revision}`; }
  function live(scope, profile) {
    const key = viewKey(scope, profile);
    const value = evidence.get(key);
    if (value && value.expiresAt <= Date.now()) evidence.delete(key);
    return value && value.expiresAt > Date.now() ? value : undefined;
  }

  function reviewedProfile(scope, id, revision) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw fault("environment_profile_unavailable");
    return runtime().store.get(scope, id, revision);
  }

  function profileWithEvidence(scope, profile) {
    const data = live(scope, profile);
    return data ? { ...profile, verifiedNow: true, verifiedUntil: data.expiresAt } : profile;
  }

  function observe(scope, profile, observation) {
    const value = runtime().store.observation(scope, profile.id, profile.revision, observation);
    try { notify({ scope, id: profile.id }); } catch { /* The observation is already durable. */ }
    return profileWithEvidence(scope, value);
  }

  async function withGrant(record, scope, profile, action, outerSignal, operation) {
    const key = physical(scope);
    if (grants.has(key)) throw fault("environment_busy");
    const controller = new AbortController();
    const grant = { id: randomUUID(), record, scope, profile, action, controller,
      signal: outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal,
      config: profile.kind === "local" ? undefined : runtime().store.config(scope, profile.id, profile.revision), async current() {
        if ((await scoped(record)).key !== scope.key) throw fault("environment_scope_unavailable");
      },
    };
    grants.set(key, grant);
    remoteGrants.set(grant.id, grant);
    try { await grant.current(); grant.signal.throwIfAborted(); return await operation(grant.signal); }
    finally { grants.delete(key); remoteGrants.delete(grant.id); }
  }

  async function routeView(_record, scope, _input, current) {
    const { service, store } = runtime();
    const capabilities = await service.capabilities(scope);
    const selected = store.selected(scope);
    const profiles = store.list(scope).map((item) => profileWithEvidence(scope, item));
    await current();
    return { capabilities, profiles, selection: { id: selected, verified: selected === "local" ? capabilities.local.verified :
      profiles.some((item) => item.id === selected && item.verifiedNow) }, remoteScopeSupported: typeof resolveRemoteScope === "function",
      nonLocalExecution };
  }

  async function verify(record, scope, input, current, mode) {
    const { id, revision, consent } = fields(input, mode === "config" ? ["id", "revision"] : ["id", "revision", "consent"]);
    const { service, store } = runtime();
    const profile = reviewedProfile(scope, id, revision);
    if ((mode === "config" && profile.kind !== "ssh") || (mode === "native" && consent !== PROBE_CONSENT[profile.kind])) {
      throw fault("environment_authorization_required");
    }
    if (mode === "native") evidence.delete(viewKey(scope, profile));
    try {
      let result;
      if (mode === "config") {
        result = await service.ssh.verifyLocalConfig(store.config(scope, id, revision));
      } else {
        if (profile.kind === "ssh" && !resolveRemoteScope) throw fault("environment_ssh_remote_scope_required");
        result = await withGrant(record, scope, profile, "probe", undefined, (signal) => {
          if (profile.kind === "wsl") return service.wsl.verify({ scope, distribution: profile.summary.distribution, signal });
          if (profile.kind === "container") return service.container.verify({ scope, profileId: id, signal });
          return service.ssh.verifyRemote({ scope, profileId: id, signal });
        });
      }
      await current();
      if (result.verified === true) {
        const now = Date.now();
        for (const [key, prior] of evidence) if (prior.expiresAt <= now) evidence.delete(key);
        evidence.set(viewKey(scope, profile), { expiresAt: now + LIVE_EVIDENCE_MS });
      }
      return observe(scope, profile, { state: result.state, at: Date.now(), backend: result.backend, networking: result.networking });
    } catch (error) {
      await current();
      return observe(scope, profile, { state: "failed", at: Date.now(), reason: diagnostic(error) });
    }
  }

  const routes = {
    view: (record, scope, input, current) => {
      if (input !== undefined) throw fault("environment_request_invalid");
      return routeView(record, scope, input, current);
    },
    async save(_record, scope, input, current) {
      const profile = profileInput(input);
      await current();
      return runtime().store.save(scope, profile);
    },
    "verify-config": (...args) => verify(...args, "config"),
    verify: (...args) => verify(...args, "native"),
    async activate(_record, scope, input, current) {
      const { id, revision } = fields(input, ["id", "revision"]);
      const { service, store } = runtime();
      if (id === "local") {
        if (!(await service.local.capabilities(scope)).verified) throw fault("environment_native_probe_required");
      } else if (!nonLocalExecution) {
        // Probes stay available, but no surface may select a target whose
        // shell operations are not yet routed through runSelected().
        throw fault("environment_route_unavailable");
      } else if (!live(scope, reviewedProfile(scope, id, revision))) throw fault("environment_native_probe_required");
      await current();
      if (grants.has(physical(scope))) throw fault("environment_busy");
      store.select(scope, id);
      return { id, verified: true };
    },
  };

  for (const [name, operation] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, (event, input) => track(async () => {
      try {
        const record = recordForEvent(event);
        const scope = await scoped(record);
        return await operation(record, scope, input, async () => {
          if ((await scoped(record)).key !== scope.key) throw fault("environment_scope_unavailable");
        });
      } catch (error) { throw fault(diagnostic(error)); }
    }));
  }

  async function runSelected(record, { script, signal, timeoutMs } = {}) {
    const scope = await scoped(record);
    const { service, store } = runtime();
    const selected = store.selected(scope);
    if (selected === "local") return withGrant(record, scope, { id: "local", kind: "local", revision: 0 }, "run", signal,
      (bounded) => service.local.run(scope, { script, signal: bounded, timeoutMs }));
    const profile = store.get(scope, selected);
    if (!live(scope, profile)) throw fault("environment_native_probe_required");
    return withGrant(record, scope, profile, "run", signal, (bounded) => {
      const input = { scope, script, timeoutMs, signal: bounded };
      if (profile.kind === "wsl") return service.wsl.run({ ...input, distribution: profile.summary.distribution });
      if (profile.kind === "container") return service.container.run({ ...input, profileId: profile.id });
      return service.ssh.run({ ...input, profileId: profile.id });
    });
  }

  return Object.freeze({
    runSelected: (...args) => track(() => runSelected(...args)),
    cancelScope(input) { grants.get(physical(input))?.controller.abort(); },
    async dispose() {
      disposed = true;
      for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name);
      for (const { controller } of grants.values()) controller.abort();
      await Promise.allSettled(pending);
    },
  });
}

module.exports = { registerEnvironmentIpc };
