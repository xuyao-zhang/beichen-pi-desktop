"use strict";

const { authorizeScope } = require("../artifacts/store.cjs");
const { openWorkerEndpoint, connectVerifier } = require("../browser-verifier/transport.cjs");
const { WebIssue, object } = require("./policy.cjs");

const MAX_ENDPOINTS = 12;
const MODES = new Set(["search", "fetch"]);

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
        const bound = await authorizeScope(scope);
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
        const raw = wire.environment;
        const binding = {
          environment: Object.freeze({ BEICHEN_WEB_TOOLS_PIPE: raw.BEICHEN_BROWSER_VERIFIER_PIPE,
            BEICHEN_WEB_TOOLS_PROOF: raw.BEICHEN_BROWSER_VERIFIER_PROOF,
            BEICHEN_WEB_TOOLS_SESSION: raw.BEICHEN_BROWSER_VERIFIER_SESSION,
            BEICHEN_WEB_TOOLS_CWD: raw.BEICHEN_BROWSER_VERIFIER_CWD, BEICHEN_WEB_TOOLS_MODES: motives.join(",") }),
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
  return { modes: new Set(modes), sessionId: wire.sessionId, cwd: wire.cwd, async invoke(type, input, signal) {
    if (!modes.includes(type)) return { ok: false, issue: "not_configured" };
    try { return await wire.invoke({ type, input }, signal); }
    catch { return { ok: false, issue: signal?.aborted ? "cancelled" : "scope_changed" }; }
  } };
}

module.exports = { createWebToolsNativeHost, connectWebTools };
