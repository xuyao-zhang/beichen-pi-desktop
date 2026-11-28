"use strict";

const { BrowserArtifactStore } = require("./browser-artifacts.cjs");
const { BrowserRun } = require("./browser-run.cjs");
const { parseLoopbackUrl, sanitizeStep, previewViewport, MAX_STEPS, safeDiagnosticText } = require("./browser-policy.cjs");

const REPLAY_LIMIT = 30000;

/** The window gate shared by every Browser preview entry point, including local server discovery. */
function assertPreviewWindow(record) {
  if (!record?.window || record.closed || record.window.isDestroyed() || record.config?.surface !== "codex" ||
    record.config.routeTier !== "full" || typeof record.config.cwd !== "string") {
    throw new Error("Browser preview requires a full Code workspace.");
  }
}

class BrowserPreviewService {
  constructor({ WebContentsView, nativeImage, getStateDirectory, notify, getArtifactScope, isCurrentSession = () => true }) {
    this.WebContentsView = WebContentsView;
    this.nativeImage = nativeImage;
    this.getStateDirectory = getStateDirectory;
    this.notify = notify;
    this.getArtifactScope = getArtifactScope;
    this.isCurrentSession = isCurrentSession;
    this.previews = new Map();
    this.closingListeners = new WeakSet();
  }

  assertWindow(record) {
    assertPreviewWindow(record);
  }

  storeFor(record, scope) {
    this.assertWindow(record);
    return new BrowserArtifactStore(this.getStateDirectory(), scope?.root ?? record.config.cwd, scope);
  }

  current(record) {
    try {
      this.assertWindow(record);
    } catch (error) {
      this.close(record);
      throw error;
    }
    const entry = this.previews.get(record);
    if (entry && (entry.cwd !== record.config.cwd || (entry.run.store.authority &&
      !this.isCurrentSession(record, entry.run.store.authority.sessionId)))) {
      this.close(record);
      return null;
    }
    return entry?.run ?? null;
  }

  requireRun(record) {
    const run = this.current(record);
    if (!run) throw new Error("Open an approved loopback preview first.");
    return run;
  }

  get(record) {
    return this.current(record)?.snapshot() ?? null;
  }

  prepare(record, url, scope) {
    const owner = record.window;
    if (!this.closingListeners.has(record)) {
      this.closingListeners.add(record);
      owner.once("closed", () => this.close(record));
    }
    const cwd = record.config.cwd;
    const store = this.storeFor(record, scope);
    const run = new BrowserRun({
      WebContentsView: this.WebContentsView, nativeImage: this.nativeImage, owner, url, store,
      notify: () => { if (!owner.isDestroyed()) this.notify(record); },
    });
    this.close(record);
    this.previews.set(record, { run, cwd });
    this.notify(record);
    return run;
  }

  async open(record, { url }) {
    this.assertWindow(record);
    const approved = parseLoopbackUrl(url);
    const current = this.current(record);
    if (current?.recording || current?.replay) throw new Error("Finish the current browser operation first.");
    const scope = await this.getArtifactScope?.(record);
    if (this.current(record) !== current) throw new Error("The preview changed while opening.");
    const run = this.prepare(record, approved.href, scope);
    await run.start();
    if (this.current(record) !== run) throw new Error("The preview was replaced.");
    return run.snapshot();
  }

  navigate(record, { url }) {
    const run = this.requireRun(record);
    if (run.replay) throw new Error("The browser is replaying a recording.");
    return run.navigate(url);
  }

  bounds(record, options) {
    this.current(record)?.setBounds(options);
    return true;
  }

  viewport(record, options) {
    const run = this.requireRun(record);
    if (run.replay) throw new Error("The browser is replaying a recording.");
    return run.setViewport(options);
  }

  focus(record) {
    return this.requireRun(record).focus();
  }

  startRecording(record) {
    return this.requireRun(record).startRecording();
  }

  stopRecording(record) {
    return this.requireRun(record).stopRecording();
  }

  capture(record, options) {
    return this.requireRun(record).capture(options.assertOnReplay === true);
  }

  async artifacts(record) {
    this.assertWindow(record);
    return this.storeFor(record, await this.getArtifactScope?.(record)).list();
  }

  async artifact(record, { artifactId }) {
    this.assertWindow(record);
    const store = this.storeFor(record, await this.getArtifactScope?.(record));
    const saved = await store.read(artifactId);
    const origin = parseLoopbackUrl(saved.origin).origin;
    const steps = Array.isArray(saved.steps) ? saved.steps.slice(0, MAX_STEPS)
      .map((step) => sanitizeStep(step, origin))
      .filter(Boolean)
      .map((step) => {
        if (step.type === "input") return { type: step.type, selector: step.selector };
        return step;
      }) : [];
    const results = Array.isArray(saved.results) ? saved.results.slice(0, MAX_STEPS).map((step) => ({
      index: Number.isInteger(step.index) ? step.index : 0,
      type: typeof step.type === "string" ? step.type.slice(0, 20) : "",
      passed: step.passed === true,
      ...(step.failure ? { failure: safeDiagnosticText(step.failure) } : {}),
    })) : [];
    return { artifact: store.publicRecord(saved), steps, results };
  }

  async replay(record, { artifactId }) {
    const previous = this.requireRun(record);
    if (!previous.recordingAvailable || previous.recording || previous.replay) throw new Error("Finish the current browser operation before replay.");
    const recording = await previous.store.read(artifactId);
    if (this.current(record) !== previous || previous.recording || previous.replay) throw new Error("The preview changed before replay.");
    const authorized = parseLoopbackUrl(recording.origin);
    if (recording.kind !== "recording" || authorized.origin !== previous.origin || recording.truncated === true ||
      !Array.isArray(recording.steps) || !recording.steps.length || recording.steps.length > MAX_STEPS) {
      throw new Error("Open the recording’s approved origin and choose a complete recording with actions.");
    }
    const steps = recording.steps.map((step) => sanitizeStep(step, authorized.origin));
    if (steps.some((step) => !step)) throw new Error("The recording contains an invalid browser action.");
    const start = sanitizeStep({ type: "navigate", path: recording.startPath }, authorized.origin);
    if (!start) throw new Error("The recording’s start page is invalid.");
    const viewport = previewViewport(recording.viewport);
    const scope = await this.getArtifactScope?.(record);
    if (this.current(record) !== previous || previous.recording || previous.replay) throw new Error("The preview changed before replay.");
    const bounds = previous.bounds;
    const run = this.prepare(record, new URL(start.path, authorized.origin).href, scope);
    if (bounds) run.setBounds(bounds);
    const controller = new AbortController();
    const replay = { controller, signal: controller.signal, index: 0, total: steps.length };
    run.replay = replay;
    run.changed();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REPLAY_LIMIT);
    const results = [];
    const startedAt = Date.now();
    let result = "passed";
    let failure = "";
    try {
      await run.start(viewport);
      if (!run.recordingAvailable) throw new Error("Browser replay controls could not be started.");
      await run.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      // A current compositor surface is required for trusted inputs in a fresh view.
      await run.screenshot();
      run.webContents.focus();
      for (const [index, step] of steps.entries()) {
        replay.signal.throwIfAborted();
        if (this.current(record) !== run) throw new Error("The preview was replaced during replay.");
        replay.index = index + 1;
        run.changed();
        await run.playStep(step, replay.signal);
        results.push({ index: index + 1, type: step.type, passed: true });
      }
    } catch (error) {
      result = replay.signal.aborted && !timedOut ? "cancelled" : "failed";
      failure = timedOut ? "Browser replay reached its time limit." : safeDiagnosticText(error.message);
      const step = steps[replay.index - 1];
      if (step && results.length < replay.index) results.push({ index: replay.index, type: step.type, passed: false, failure });
    } finally {
      clearTimeout(timer);
      run.replay = null;
      run.changed();
    }
    const saved = await run.store.write({
      kind: "verification", runId: run.id, previousRunId: recording.runId, origin: run.origin,
      recordingId: recording.id, result, failure, stepCount: steps.length, completedSteps: results.filter((item) => item.passed).length,
      durationMs: Date.now() - startedAt, results,
    });
    if (!record.window.isDestroyed()) this.notify(record);
    return saved;
  }

  cancelReplay(record) {
    const replay = this.current(record)?.replay;
    if (!replay || replay.signal.aborted) return false;
    replay.controller.abort();
    this.notify(record);
    return true;
  }

  close(record, notify = true) {
    const entry = this.previews.get(record);
    if (!entry) return false;
    this.previews.delete(record);
    entry.run.close();
    if (notify && !record.window.isDestroyed()) this.notify(record);
    return true;
  }

  dispose() {
    for (const record of this.previews.keys()) this.close(record, false);
  }
}

function browserInput(payload) {
  if (payload === undefined) return {};
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid browser preview request.");
  return payload;
}

function registerBrowserPreviewIpc({ ipcMain, recordForEvent, getStateDirectory, getArtifactScope, isCurrentSession }) {
  const { WebContentsView, nativeImage } = require("electron");
  const service = new BrowserPreviewService({
    WebContentsView, nativeImage, getStateDirectory, getArtifactScope, isCurrentSession,
    notify: (record) => record.window.webContents.send("browser:changed"),
  });
  const routes = {
    "open": (record, input) => service.open(record, input),
    "get": (record) => service.get(record),
    "navigate": (record, input) => service.navigate(record, input),
    "bounds": (record, input) => service.bounds(record, input),
    "viewport": (record, input) => service.viewport(record, input),
    "focus": (record) => service.focus(record),
    "record-start": (record) => service.startRecording(record),
    "record-stop": (record) => service.stopRecording(record),
    "capture": (record, input) => service.capture(record, input),
    "replay": (record, input) => service.replay(record, input),
    "cancel-replay": (record) => service.cancelReplay(record),
    "artifacts": (record) => service.artifacts(record),
    "artifact": (record, input) => service.artifact(record, input),
    "close": (record) => service.close(record),
  };
  for (const [name, handler] of Object.entries(routes)) {
    ipcMain.handle("browser:" + name, (event, input) => handler(recordForEvent(event), browserInput(input)));
  }
  return () => {
    for (const name of Object.keys(routes)) ipcMain.removeHandler("browser:" + name);
    service.dispose();
  };
}

module.exports = { BrowserPreviewService, assertPreviewWindow, registerBrowserPreviewIpc };
