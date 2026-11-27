"use strict";

const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { authorizeScope } = require("../artifacts/store.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { createBrowserRoleTransport, timeout } = require("./role-transport.cjs");
const { artifactId, inputObject, safeDiagnosticText } = require("./policy.cjs");

const TERMINAL = new Set(["finished", "failed", "cancelled"]);
const MAX_STATUS = 32;
const MAX_INSTRUCTIONS_BYTES = 2400;

function status(slot) {
  return {
    id: slot.run.id, phase: slot.phase, origin: slot.run.origin, startPath: slot.run.startPath, selection: { ...slot.selection },
    expiresAt: slot.run.expiresAt, ...(slot.readiness ? {
      workerSessionId: slot.sessionId, tools: [...slot.readiness.tools], systemPromptBytes: slot.readiness.systemPromptBytes,
      seededMessages: slot.readiness.seededMessages,
    } : {}),
    ...(slot.issue ? { issue: slot.issue } : {}), ...(slot.report ? { report: { ...slot.report } } : {}),
  };
}

function instructionsFor(value) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed() || Buffer.byteLength(value, "utf8") > MAX_INSTRUCTIONS_BYTES ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || safeDiagnosticText(value, MAX_INSTRUCTIONS_BYTES).includes("[redacted]")) {
    throw new Error("browser_role_invalid_instructions");
  }
  return value.trim();
}

function safeIssue(error) {
  const message = error?.message;
  if (message === "scope_changed" || message === "verification_unavailable") return "browser_role_scope_changed";
  return /^browser_role_[a-z_]{1,55}$/.test(message ?? "") ? message : "browser_role_failed";
}

function equalModel(actual, expected) {
  return actual?.provider === expected.provider && actual.modelId === expected.modelId && actual.thinkingLevel === expected.thinkingLevel &&
    actual.api === expected.api && actual.baseUrl === expected.baseUrl;
}

class BrowserVerificationRole {
  constructor({ verifier, resolveConfiguredModel, notify = () => {}, ...runtime }) {
    if (!verifier || typeof resolveConfiguredModel !== "function") throw new Error("Browser role requires verification and a configured model registry.");
    this.verifier = verifier;
    this.openTransport = createBrowserRoleTransport(runtime);
    this.resolveConfiguredModel = resolveConfiguredModel;
    this.notify = notify;
    this.slots = new Map();
    this.pending = new Set();
  }

  async expected(scope, selection) {
    if (!validSelection(selection)) throw new Error("browser_role_model_unavailable");
    const registered = await this.resolveConfiguredModel(scope, selection);
    if (!registered || registered.provider !== selection.provider || registered.id !== selection.modelId ||
      typeof registered.api !== "string" || typeof registered.baseUrl !== "string" || !registered.api || !registered.baseUrl) {
      throw new Error("browser_role_model_unavailable");
    }
    return { ...selection, api: registered.api, baseUrl: registered.baseUrl };
  }

  publish(slot) {
    const view = status(slot);
    try { this.notify(slot.scope, view); } catch { /* Status delivery cannot affect the native role. */ }
    return view;
  }

  remember(slot) {
    this.slots.set(slot.run.id, slot);
    if (this.slots.size <= MAX_STATUS) return;
    const oldest = [...this.slots.values()].find((item) => TERMINAL.has(item.phase));
    if (oldest) this.slots.delete(oldest.run.id);
  }

  find(id, scope) {
    const slot = this.slots.get(artifactId(id));
    if (typeof scope?.root !== "string" || !path.isAbsolute(scope.root) || !slot || slot.scope.key !== pathKey(scope.root) ||
      slot.scope.sessionId !== scope.sessionId || (slot.scope.taskId ?? "") !== (scope.taskId ?? "")) {
      throw new Error("browser_role_unavailable");
    }
    return slot;
  }

  async prepare(input) {
    inputObject(input, ["scope", "url", "viewport", "selection", "instructions"]);
    inputObject(input.selection, ["provider", "modelId", "thinkingLevel"]);
    if (this.closed || this.pending.size >= 3) throw new Error("browser_role_unavailable");
    const instructions = instructionsFor(input.instructions);
    const controller = new AbortController();
    this.pending.add(controller);
    let slot;
    try {
      const { root, key, sessionId, taskId } = await authorizeScope(input.scope);
      const scope = Object.freeze({ root, key, sessionId, ...(taskId ? { taskId } : {}) });
      const selection = Object.freeze({ ...input.selection });
      const expected = await this.expected(scope, selection);
      controller.signal.throwIfAborted();
      const run = await this.verifier.begin({ scope, url: input.url, viewport: input.viewport });
      if (run.cancelled) return run;
      slot = { run, scope, selection, expected, instructions, controller, sessionId: randomUUID(), phase: "preparing" };
      this.remember(slot);
      controller.signal.throwIfAborted();
      this.publish(slot);
      const environment = await this.verifier.attachWorker(run.id, scope, slot.sessionId);
      const transport = await this.openTransport({ scope, expected, sessionId: slot.sessionId, environment }, controller.signal);
      if (controller.signal.aborted) {
        await transport.stop().catch(() => {});
        controller.signal.throwIfAborted();
      }
      slot.transport = transport;
      await this.verifier.assertBound(run.id, scope);
      controller.signal.throwIfAborted();
      slot.readiness = slot.transport.readiness;
      slot.unsubscribe = slot.transport.subscribe((event) => {
        if (event.type === "worker_exit" && !slot.finalizing && !TERMINAL.has(slot.phase)) {
          void this.stopSlot(slot, "failed", "browser_role_worker_exit").catch(() => {});
        }
      });
      slot.monitor = setInterval(() => this.monitor(slot), 750);
      slot.monitor.unref();
      slot.phase = "prepared";
      return this.publish(slot);
    } catch (error) {
      if (slot) {
        await this.stopSlot(slot, controller.signal.aborted ? "cancelled" : "failed", safeIssue(error)).catch(() => {});
      }
      throw new Error(safeIssue(error));
    } finally { this.pending.delete(controller); }
  }

  monitor(slot) {
    if (slot.checking || slot.finalizing || TERMINAL.has(slot.phase)) return;
    slot.checking = true;
    void this.verifier.assertBound(slot.run.id, slot.scope).catch(() =>
      this.stopSlot(slot, "cancelled", "browser_role_scope_changed")).catch(() => {}).finally(() => {
      slot.checking = false;
    });
  }

  status(id, scope) { return status(this.find(id, scope)); }

  start(id, scope) {
    const slot = this.find(id, scope);
    if (this.closed || slot.phase !== "prepared" || slot.finalizing) throw new Error("browser_role_unavailable");
    slot.phase = "starting";
    this.publish(slot);
    return this.dispatch(slot);
  }

  async dispatch(slot) {
    const { run, scope, transport, controller } = slot;
    const signal = controller.signal;
    const settled = Promise.withResolvers();
    settled.promise.catch(() => {});
    let started = false;
    let failed = false;
    const unsubscribe = transport.subscribe((event) => {
      if (event.type === "agent_start") started = true;
      if (event.type === "agent_end") failed = event.failed;
      if (event.type === "agent_settled" && started) settled.resolve();
      if (event.type === "worker_exit") settled.reject(new Error("browser_role_worker_exit"));
    });
    const cancelWait = () => settled.reject(new Error("browser_role_cancelled"));
    signal.addEventListener("abort", cancelWait, { once: true });
    try {
      signal.throwIfAborted();
      const current = await this.expected(scope, slot.selection);
      if (!equalModel(current, slot.expected)) throw new Error("browser_role_model_changed");
      const state = await transport.command({ type: "get_state" });
      if (state.sessionId !== slot.sessionId || state.sessionFile || state.messageCount !== 0 || state.isStreaming || state.isCompacting ||
        !equalModel({ provider: state.model?.provider, modelId: state.model?.id, api: state.model?.api, baseUrl: state.model?.baseUrl,
          thinkingLevel: state.thinkingLevel }, slot.expected)) throw new Error("browser_role_scope_invalid");
      await this.verifier.assertBound(run.id, scope);
      signal.throwIfAborted();
      const maximum = Math.min(120_000, run.expiresAt - Date.now());
      if (slot.phase !== "starting" || maximum <= 0) throw new Error("browser_role_scope_changed");
      slot.phase = "running";
      // The authorized Start reaches the actual pipe synchronously after the last scope and cancellation check.
      const sent = transport.command({ type: "prompt", message: slot.instructions }, maximum);
      this.publish(slot);
      await timeout(Promise.all([sent, settled.promise]), maximum, "browser_role_run_timeout");
      signal.throwIfAborted();
      slot.report = await this.verifier.finish(run.id, scope);
      signal.throwIfAborted();
      return this.stopSlot(slot, failed ? "failed" : "finished", failed ? "browser_role_native_failure" : undefined);
    } catch (error) {
      if (signal.aborted && slot.finalizing) return slot.finalizing;
      return this.stopSlot(slot, "failed", safeIssue(error));
    } finally {
      signal.removeEventListener("abort", cancelWait);
      unsubscribe();
    }
  }

  stopSlot(slot, phase, issue) {
    if (slot.finalizing) return slot.finalizing;
    if (TERMINAL.has(slot.phase)) return Promise.resolve(status(slot));
    slot.controller.abort();
    clearInterval(slot.monitor);
    slot.unsubscribe?.();
    slot.finalizing = (async () => {
      const evidence = slot.report ? Promise.resolve(slot.report) : this.verifier.cancel(slot.run.id, slot.scope);
      const stop = (async () => {
        if (!slot.transport) return;
        if (slot.phase === "running" && !slot.report) await slot.transport.command({ type: "abort" }, 1800).catch(() => {});
        await slot.transport.stop();
      })();
      const [saved, stopped] = await Promise.allSettled([evidence, stop]);
      if (saved.status === "fulfilled") slot.report = saved.value;
      slot.issue = saved.status === "rejected" || stopped.status === "rejected" ? "browser_role_cleanup_failed" : issue;
      slot.phase = slot.issue === "browser_role_cleanup_failed" ? "failed" : phase;
      slot.instructions = undefined;
      slot.expected = undefined;
      slot.transport = undefined;
      return this.publish(slot);
    })();
    return slot.finalizing;
  }

  cancel(id, scope) { return this.stopSlot(this.find(id, scope), "cancelled"); }

  async dispose() {
    this.closed = true;
    for (const controller of this.pending) controller.abort();
    await Promise.allSettled([...this.slots.values()].map((slot) => this.stopSlot(slot, "cancelled")));
  }
}

function createBrowserVerificationRole(options) { return new BrowserVerificationRole(options); }
module.exports = { createBrowserVerificationRole };
