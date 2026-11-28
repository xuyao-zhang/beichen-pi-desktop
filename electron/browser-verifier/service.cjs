"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { authorizeScope } = require("../artifacts/store.cjs");
const { BrowserRun, screenshotMetadata, MAX_SCREENSHOT_BYTES } = require("../browser/browser-run.cjs");
const { BrowserArtifactStore } = require("../browser/browser-artifacts.cjs");
const { validSessionId } = require("../workbench/sessions.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { DEFAULT_VIEWPORT, MAX_ACTIONS, RUN_MS, artifactId, inputObject, originRequest, publicStep, verifyAction, viewport } = require("./policy.cjs");
const { ACTION_FAILURES, FORMAT, observedPath, performAction, setViewport } = require("./actions.cjs");
const { openWorkerEndpoint } = require("./transport.cjs");

const MAX_ACTIVE = 3;
const MAX_COMPLETED = 48;
const AUTHORITY_MS = 2500;
const DISABLE_PEER_CONNECTIONS = [
  "for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) {",
  "  Object.defineProperty(globalThis, name, {value: undefined, writable: false, configurable: false});",
  "}",
].join("\n");

function sameScope(left, right) {
  return left.key === right.key && left.sessionId === right.sessionId && left.taskId === right.taskId;
}

function reportMetadata(record) {
  const { id, runId, origin, startPath, result, stepCount, completedSteps, durationMs, createdAt, diagnostics } = record;
  return { id, runId, origin, startPath, result, stepCount, completedSteps, durationMs, createdAt,
    ...(diagnostics ? { diagnostics: { consoleErrors: diagnostics.consoleErrors, networkFailures: diagnostics.networkFailures } } : {}) };
}

// r3-missions: the page errors a run observed (console errors and failed
// approved-origin requests, favicon probe excluded), deduplicated and bounded.
const MAX_LISTED = 20;
function failureList(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const key = [row.kind, row.status ?? "", row.url, row.message].join("\0");
    const entry = grouped.get(key);
    if (entry) entry.count++;
    else grouped.set(key, { message: row.message, url: row.url, ...(row.status ? { status: row.status } : {}), count: 1, at: row.at });
  }
  return [...grouped.values()].slice(0, MAX_LISTED);
}

function pageDiagnostics(browser) {
  const failing = browser.diagnostics.filter((row) => row.fails);
  return {
    consoleErrors: browser.failures?.console ?? 0,
    networkFailures: browser.failures?.network ?? 0,
    console: failureList(failing.filter((row) => row.kind !== "network")),
    network: failureList(failing.filter((row) => row.kind === "network")),
    blocked: browser.diagnostics.filter((row) => row.kind === "blocked").length,
  };
}

function newErrors(browser, after) {
  const rows = browser.diagnostics.filter((row) => row.fails && row.id > after);
  if (!rows.length) return undefined;
  return { console: rows.filter((row) => row.kind !== "network").length, network: rows.filter((row) => row.kind === "network").length,
    items: rows.slice(0, 5).map(({ kind, message, url, status }) => ({ kind: kind === "network" ? "network" : "console", message, url, ...(status ? { status } : {}) })) };
}

class BrowserVerifier {
  constructor({ BaseWindow, WebContentsView, nativeImage, stateDirectory, confirmOrigin, assertScope }) {
    if (!path.isAbsolute(stateDirectory) || typeof confirmOrigin !== "function" || typeof assertScope !== "function") {
      throw new Error("Browser verification needs a state directory, approval callback and current scope authority.");
    }
    this.BaseWindow = BaseWindow;
    this.VerificationView = class {
      constructor(options) {
        return new WebContentsView({ ...options, webPreferences: { ...options.webPreferences, offscreen: true } });
      }
    };
    this.nativeImage = nativeImage;
    this.stateDirectory = path.join(stateDirectory, "verifier");
    this.confirmOrigin = confirmOrigin;
    this.assertScope = assertScope;
    this.runs = new Map();
    this.completed = new Map();
    this.initializing = new Set();
    this.starting = 0;
  }

  async authorize(scope) {
    let timer;
    try {
      const { root, sessionId, taskId } = scope;
      const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(false), AUTHORITY_MS); });
      const authorized = this.assertScope({ root, sessionId, ...(taskId ? { taskId } : {}) });
      if (await Promise.race([authorized, expired]) === true) return;
    } catch { /* A failed scope resolver denies browser work. */ }
    finally { clearTimeout(timer); }
    throw new Error("scope_changed");
  }

  store(scope) {
    return new BrowserArtifactStore(this.stateDirectory, scope.root, scope);
  }

  async readArtifact(scope, id, kind) {
    let record;
    try { record = await this.store(scope).read(artifactId(id)); }
    catch { throw new Error("verification_unavailable"); }
    if (record.format !== FORMAT || record.kind !== kind || record.authority?.sessionId !== scope.sessionId ||
      (record.authority?.taskId ?? "") !== scope.taskId) throw new Error("verification_unavailable");
    return record;
  }

  async begin(raw) {
    inputObject(raw, ["scope", "url", "viewport"]);
    const selection = originRequest(raw.url);
    const view = raw.viewport === undefined ? { ...DEFAULT_VIEWPORT } : viewport(raw.viewport);
    if (this.closed || this.starting + this.runs.size >= MAX_ACTIVE) throw new Error("verification_capacity");
    this.starting++;
    let entry;
    let owner;
    try {
      const scope = await authorizeScope(raw.scope);
      await this.authorize(scope);
      const approval = { scope: { root: scope.root, sessionId: scope.sessionId, ...(scope.taskId ? { taskId: scope.taskId } : {}) },
        origin: selection.origin, startPath: selection.path };
      if (await this.confirmOrigin(approval) !== true) return { cancelled: true };
      await this.authorize(scope);
      if (this.closed) throw new Error("verification_unavailable");
      owner = new this.BaseWindow({ show: false, width: view.width, height: view.height, skipTaskbar: true });
      const store = this.store(scope);
      const browser = new BrowserRun({ WebContentsView: this.VerificationView, owner, nativeImage: this.nativeImage,
        url: selection.href, store, notify() {} });
      const now = Date.now();
      entry = { browser, owner, store, scope, viewport: view, startPath: selection.path, startedTick: performance.now(), expiresAt: now + RUN_MS,
        navigation: 0, targets: new Map(), captures: 0, steps: [], results: [], controller: new AbortController(),
        authorize: () => this.authorize(scope),
        readCapture: async (id) => {
          try {
            const { screenshot, origin } = await this.readScreenshot(approval.scope, id);
            return { ...screenshot, origin };
          }
          catch { throw new Error("baseline_unavailable"); }
        } };
      this.initializing.add(entry);
      browser.webContents.on("login", (event, _details, _authInfo, callback) => { event.preventDefault(); callback(); });
      browser.webContents.on("did-start-navigation", (event) => {
        if (!event.isMainFrame) return;
        entry.navigation++;
        if (!event.isSameDocument) entry.targets.clear();
      });
      browser.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      await browser.start(view, { beforeNavigate: async () => {
        if (this.closed || !browser.recordingAvailable) throw new Error("verification_unavailable");
        await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: DISABLE_PEER_CONNECTIONS });
        await setViewport(entry, view);
        // Prepare trusted input on the blank surface before the approved page is loaded.
        await browser.send("Page.captureScreenshot", { format: "png", fromSurface: true,
          clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } });
        await entry.authorize();
      } });
      await this.authorize(scope);
      if (this.closed || !browser.recordingAvailable || !observedPath(entry)) throw new Error("verification_unavailable");
      await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      browser.webContents.focus();
      await this.authorize(scope);
      if (this.closed) throw new Error("verification_unavailable");
      this.runs.set(browser.id, entry);
      entry.expiry = setTimeout(() => { void this.complete(entry, true).catch(() => {}); },
        Math.max(0, RUN_MS - (performance.now() - entry.startedTick)));
      entry.expiry.unref();
      return { id: browser.id, origin: browser.origin, startPath: entry.startPath, viewport: { ...view }, expiresAt: entry.expiresAt };
    } catch (error) {
      if (entry) this.retire(entry);
      else if (owner && !owner.isDestroyed()) owner.destroy();
      throw error;
    } finally {
      if (entry) this.initializing.delete(entry);
      this.starting--;
    }
  }

  async find(runId, requested) {
    const scope = await authorizeScope(requested);
    const entry = this.runs.get(artifactId(runId));
    if (!entry || !sameScope(entry.scope, scope)) throw new Error("verification_unavailable");
    return entry;
  }

  async perform(runId, scope, raw) {
    const entry = await this.find(runId, scope);
    return this.performBound(entry, raw);
  }

  async assertBound(runId, scope) {
    const entry = await this.find(runId, scope);
    await entry.authorize();
    if (entry.retired || entry.controller.signal.aborted || entry.completion) throw new Error("verification_unavailable");
  }

  async attachWorker(runId, scope, workerSessionId) {
    const entry = await this.find(runId, scope);
    await entry.authorize();
    if (entry.worker || entry.attachingWorker || entry.retired || !validSessionId(workerSessionId) || workerSessionId === entry.scope.sessionId) {
      throw new Error("verification_worker_unavailable");
    }
    entry.attachingWorker = true;
    let worker;
    try {
      worker = await openWorkerEndpoint({
        sessionId: workerSessionId, cwd: entry.scope.root, invoke: (action) => this.performBound(entry, action),
        onInterrupted: () => { void this.complete(entry, true).catch(() => {}); },
      });
      await entry.authorize();
      if (entry.retired) throw new Error("verification_worker_unavailable");
      entry.worker = worker;
      return worker.environment;
    } catch (error) {
      worker?.close();
      throw error;
    } finally { entry.attachingWorker = false; }
  }

  async performBound(entry, raw) {
    if (entry.pending || entry.completion || entry.retired) throw new Error("verification_unavailable");
    if (entry.results.length >= MAX_ACTIONS) throw new Error("action_limit");
    const action = verifyAction(raw, entry.browser.origin);
    const pending = (async () => {
      const index = entry.results.length + 1;
      const at = Date.now();
      const start = performance.now();
      const selected = entry.targets.get(action.target ?? action.condition?.target);
      const target = selected ? { target: selected.target, role: selected.role } : undefined;
      const diagnosticMark = entry.browser.nextDiagnosticId;
      let result;
      try {
        await entry.authorize();
        entry.controller.signal.throwIfAborted();
        result = await performAction(entry, action);
        await entry.authorize();
        entry.controller.signal.throwIfAborted();
      } catch (error) {
        const failure = entry.controller.signal.aborted ? "cancelled" :
          ACTION_FAILURES.has(error?.message) ? error.message : "page_unavailable";
        result = { passed: false, failure };
        if (failure === "scope_changed") {
          entry.cancelled = true;
          this.retire(entry);
        }
      }
      // Page errors that appeared during this step travel with its result.
      const errors = newErrors(entry.browser, diagnosticMark);
      const issued = { index, type: action.type, path: observedPath(entry), elapsedMs: Math.round(performance.now() - start), ...result,
        ...(errors ? { errors } : {}) };
      entry.steps.push({ index, at, action: publicStep(action, target) });
      const { snapshot, errors: _errors, ...receipt } = issued;
      entry.results.push({ ...receipt, ...(snapshot ? { controls: snapshot.controls.length, truncated: snapshot.truncated } : {}),
        ...(errors ? { errors: { console: errors.console, network: errors.network } } : {}) });
      return issued;
    })();
    entry.pending = pending;
    try { return await pending; }
    finally {
      if (entry.pending === pending) entry.pending = undefined;
      if (entry.cancelled && !entry.completion) void this.complete(entry, true).catch(() => {});
    }
  }

  // r3-missions: a step the host could not resolve to a page target (browser_check
  // targets controls by label); it is recorded as failed like any other step.
  async fail(runId, scope, type, failure) {
    const entry = await this.find(runId, scope);
    await entry.authorize();
    if (entry.pending || entry.completion || entry.retired) throw new Error("verification_unavailable");
    if (entry.results.length >= MAX_ACTIONS) throw new Error("action_limit");
    if (!["click", "fill", "select", "key"].includes(type) || !ACTION_FAILURES.has(failure)) throw new Error("invalid_action");
    const index = entry.results.length + 1;
    entry.steps.push({ index, at: Date.now(), action: { type, unresolved: true } });
    const result = { index, type, path: observedPath(entry), elapsedMs: 0, passed: false, failure };
    entry.results.push(result);
    return result;
  }

  retire(entry) {
    if (entry.retired) return;
    entry.retired = true;
    clearTimeout(entry.expiry);
    entry.controller.abort();
    entry.worker?.close();
    entry.targets.clear();
    try { entry.browser.close(); }
    finally { if (!entry.owner.isDestroyed()) entry.owner.destroy(); }
  }

  complete(entry, cancel) {
    if (entry.completion) return entry.completion;
    if (entry.pending && !cancel) throw new Error("verification_busy");
    entry.cancelled ||= cancel;
    const pending = entry.pending;
    this.retire(entry);
    const task = (async () => {
      await pending?.catch(() => undefined);
      // A console error or a failed approved-origin request fails the run even
      // when every step passed (favicon probes and blocked requests excluded).
      const diagnostics = pageDiagnostics(entry.browser);
      const pageFailed = diagnostics.consoleErrors > 0 || diagnostics.networkFailures > 0;
      const result = entry.cancelled ? "cancelled" : entry.results.some((step) => !step.passed) || pageFailed ? "failed" :
        entry.results.some((step) => step.type === "assert") ? "passed" : "unverified";
      const record = await entry.store.write({
        kind: "recording", format: FORMAT, runId: entry.browser.id, origin: entry.browser.origin,
        startPath: entry.startPath, viewport: entry.viewport, result, stepCount: entry.steps.length,
        completedSteps: entry.results.filter((step) => step.passed).length, durationMs: Math.round(performance.now() - entry.startedTick),
        steps: entry.steps, results: entry.results, diagnostics,
      });
      const report = reportMetadata(record);
      this.completed.set(entry.browser.id, { scope: entry.scope, report });
      if (this.completed.size > MAX_COMPLETED) this.completed.delete(this.completed.keys().next().value);
      this.runs.delete(entry.browser.id);
      return report;
    })().catch((error) => { entry.completion = undefined; throw error; });
    entry.completion = task;
    return task;
  }

  async finish(runId, scope) {
    const entry = await this.find(runId, scope);
    await entry.authorize();
    return this.complete(entry, false);
  }

  async cancel(runId, scope) {
    const id = artifactId(runId);
    const entry = this.runs.get(id);
    const known = entry ?? this.completed.get(id);
    if (typeof scope?.root !== "string" || !path.isAbsolute(scope.root) || !known ||
      !sameScope(known.scope, { key: pathKey(scope.root), sessionId: scope.sessionId, taskId: scope.taskId ?? "" })) {
      throw new Error("verification_unavailable");
    }
    return entry ? this.complete(entry, true) : { ...known.report };
  }

  async listVerifications(input) {
    const scope = await authorizeScope(input);
    await this.authorize(scope);
    const recordings = await this.store(scope).list((record) => record.format === FORMAT && record.kind === "recording" &&
      record.authority?.sessionId === scope.sessionId && (record.authority?.taskId ?? "") === scope.taskId);
    await this.authorize(scope);
    return recordings.map(reportMetadata);
  }

  async readVerification(input, id) {
    const scope = await authorizeScope(input);
    await this.authorize(scope);
    const recording = await this.readArtifact(scope, id, "recording");
    if (!Array.isArray(recording.steps) || !Array.isArray(recording.results) || recording.steps.length > MAX_ACTIONS ||
      recording.steps.length !== recording.results.length || recording.stepCount !== recording.steps.length) {
      throw new Error("verification_unavailable");
    }
    await this.authorize(scope);
    return { report: reportMetadata(recording), steps: recording.steps, results: recording.results,
      ...(recording.diagnostics ? { diagnostics: recording.diagnostics } : {}) };
  }

  async readScreenshot(input, id) {
    const scope = await authorizeScope(input);
    await this.authorize(scope);
    const stored = await this.readArtifact(scope, id, "screenshot");
    let recovered;
    try {
      const file = this.store(scope).publicRecord(stored).filePath;
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SCREENSHOT_BYTES) throw new Error("verification_unavailable");
      const png = await fs.readFile(file);
      const checked = screenshotMetadata(this.nativeImage, png);
      if (checked.width !== stored.width || checked.height !== stored.height || checked.pixelSha256 !== stored.pixelSha256) {
        throw new Error("verification_unavailable");
      }
      recovered = { screenshot: { id: stored.id, ...checked }, origin: stored.origin, png };
    } catch { throw new Error("verification_unavailable"); }
    await this.authorize(scope);
    return recovered;
  }

  async dispose() {
    this.closed = true;
    for (const entry of this.initializing) this.retire(entry);
    await Promise.allSettled([...this.runs.values()].map((entry) => this.complete(entry, true)));
  }
}

function createBrowserVerifier(options) { return new BrowserVerifier(options); }
module.exports = { createBrowserVerifier };
