"use strict";

const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { authorizeScope } = require("../artifacts/store.cjs");
const { openWorkerEndpoint, startWorkerEndpoint, connectVerifier } = require("../browser-verifier/transport.cjs");
const { WebIssue, object } = require("./policy.cjs");

const MAX_ENDPOINTS = 12;
const MODES = new Set(["search", "fetch"]);

function scopeView({ root, sessionId, taskId }) {
  return { root, sessionId, ...(taskId ? { taskId } : {}) };
}

function toolEnvironment(wire, modes, foreground = false) {
  const raw = wire.environment;
  return Object.freeze({ BEICHEN_WEB_TOOLS_PIPE: raw.BEICHEN_BROWSER_VERIFIER_PIPE,
    BEICHEN_WEB_TOOLS_PROOF: raw.BEICHEN_BROWSER_VERIFIER_PROOF, BEICHEN_WEB_TOOLS_SESSION: raw.BEICHEN_BROWSER_VERIFIER_SESSION,
    BEICHEN_WEB_TOOLS_CWD: raw.BEICHEN_BROWSER_VERIFIER_CWD, BEICHEN_WEB_TOOLS_MODES: modes.join(","),
    ...(foreground ? { BEICHEN_WEB_TOOLS_BINDING: "foreground" } : {}) });
}

function createWebToolsNativeHost(service) {
  const bindings = new Set();
  let pending = 0;
  let disposed = false;
  return {
    async attach(scope, { workerSessionId } = {}) {
      if (disposed || bindings.size + pending >= MAX_ENDPOINTS) throw new Error("web_tools_unavailable");
      pending++;
      let wire;
      try {
        const bound = scopeView(await authorizeScope(scope));
        const capability = await service.getCapabilities(bound);
        const motives = [capability.search ? "search" : "", capability.fetch.length ? "fetch" : ""].filter(Boolean);
        if (!motives.length) return { environment: {}, close() {} };
        let active;
        wire = await openWorkerEndpoint({
          sessionId: workerSessionId ?? bound.sessionId, cwd: bound.root,
          async invoke(request) {
            try { object(request, ["type", "input"]); }
            catch { return { ok: false, issue: "invalid_input" }; }
            if (!motives.includes(request.type)) return { ok: false, issue: "not_configured" };
            const controller = new AbortController();
            active = controller;
            try { return await service[request.type](bound, request.input, { signal: controller.signal }); }
            finally { if (active === controller) active = undefined; }
          },
          onInterrupted() { active?.abort(new WebIssue("cancelled")); },
        });
        const confirmed = await service.getCapabilities(bound);
        if (disposed || JSON.stringify(confirmed) !== JSON.stringify(capability)) throw new Error("web_tools_unavailable");
        const binding = {
          environment: toolEnvironment(wire, motives),
          close() {
            if (!bindings.delete(binding)) return;
            active?.abort(new WebIssue("cancelled"));
            wire.close();
          },
        };
        bindings.add(binding);
        return binding;
      } catch (error) {
        wire?.close();
        throw error;
      } finally { pending--; }
    },
    bindForeground({ cwd, resolveScope }) {
      const { pathsEqual } = require("../runtime-utils.cjs");
      const { validSessionId } = require("../workbench/sessions.cjs");
      if (disposed || bindings.size + pending >= MAX_ENDPOINTS || typeof resolveScope !== "function" || !path.isAbsolute(cwd)) {
        throw new Error("web_tools_unavailable");
      }
      let active;
      const stop = () => active?.abort(new WebIssue("cancelled"));
      const wire = startWorkerEndpoint({ sessionId: randomUUID(), cwd,
        async invoke(request) {
          try { object(request, ["type", "input", "cwd", "sessionId"]); }
          catch { return { ok: false, issue: "invalid_input" }; }
          if (!MODES.has(request.type) || !validSessionId(request.sessionId) || request.cwd?.length > 4096 ||
            typeof request.cwd !== "string" || !path.isAbsolute(request.cwd) || !pathsEqual(cwd, request.cwd)) {
            return { ok: false, issue: "scope_changed" };
          }
          const controller = new AbortController();
          active = controller;
          try {
            const bound = await resolveScope(request);
            if (disposed || controller.signal.aborted || bound?.scope.sessionId !== request.sessionId ||
              !pathsEqual(bound?.scope.root, cwd) || !await bound.isCurrent()) return { ok: false, issue: "scope_changed" };
            return await service[request.type](bound.scope, request.input, { signal: controller.signal, scopeCurrent: bound.isCurrent });
          } catch { return { ok: false, issue: controller.signal.aborted ? "cancelled" : "scope_changed" }; }
          finally { if (active === controller) active = undefined; }
        },
        onInterrupted: stop,
      });
      const binding = {
        environment: toolEnvironment(wire, [...MODES], true),
        ready: wire.ready,
        cancelCurrent: stop,
        close() {
          if (!bindings.delete(binding)) return;
          stop();
          wire.close();
        },
      };
      bindings.add(binding);
      wire.ready.catch(() => binding.close());
      return binding;
    },
    dispose() {
      disposed = true;
      for (const binding of bindings) binding.close();
    },
  };
}

function connectWebTools(environment) {
  const configured = environment.BEICHEN_WEB_TOOLS_MODES;
  const modes = typeof configured === "string" && configured.length < 20 ? configured.split(",") : [];
  if (!modes.length || modes.some((item) => !MODES.has(item))) return undefined;
  const wire = connectVerifier({
    BEICHEN_BROWSER_VERIFIER_PIPE: environment.BEICHEN_WEB_TOOLS_PIPE,
    BEICHEN_BROWSER_VERIFIER_PROOF: environment.BEICHEN_WEB_TOOLS_PROOF,
    BEICHEN_BROWSER_VERIFIER_SESSION: environment.BEICHEN_WEB_TOOLS_SESSION,
    BEICHEN_BROWSER_VERIFIER_CWD: environment.BEICHEN_WEB_TOOLS_CWD,
  });
  if (!wire) return undefined;
  const foreground = environment.BEICHEN_WEB_TOOLS_BINDING === "foreground";
  return { modes: new Set(modes), sessionId: wire.sessionId, cwd: wire.cwd, foreground, async invoke(type, input, signal, scope) {
    if (!modes.includes(type)) return { ok: false, issue: "not_configured" };
    try {
      return await wire.invoke({ type, input, ...(foreground ? { sessionId: scope?.sessionId, cwd: scope?.cwd } : {}) }, signal);
    }
    catch { return { ok: false, issue: signal?.aborted ? "cancelled" : "scope_changed" }; }
  } };
}

module.exports = { createWebToolsNativeHost, connectWebTools };
