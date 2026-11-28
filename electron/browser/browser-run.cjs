"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const {
  MAX_STEPS, MAX_DIAGNOSTICS, parseLoopbackUrl, isApprovedNavigation, isApprovedRequest, diagnosticUrl,
  safeDiagnosticText, previewViewport, sanitizeStep, isFaviconProbe, countedConsoleError, countedNetworkFailure,
} = require("./browser-policy.cjs");
const { WORLD, BINDING, recorderScript, findActionTarget } = require("./browser-cdp.cjs");

const DEFAULT_VIEWPORT = { width: 800, height: 540 };
const PAGE_LIMIT = 10000;
const MAX_SCREENSHOT_BYTES = 12 * 1024 * 1024;
const REPLAY_WORLD = 412;
const retiredPartitions = new WeakSet();

function cancelRequest(_details, callback) {
  callback({ cancel: true });
}

function retirePreviewPartition(session) {
  if (retiredPartitions.has(session)) return;
  retiredPartitions.add(session);
  // Service workers and outstanding requests may outlive the WebContents.
  session.webRequest.onBeforeRequest(cancelRequest);
  session.webRequest.onCompleted(null);
  session.webRequest.onErrorOccurred(null);
  void Promise.allSettled([session.closeAllConnections(), session.clearStorageData()]);
}

function timeLimit(operation, milliseconds, label) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), milliseconds);
  });
  return Promise.race([operation, expired]).finally(() => clearTimeout(timer));
}

function screenshotMetadata(nativeImage, png) {
  if (!Buffer.isBuffer(png) || png.length > MAX_SCREENSHOT_BYTES) throw new Error("Preview screenshot is too large.");
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) throw new Error("The browser did not produce a screenshot.");
  const { width, height } = image.getSize();
  if (width < 1 || height < 1 || width > 2880 || height > 2000) throw new Error("Preview screenshot dimensions exceed the capture limit.");
  const pixelSha256 = createHash("sha256").update(String(width) + "x" + String(height) + "\0").update(image.toBitmap()).digest("hex");
  return { width, height, pixelSha256 };
}

class BrowserRun {
  constructor({ WebContentsView, nativeImage, owner, url, store, notify }) {
    this.id = randomUUID();
    this.owner = owner;
    this.store = store;
    this.nativeImage = nativeImage;
    this.origin = parseLoopbackUrl(url).origin;
    this.initial = url;
    this.notify = notify;
    this.viewport = { ...DEFAULT_VIEWPORT };
    this.diagnostics = [];
    this.nextDiagnosticId = 0;
    // r3-missions: page errors that fail a verification, counted past the list's cap.
    this.failures = { console: 0, network: 0 };
    this.loading = true;
    this.error = "";
    this.closed = false;
    this.recording = null;
    this.replay = null;
    this.recordingAvailable = false;
    this.view = new WebContentsView({
      webPreferences: {
        partition: "beichen-preview-" + this.id,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        plugins: false,
        backgroundThrottling: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        spellcheck: false,
      },
    });
    this.webContents = this.view.webContents;
    this.partition = this.webContents.session;
    this.debugger = this.webContents.debugger;
    this.view.setVisible(false);
    this.view.setBounds({ x: 0, y: 0, width: 480, height: 320 });
    this.installEvents();
    owner.contentView.addChildView(this.view);
  }

  changed() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.closed) this.notify();
    }, 45);
  }

  diagnostic(kind, severity, url, message, status, fails = false) {
    if (this.closed) return;
    if (fails) this.failures[kind === "network" ? "network" : "console"]++;
    this.diagnostics.push({
      id: ++this.nextDiagnosticId, kind, severity,
      url: diagnosticUrl(url), message: safeDiagnosticText(message),
      ...(Number.isInteger(status) ? { status } : {}),
      ...(fails ? { fails: true } : {}),
      at: Date.now(),
    });
    if (this.diagnostics.length > MAX_DIAGNOSTICS) this.diagnostics.shift();
    this.changed();
  }

  installEvents() {
    const content = this.webContents;
    content.on("devtools-opened", () => content.closeDevTools());
    const session = content.session;
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_requester, _permission, accept) => accept(false));
    session.setDevicePermissionHandler(() => false);
    session.setDisplayMediaRequestHandler((_request, accept) => accept({}));
    session.on("will-download", (event) => event.preventDefault());
    session.webRequest.onBeforeRequest((details, callback) => {
      const accepted = isApprovedRequest(details.url, this.origin);
      callback({ cancel: !accepted });
      if (!accepted) this.diagnostic("blocked", "warning", details.url, "Request outside the approved origin");
    });
    session.webRequest.onCompleted((details) => {
      // The browser's own favicon probe is not a page failure and is not listed.
      if (details.statusCode >= 400 && countedNetworkFailure(details.url, details.statusCode)) {
        this.diagnostic("network", "error", details.url, "HTTP " + details.statusCode, details.statusCode, true);
      }
    });
    session.webRequest.onErrorOccurred((details) => {
      if (isApprovedRequest(details.url, this.origin) && details.error !== "net::ERR_ABORTED" && !isFaviconProbe(details.url)) {
        this.diagnostic("network", "error", details.url, details.error, undefined, true);
      }
    });
    const navigationGuard = (details) => {
      if (!isApprovedNavigation(details.url, this.origin)) {
        details.preventDefault();
        this.diagnostic("blocked", "warning", details.url, "Navigation outside the approved origin");
      }
    };
    content.once("destroyed", () => retirePreviewPartition(session));
    content.on("will-frame-navigate", navigationGuard);
    content.on("will-redirect", navigationGuard);
    content.on("will-attach-webview", (event) => event.preventDefault());
    content.setWindowOpenHandler(({ url }) => {
      this.diagnostic("blocked", "warning", url, "Preview windows are disabled");
      return { action: "deny" };
    });
    content.on("console-message", (details) => {
      const level = ["debug", "info", "warning", "error"].includes(details.level) ? details.level : "info";
      this.diagnostic("console", level, details.sourceId, details.message, undefined,
        level === "error" && countedConsoleError(details.message, details.sourceId, this.origin));
    });
    content.on("did-start-loading", () => {
      this.loading = true;
      this.changed();
    });
    content.on("did-stop-loading", () => {
      this.loading = false;
      this.changed();
    });
    const navigated = (url) => {
      if (!isApprovedNavigation(url, this.origin)) return;
      const location = new URL(url);
      this.record({ type: "navigate", path: location.pathname });
      this.changed();
    };
    content.on("did-navigate", (_event, url) => navigated(url));
    content.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame) navigated(url); });
    content.on("render-process-gone", (_event, details) => {
      this.error = "Preview renderer stopped.";
      this.loading = false;
      this.diagnostic("console", "error", this.origin, details.reason, undefined, true);
    });
    this.debugger.on("message", (_event, method, params) => {
      if (method !== "Runtime.bindingCalled" || params.name !== BINDING || !this.recording ||
        typeof params.payload !== "string" || params.payload.length > 1200) return;
      try {
        const action = JSON.parse(params.payload);
        if (["click", "input", "scroll"].includes(action.type)) this.record(action);
      } catch {
        // The binding carries only a bounded JSON action.
      }
    });
    this.debugger.on("detach", () => {
      this.recordingAvailable = false;
      this.changed();
    });
  }

  async start(viewport = this.viewport, { beforeNavigate } = {}) {
    await this.webContents.session.setProxy({ mode: "direct" });
    try {
      await timeLimit(this.webContents.loadURL("about:blank"), PAGE_LIMIT, "Preview initialization timed out.");
      this.debugger.attach("1.3");
      await this.send("Page.enable");
      await this.send("Runtime.enable");
      await this.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: recorderScript(this.origin), worldName: WORLD });
      this.recordingAvailable = true;
      await this.setViewport(viewport, false);
    } catch (failure) {
      if (this.debugger.isAttached()) this.debugger.detach();
      this.diagnostic("console", "warning", this.origin, "Viewport and recording controls are unavailable. " + failure.message);
    }
    // A verifier can install its fixed page policy before the first approved navigation.
    if (beforeNavigate) await beforeNavigate(this);
    await this.navigate(this.initial);
    if (this.recordingAvailable) {
      try {
        const { frameTree } = await this.send("Page.getFrameTree");
        const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: WORLD });
        const result = await this.send("Runtime.evaluate", {
          contextId: executionContextId, expression: recorderScript(this.origin) + "; Boolean(globalThis.beichenRecorderInstalled && globalThis." + BINDING + ")",
          returnByValue: true,
        });
        if (result.result?.value !== true) throw new Error("Browser action observer could not be attached.");
      } catch (error) {
        this.recordingAvailable = false;
        this.diagnostic("console", "warning", this.origin, error.message);
      }
    }
    return this;
  }

  snapshot() {
    return {
      id: this.id,
      origin: this.origin,
      url: this.webContents.isDestroyed() ? "" : diagnosticUrl(this.webContents.getURL()),
      viewport: this.viewport,
      loading: this.loading,
      error: this.error,
      diagnostics: [...this.diagnostics],
      recordingAvailable: this.recordingAvailable,
      recording: this.recording ? { stepCount: this.recording.steps.length, truncated: this.recording.truncated } : null,
      replay: this.replay ? { index: this.replay.index, total: this.replay.total, cancelling: this.replay.signal.aborted } : null,
    };
  }

  send(method, params = {}) {
    if (this.closed || !this.debugger.isAttached()) throw new Error("Preview browser controls are unavailable.");
    return timeLimit(this.debugger.sendCommand(method, params), PAGE_LIMIT, "Browser control timed out (" + method + ").");
  }

  setBounds(input) {
    if (this.closed) return;
    const window = this.owner.getContentBounds();
    const values = [input?.x, input?.y, input?.width, input?.height];
    if (input?.visible !== true || !values.every(Number.isFinite)) {
      this.bounds = { visible: false };
      this.view.setVisible(false);
      return;
    }
    const x = Math.max(0, Math.round(input.x));
    const y = Math.max(0, Math.round(input.y));
    const width = Math.min(window.width - x, Math.round(input.width));
    const height = Math.min(window.height - y, Math.round(input.height));
    if (width < 40 || height < 40) {
      this.bounds = { visible: false };
      this.view.setVisible(false);
      return;
    }
    this.bounds = { x, y, width, height, visible: true };
    this.view.setBounds({ x, y, width, height });
    this.view.setVisible(true);
  }

  focus() {
    if (!this.bounds?.visible || this.closed) return false;
    this.webContents.focus();
    return true;
  }

  async navigate(value) {
    if (!isApprovedNavigation(value, this.origin)) throw new Error("Open the new loopback origin explicitly before navigating to it.");
    this.error = "";
    try {
      await timeLimit(this.webContents.loadURL(parseLoopbackUrl(value).href), PAGE_LIMIT, "Preview page timed out.");
    } catch (error) {
      this.loading = false;
      this.error = safeDiagnosticText(error.message);
      this.changed();
      throw new Error(this.error);
    }
    return this.snapshot();
  }

  async setViewport(input, observe = true) {
    const viewport = previewViewport(input);
    await this.send("Emulation.setDeviceMetricsOverride", {
      ...viewport, deviceScaleFactor: 1, mobile: false, screenWidth: viewport.width, screenHeight: viewport.height,
    });
    this.viewport = viewport;
    if (observe) this.record({ type: "viewport", ...viewport });
    this.changed();
    return this.snapshot();
  }

  record(raw) {
    const recording = this.recording;
    if (!recording) return;
    const step = sanitizeStep(raw, this.origin);
    if (!step) return;
    const previous = recording.steps.at(-1);
    if (step.type === "input" && previous?.type === "input" && step.selector === previous.selector) {
      recording.steps[recording.steps.length - 1] = step;
    } else if (step.type === "scroll" && previous?.type === "scroll") {
      recording.steps[recording.steps.length - 1] = step;
    } else if (recording.steps.length < MAX_STEPS) {
      recording.steps.push(step);
    } else {
      recording.truncated = true;
    }
    this.changed();
  }

  startRecording() {
    if (!this.recordingAvailable || !this.debugger.isAttached() || this.replay) throw new Error("Recording is unavailable for this preview.");
    if (this.recording) throw new Error("The preview is already recording.");
    const url = parseLoopbackUrl(this.webContents.getURL());
    if (url.origin !== this.origin) throw new Error("Open the approved page before recording.");
    this.recording = { startPath: url.pathname, viewport: { ...this.viewport }, steps: [], truncated: false };
    this.changed();
    return this.snapshot();
  }

  async stopRecording() {
    if (!this.recording) throw new Error("No preview recording is running.");
    const recording = this.recording;
    this.recording = null;
    this.changed();
    try {
      return await this.store.write({ ...recording, kind: "recording", origin: this.origin, runId: this.id });
    } catch (error) {
      if (!this.closed && !this.recording) this.recording = recording;
      this.changed();
      throw error;
    }
  }

  async screenshot() {
    if (!isApprovedNavigation(this.webContents.getURL(), this.origin)) throw new Error("Open the approved preview before taking a screenshot.");
    const capture = await this.send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
    if (typeof capture.data !== "string" || capture.data.length > MAX_SCREENSHOT_BYTES * 1.38) throw new Error("Preview screenshot is too large.");
    const png = Buffer.from(capture.data, "base64");
    return { png, ...screenshotMetadata(this.nativeImage, png) };
  }

  async capture(assertOnReplay) {
    const { png, ...image } = await this.screenshot();
    const record = await this.store.write({
      ...image, kind: "screenshot", origin: this.origin, runId: this.id, url: diagnosticUrl(this.webContents.getURL()),
      viewport: this.viewport,
    }, png);
    if (assertOnReplay) this.record({ type: "screenshot", artifactId: record.id });
    return record;
  }

  async evaluateFixed(code, worldId = REPLAY_WORLD) {
    if (this.closed || !isApprovedNavigation(this.webContents.getURL(), this.origin)) throw new Error("Preview context is unavailable.");
    return timeLimit(this.webContents.executeJavaScriptInIsolatedWorld(worldId, [{ code }]), 2500, "Browser action timed out.");
  }

  async findTarget(step, signal) {
    const code = "(" + findActionTarget.toString() + ")(" + JSON.stringify(step.selector) + "," + JSON.stringify(step.type) + ")";
    for (let attempt = 0; attempt < 18; attempt += 1) {
      signal.throwIfAborted();
      const point = await this.evaluateFixed(code);
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) return point;
      await delay(60, undefined, { signal });
    }
    throw new Error("Recorded target is missing, hidden, or covered.");
  }

  async playStep(step, signal) {
    signal.throwIfAborted();
    switch (step.type) {
      case "navigate": {
        const target = new URL(step.path, this.origin);
        if (new URL(this.webContents.getURL()).pathname !== target.pathname) await this.navigate(target.href);
        return;
      }
      case "viewport":
        await this.setViewport(step, false);
        return;
      case "scroll":
        await this.evaluateFixed("scrollTo(" + step.x + "," + step.y + ")");
        return;
      case "click": {
        const point = await this.findTarget(step, signal);
        await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
        await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1 });
        return;
      }
      case "input":
        await this.findTarget(step, signal);
        if (step.text) await this.send("Input.insertText", { text: step.text });
        else {
          await this.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
          await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        }
        return;
      case "screenshot": {
        const baseline = await this.store.read(step.artifactId);
        if (baseline.kind !== "screenshot" || baseline.origin !== this.origin) throw new Error("Screenshot reference is invalid for this preview.");
        const actual = await this.capture(false);
        if (actual.pixelSha256 !== baseline.pixelSha256 || actual.width !== baseline.width || actual.height !== baseline.height) {
          throw new Error("Screenshot differs from the saved reference. Actual capture " + actual.id);
        }
        return;
      }
      default:
        throw new Error("Unsupported recorded browser action.");
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.replay?.controller.abort();
    retirePreviewPartition(this.partition);
    if (!this.owner.isDestroyed()) this.owner.contentView.removeChildView(this.view);
    this.owner = null;
    this.notify = null;
    if (!this.webContents.isDestroyed()) {
      this.webContents.removeAllListeners("console-message");
      this.webContents.close({ waitForBeforeUnload: false });
    }
  }
}

module.exports = { BrowserRun, screenshotMetadata, MAX_SCREENSHOT_BYTES };
