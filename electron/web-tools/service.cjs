"use strict";

const { authorizeScope } = require("../artifacts/store.cjs");
const { WebIssue, fail, normalizePolicy, fetchGrant, fetchInput, searchInput, accessHeader, textEvidence, FETCH_BODY, SEARCH_BODY } = require("./policy.cjs");
const { retrieve, withAbort } = require("./http.cjs");
const { fetchEvidence } = require("./evidence.cjs");
const { searxRequest, searchEvidence } = require("./search.cjs");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const FETCH_MEDIA = ["text/html", "application/xhtml+xml", "text/plain", "text/markdown"];
const SEARCH_MEDIA = ["application/json"];
const MAX_REQUESTS = 4;
const STANDARD_MS = 8500;

function scopeView({ root, sessionId, taskId }) { return { root, sessionId, ...(taskId ? { taskId } : {}) }; }

function sameGrant(left, right) {
  return left.origin === right.origin && left.pathPrefix === right.pathPrefix && left.loopback === right.loopback;
}

function sameSearch(left, right) {
  return left?.provider === right.provider && left.endpoint === right.endpoint && left.loopback === right.loopback &&
    left.credentialId === right.credentialId;
}

function failure(error) {
  const issue = error instanceof WebIssue ? error.issue : "network_failed";
  return { ok: false, issue, ...(error instanceof WebIssue && error.status ? { status: error.status } : {}) };
}

class WebToolsService {
  constructor({ assertScope, readPolicy, readCredential = () => undefined, lookup, deadlineMs = STANDARD_MS, privacyGate }) {
    if (typeof assertScope !== "function" || typeof readPolicy !== "function" || typeof readCredential !== "function" ||
      !Number.isInteger(deadlineMs) || deadlineMs < 200 || deadlineMs > 15_000 || (lookup !== undefined && typeof lookup !== "function")) {
      throw new Error("Web tools need authoritative scope, policy and credential readers.");
    }
    this.assertScope = assertScope;
    this.readPolicy = readPolicy;
    this.readCredential = readCredential;
    this.lookup = lookup;
    this.deadlineMs = deadlineMs;
    this.privacyGate = privacyGate;
    this.active = new Set();
  }

  assertNotAirGapped(action) {
    const gate = this.privacyGate || getActivePrivacyGate();
    if (gate && typeof gate.assertWebToolAllowed === "function") {
      const verdict = gate.assertWebToolAllowed(action);
      if (!verdict.allowed) fail("airgap_blocked");
    }
  }

  async authorize(raw, signal) {
    try { return await withAbort(authorizeScope(raw), signal); }
    catch (error) {
      if (error instanceof WebIssue) throw error;
      fail("scope_changed");
    }
  }

  async policy(scope, signal, current) {
    if (this.closed) fail("cancelled");
    const shared = Object.freeze(scopeView(scope));
    const check = async () => {
      try {
        if (await withAbort(Promise.resolve().then(() => this.assertScope(shared)), signal) !== true ||
          (current && await withAbort(Promise.resolve().then(current), signal) !== true)) fail("scope_changed");
      } catch (error) {
        if (error instanceof WebIssue) throw error;
        fail("scope_changed");
      }
    };
    await check();
    let configured;
    try { configured = await withAbort(Promise.resolve().then(() => this.readPolicy(shared)), signal); }
    catch (error) { if (error instanceof WebIssue) throw error; fail("not_configured"); }
    await check();
    return normalizePolicy(configured);
  }

  async budget(raw, options, operation) {
    if (this.closed) fail("cancelled");
    if (this.active.size >= MAX_REQUESTS) fail("busy");
    const controller = new AbortController();
    const signal = controller.signal;
    this.active.add(controller);
    const cancel = () => controller.abort(new WebIssue("cancelled"));
    const timer = setTimeout(() => controller.abort(new WebIssue("timed_out")), this.deadlineMs);
    options?.signal?.addEventListener("abort", cancel, { once: true });
    if (options?.signal?.aborted) cancel();
    try {
      const scope = await this.authorize(raw, signal);
      return await operation(scope, signal, () => this.policy(scope, signal, options?.scopeCurrent));
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", cancel);
      this.active.delete(controller);
    }
  }

  getCapabilities(scope, options) {
    return this.budget(scope, options, async (_bound, _signal, loadPolicy) => {
      const gate = this.privacyGate || getActivePrivacyGate();
      if (gate && typeof gate.isAirGapped === "function" && gate.isAirGapped()) {
        return { fetch: [] };
      }
      const { fetch, search } = await loadPolicy();
      return { fetch: fetch.map(({ origin, pathPrefix }) => ({ origin, pathPrefix })),
        ...(search ? { search: { provider: search.provider, origin: search.origin } } : {}) };
    });
  }

  fetch(rawScope, input, options) {
    return this.budget(rawScope, options, async (_scope, signal, loadPolicy) => {
      this.assertNotAirGapped("web_fetch");
      const { url, maxCharacters } = fetchInput(input);
      const policy = await loadPolicy();
      const grant = fetchGrant(url, policy.fetch);
      const response = await retrieve(url, { grant, maximum: FETCH_BODY, accepts: FETCH_MEDIA, allowRedirect: true,
        signal, resolve: this.lookup, verify: async () => {
          this.assertNotAirGapped("web_fetch");
          const live = await loadPolicy();
          if (!live.fetch.some((item) => sameGrant(item, grant))) fail("scope_changed");
        } });
      return fetchEvidence(response, url, maxCharacters);
    }).catch(failure);
  }

  search(rawScope, input, options) {
    return this.budget(rawScope, options, async (scope, signal, loadPolicy) => {
      this.assertNotAirGapped("web_search");
      const query = searchInput(input);
      const provider = (await loadPolicy()).search;
      if (!provider) fail("not_configured");
      let authorization;
      if (provider.credentialId) {
        try {
          authorization = accessHeader(await withAbort(Promise.resolve().then(() =>
            this.readCredential(scopeView(scope), provider.credentialId, provider.origin)), signal));
        } catch (error) {
          if (error instanceof WebIssue) throw error;
          fail("credential_unavailable");
        }
      }
      if (authorization && textEvidence(query.query, authorization) !== query.query) fail("invalid_input");
      const url = searxRequest(provider, query);
      const response = await retrieve(url, { grant: { origin: provider.origin, loopback: provider.loopback }, authorization,
        maximum: SEARCH_BODY, accepts: SEARCH_MEDIA, allowRedirect: false, signal, resolve: this.lookup,
        verify: async () => {
          this.assertNotAirGapped("web_search");
          const live = await loadPolicy();
          if (!sameSearch(live.search, provider)) fail("scope_changed");
        } });
      return searchEvidence(response.body, query.limit, authorization);
    }).catch(failure);
  }

  dispose() {
    this.closed = true;
    for (const controller of this.active) controller.abort(new WebIssue("cancelled"));
  }
}

function createWebToolsService(options) { return new WebToolsService(options); }
module.exports = { createWebToolsService };
