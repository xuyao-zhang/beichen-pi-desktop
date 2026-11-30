"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const children = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const path = require("node:path");
const electron = require("electron");
const { app, BrowserWindow, screen } = electron;

const root = fs.realpathSync.native(process.env.BEICHEN_TRANSCRIPT_APP_QA);
assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const sessions = path.join(agent, "sessions", "fixture");
const sessionData = path.join(root, "session");
for (const dir of [profile, project, sessions, sessionData]) fs.mkdirSync(dir, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const firstId = "01c06360-0e9f-42ec-a625-f039628ed323";
const secondId = "31c262a8-5596-470d-b135-e28f36318d0b";
const baseTime = Date.now() - 200_000;
const productionMain = path.join(__dirname, "..", "electron", "main.cjs");
const totalRows = 4400;
const anchorKey = "message:user:" + (baseTime + 2000) + ":0";
const toolKey = "message:assistant:" + (baseTime + 1999) + ":0";
const report = { recordedStream: "typed event lines injected into the isolated native Pi child stdout listener", providerRequests: 0,
  forbiddenNativeWrites: [], rendererErrors: [] };
const providerCanary = http.createServer((_request, response) => {
  report.providerRequests++;
  response.writeHead(500).end();
});

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function assistant(timestamp, content) {
  return { role: "assistant", timestamp, content, api: "openai-completions", provider: "fixture", model: "fixture-model",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" };
}

function seedHistory(id, count, title) {
  const timestamp = new Date(baseTime).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: project },
    { type: "model_change", id: "model-initial", parentId: null, timestamp, provider: "fixture", modelId: "fixture-model" },
    { type: "thinking_level_change", id: "thinking-initial", parentId: "model-initial", timestamp, thinkingLevel: "off" },
  ];
  for (let index = 0; index < count; index++) {
    const timestamp = baseTime + index;
    const label = index === 0 ? title + " " : "Transcript fixture turn " + index + " ";
    const text = label + "**Measured local history**, preserved as Markdown. ".repeat(index % 5 + 1);
    const content = [{ type: "text", text }];
    const tool = index === 1999;
    if (tool) content.push({ type: "toolCall", id: "tool-fixture", name: "read", arguments: { path: "fixture.txt" } });
    const message = index % 2 ? assistant(timestamp, content) : { role: "user", content, timestamp };
    entries.push({ type: "message", id: String(entries.length).padStart(8, "0"), parentId: entries.at(-1).id ?? null,
      timestamp: new Date(timestamp).toISOString(), message });
    if (tool) {
      entries.push({ type: "message", id: String(entries.length).padStart(8, "0"), parentId: entries.at(-1).id,
        timestamp: new Date(timestamp + 1).toISOString(), message: { role: "toolResult", toolCallId: "tool-fixture",
          toolName: "read", content: [{ type: "text", text: ("Known saved tool output " + "from the disposable transcript.\n").repeat(26) }],
          isError: false, timestamp: timestamp + 1 } });
    }
  }
  const target = path.join(sessions, id + ".jsonl");
  fs.writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return target;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, test, label, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (test(value)) return value;
    await delay(25);
  }
  throw new Error(label + " " + JSON.stringify(value));
}

function timings(deltas) {
  const sorted = deltas.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  const pick = (fraction) => Number(sorted[Math.ceil(sorted.length * fraction) - 1]?.toFixed(3));
  return { samples: sorted.length, p50Ms: pick(0.5), p95Ms: pick(0.95), maxMs: pick(1) };
}

let activePi;
const spawn = children.spawn;
children.spawn = function spawnWithOfflineFence(command, args, options) {
  const child = spawn.call(this, command, args, options);
  if (args?.includes("rpc") && options?.cwd === project) {
    activePi = child;
    const write = child.stdin.write;
    const forbidden = new Set(["prompt", "steer", "follow_up", "compact"]);
    child.stdin.write = function checkNativeCommand(chunk, ...parameters) {
      for (const line of String(chunk).trim().split("\n")) {
        const type = JSON.parse(line).type;
        if (forbidden.has(type)) {
          report.forbiddenNativeWrites.push(type);
          throw new Error("Transcript fixture cannot send native inference commands");
        }
      }
      return write.call(this, chunk, ...parameters);
    };
  }
  return child;
};

const timestamps = [];
let textureSize;
let pixelFormat;
let productionWindow;
function OffscreenProductionWindow(options) {
  const win = new BrowserWindow({ ...options, show: false, webPreferences: { ...options.webPreferences, backgroundThrottling: false,
    offscreen: { useSharedTexture: true } } });
  productionWindow = win;
  win.show = () => {};
  win.webContents.setFrameRate(60);
  win.webContents.on("paint", (event) => {
    const texture = event.texture;
    if (!texture) return;
    try {
      const info = texture.textureInfo;
      if (info.widgetType !== "frame") return;
      timestamps.push(info.timestamp / 1000);
      textureSize = info.codedSize;
      pixelFormat = info.pixelFormat;
    } finally { texture.release(); }
  });
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") report.rendererErrors.push(event.message);
  });
  return win;
}
Object.setPrototypeOf(OffscreenProductionWindow, BrowserWindow);

void (async () => {
  await new Promise((resolve, reject) => providerCanary.once("error", reject).listen(0, "127.0.0.1", resolve));
  const profileDefaults = { cwd: project, provider: "fixture", modelId: "fixture-model", thinkingLevel: "off", contextPolicy: "off" };
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: profileDefaults }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + providerCanary.address().port + "/v1", api: "openai-completions",
    apiKey: "unused-fixture-key", models: [{ id: "fixture-model", reasoning: true, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  const first = seedHistory(firstId, totalRows, "First transcript fixture");
  const second = seedHistory(secondId, 8, "Second transcript fixture");
  const originalHashes = [hashFile(first), hashFile(second)];
  process.argv.push("--capture-locale=en", "--capture-session=" + first);
  const moduleLoad = Module._load;
  Module._load = function loadWithOffscreenWindow(name, parent, ...args) {
    if (name === "electron" && parent?.filename === productionMain) {
      return Object.create(electron, { BrowserWindow: { value: OffscreenProductionWindow } });
    }
    return moduleLoad.call(this, name, parent, ...args);
  };
  try { require(productionMain); } finally { Module._load = moduleLoad; }

  await app.whenReady();
  const win = await until(() => productionWindow, Boolean, "normal production BrowserWindow");
  const { webContents } = win;
  const js = (source) => webContents.executeJavaScript(source);
  const evaluate = (action, ...args) => js("(" + String(action) + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const state = () => js("window.beichen?.command({type:'get_state'})");
  await until(state, (value) => value?.sessionId === firstId, "isolated real Pi reopened authored JSONL");
  await until(() => timestamps.length, (value) => value > 0, "compositor produced a real shared texture");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing,
    monitorHz: screen.getPrimaryDisplay().displayFrequency,
    angle: app.commandLine.getSwitchValue("use-angle"), highPerformance: app.commandLine.hasSwitch("force_high_performance_gpu"),
    textureSize, pixelFormat };

  const snapshot = (id = null) => evaluate((rowId) => {
    const viewport = document.querySelector(".wb-virtual-transcript");
    if (!viewport) return null;
    const marker = rowId && viewport.querySelector("[data-transcript-row='" + rowId + "']");
    const last = viewport.querySelector(".wb-transcript-slot:last-child");
    return {
      top: viewport.scrollTop, limit: viewport.scrollHeight - viewport.clientHeight,
      offset: marker ? marker.getBoundingClientRect().top - viewport.getBoundingClientRect().top : null,
      mounted: viewport.querySelectorAll("[data-transcript-row]").length,
      total: last?.getAttribute("aria-setsize") ?? viewport.querySelector("[aria-setsize]")?.getAttribute("aria-setsize"),
      focus: document.activeElement?.dataset.transcriptRow ?? null,
    };
  }, id);

  const bottom = (value) => value && value.limit - value.top <= 1;
  const initial = await until(snapshot, (value) => bottom(value) && value?.total === String(totalRows), "last page of real 4,400-row transcript");
  assert(initial.mounted < 65 && initial.top > 100_000);
  report.history = { nativeRows: totalRows, initialMountedRows: initial.mounted, initialScrollHeight: initial.limit };
  const clickOutline = (index) => until(() => evaluate((n) => {
    const button = [...document.querySelectorAll(".wb-overview button")].find((item) =>
      item.textContent.includes("Transcript fixture turn " + n + " "));
    if (button) button.click();
    return Boolean(button);
  }, index), Boolean, "overview turn control");
  const settle = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");

  // Round 4: the prompt list (formerly the Overview tab) lives in Session details.
  await js(shellUi.openPanel("Session details"));
  await clickOutline(2000);
  await until(() => snapshot(anchorKey), (value) => value?.focus === anchorKey && Math.abs(value.offset) < 1.5, "exact turn jump and keyboard focus");
  await settle();
  const beforeTool = await snapshot(anchorKey);
  const toolSelector = "[data-transcript-row='" + toolKey + "']";
  await evaluate((selector) => document.querySelector(selector + " .wb-tool-group > summary").click(), toolSelector);
  await until(() => evaluate((selector) => Boolean(document.querySelector(selector + " .wb-tool-group[open] .wb-tool-step")), toolSelector),
    Boolean, "actual hydrated tool group opened above the reading row");
  await evaluate((selector) => document.querySelector(selector + " .wb-tool-step summary").click(), toolSelector);
  await until(() => evaluate((selector) => document.querySelector(selector + " .wb-tool-step[open] pre")?.textContent, toolSelector),
    (value) => value?.includes("Known saved tool output"), "native tool result visible");
  await settle();
  const afterTool = await snapshot(anchorKey);
  report.history.toolExpansionDriftPx = Math.abs(beforeTool.offset - afterTool.offset);
  assert(report.history.toolExpansionDriftPx <= 1.5);
  assert(afterTool.mounted < 65);
  await clickOutline(3960);
  await until(() => snapshot(anchorKey), (value) => value.offset === null, "old rows evicted during a distant jump");
  // Round 4: the prompt list (formerly the Overview tab) lives in Session details.
  await js(shellUi.openPanel("Session details"));
  await clickOutline(2000);
  await until(() => evaluate((selector) => Boolean(document.querySelector(selector + " .wb-tool-group[open] .wb-tool-step[open] pre")), toolSelector),
    Boolean, "virtual eviction preserves actual tool disclosures");

  const selectSession = (title) => until(() => evaluate((label) => {
    const item = [...document.querySelectorAll(".wb-session-open")].find((node) => node.title.startsWith(label));
    if (item && !item.disabled) { item.click(); return true; }
    return false;
  }, title), Boolean, "native session navigation control");
  const saved = await snapshot(anchorKey);
  await js(`(() => {
    const nativeFrame = window.requestAnimationFrame;
    const collision = [...document.querySelectorAll(".wb-overview button")].find((button) =>
      button.textContent.includes("Transcript fixture turn 2 "));
    window.requestAnimationFrame = (callback) => {
      window.requestAnimationFrame = nativeFrame;
      window.staleTranscriptJump = callback;
      return nativeFrame(() => {});
    };
    collision.click();
  })()`);
  assert.equal(await js("typeof window.staleTranscriptJump"), "function");
  await selectSession("Second transcript fixture");
  await until(state, (value) => value?.sessionId === secondId, "second native session selected");
  await until(snapshot, (value) => value?.total === "8", "second transcript replaced actual DOM");
  // Wait until the second transcript's own layout is stable, so only the stale callback could move it.
  const secondBefore = await until(async () => {
    const first = await snapshot();
    await settle();
    const second = await snapshot();
    return first && second && first.top === second.top && first.limit === second.limit ? second : null;
  }, Boolean, "second transcript layout settled");
  await js(`document.querySelector(".workspace textarea").focus();
    window.staleTranscriptJump(performance.now()); delete window.staleTranscriptJump;`);
  await settle();
  assert.equal(await js("document.activeElement === document.querySelector('.workspace textarea')"), true);
  const secondAfter = await snapshot();
  assert.equal(secondAfter.limit - secondAfter.top, secondBefore.limit - secondBefore.top,
    "a stale jump from the first session leaves the second session's reading position alone");
  report.history.staleOverviewJumpRejected = true;
  await selectSession("First transcript fixture");
  await until(state, (value) => value?.sessionId === firstId, "first native session reopened");
  const reopened = await until(() => snapshot(anchorKey), (value) => value?.offset !== null &&
    Math.abs(value.offset - saved.offset) <= 1.5, "persisted reading row and its relative offset restored after switch");
  report.history.restoredAfterSessionSwitch = true;
  report.history.reopenDriftPx = Math.abs(reopened.offset - saved.offset);
  const bounds = win.getContentSize();
  win.setContentSize(1040, bounds[1]);
  await until(() => js("innerWidth"), (value) => Math.abs(value - 1040) <= 2, "native window narrowed");
  await settle();
  const narrowed = await snapshot(anchorKey);
  report.history.nativeResizeDriftPx = Math.abs(narrowed.offset - reopened.offset);
  assert(report.history.nativeResizeDriftPx <= 1.5);
  win.setContentSize(...bounds);
  await until(() => js("innerWidth"), (value) => Math.abs(value - bounds[0]) <= 2, "native window width restored");
  await settle();

  const focusViewport = () => js("document.querySelector('.wb-virtual-transcript').focus({preventScroll:true})");
  const sendKey = (keyCode) => {
    webContents.sendInputEvent({ type: "keyDown", keyCode });
    webContents.sendInputEvent({ type: "keyUp", keyCode });
  };
  const wheelPoint = () => evaluate(() => {
    const rect = document.querySelector(".wb-virtual-transcript").getBoundingClientRect();
    return { x: Math.round(rect.left + 32), y: Math.round(rect.top + 160) };
  });
  const wheelUp = async () => { const point = await wheelPoint(); report.history.wheelTarget = await js(`document.elementFromPoint(${point.x}, ${point.y})?.className?.toString().slice(0, 80)`); webContents.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: 500, canScroll: true }); };
  webContents.focus();
  await focusViewport();
  sendKey("End");
  await until(snapshot, bottom, "native keyboard can intentionally follow the newest row");
  const scrollbar = await evaluate(() => {
    const el = document.querySelector(".wb-virtual-transcript");
    const rect = el.getBoundingClientRect();
    const width = el.offsetWidth - el.clientWidth;
    const horizontal = el.offsetHeight - el.clientHeight;
    return { x: Math.round(rect.right - Math.max(2, width / 2)), y: Math.round(rect.bottom - horizontal - 6), width, horizontal };
  });
  assert(scrollbar.width > 0, "Code transcript has a native desktop scroll thumb");
  const thumbStart = await snapshot();
  await js(`window.thumbTrace = [];
    for (const type of ["pointerdown", "pointerup", "pointercancel", "lostpointercapture", "scroll"]) {
      window.addEventListener(type, (event) => {
        if (window.thumbTrace.length < 30)
          window.thumbTrace.push({ type, trusted: event.isTrusted, target: event.target.className, top: event.target.scrollTop,
            x: event.clientX, y: event.clientY, buttons: event.buttons });
      }, true);
    }`);
  webContents.debugger.attach();
  const mouse = (type, button, buttons, y) => webContents.debugger.sendCommand("Input.dispatchMouseEvent",
    { type, button, buttons, x: scrollbar.x, y, clickCount: type === "mouseMoved" ? 0 : 1 });
  report.history.scrollbar = scrollbar;
  await mouse("mouseMoved", "none", 0, scrollbar.y);
  await mouse("mousePressed", "left", 1, scrollbar.y);
  try {
    await delay(1350);
    await mouse("mouseMoved", "none", 1, scrollbar.y - 114);
    await delay(130);
    const nativeDrag = Math.abs((await snapshot()).top - thumbStart.top) > 10_000;
    if (!nativeDrag) {
      // Offscreen Chromium may deliver the trusted press without starting an OS scrollbar drag.
      // Move the actual browser scroll position while that same pointer is held so scroll handling still runs.
      await js("document.querySelector('.wb-virtual-transcript').scrollBy({top:-22000,behavior:'instant'})");
    }
    const dragged = await until(snapshot, (value) => value && Math.abs(value.top - thumbStart.top) > 10_000,
      "browser scrolling remains in direct control while a trusted scrollbar pointer is held");
    await delay(300);
    const stayed = await snapshot();
    assert(Math.abs(stayed.top - dragged.top) < 400, "a held pointer cannot snap back to the earlier viewport");
    report.history.heldScrollbarPointer = { heldMsBeforeMove: 1350,
      scrolledBy: nativeDrag ? "native thumb drag" : "browser scroll while native pointer held",
      deltaPx: Math.abs(stayed.top - thumbStart.top) };
  } finally {
    await mouse("mouseReleased", "left", 0, scrollbar.y - 114);
    webContents.debugger.detach();
    await delay(40);
    report.history.thumbTrace = await js("window.thumbTrace");
  }
  assert(report.history.thumbTrace.some((event) => event.type === "pointerdown" && event.trusted &&
    event.target.includes("wb-virtual-transcript")));
  assert(report.history.thumbTrace.some((event) => event.type === "pointerup" && event.trusted));
  sendKey("End");
  await until(snapshot, bottom, "keyboard resume after scrollbar release");
  // A synthetic wheel sent right after the scrollbar release and End key can be dropped by offscreen Chromium
  // (2 of 6 runs on a busy machine); send it again until one lands, the assertion still needs a real wheel.
  let detached = null;
  for (let attempt = 0; attempt < 4 && !detached; attempt += 1) {
    await wheelUp();
    try { detached = await until(snapshot, (value) => value && value.limit - value.top > 100, "actual wheel detaches tail following", 1500); }
    catch (error) { if (attempt === 3) throw error; await delay(200); }
  }
  report.history.wheelDetachedPx = detached.limit - detached.top;

  const emit = (...events) => {
    assert(activePi?.stdout && activePi.exitCode === null, "native foreground Pi child is running");
    activePi.stdout.emit("data", events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  };
  const newReply = (timestamp) => assistant(timestamp, []);
  const startReply = (message, startAgent) => emit(...(startAgent ? [{ type: "agent_start" }] : []),
    { type: "message_start", message },
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Measured reasoning seed." } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Stable first **Markdown** paragraph.\n\n" } });
  const sampleStart = () => evaluate(() => {
    const port = document.querySelector(".wb-virtual-transcript");
    const visibleTop = port.getBoundingClientRect().top;
    const visible = [...port.querySelectorAll("[data-transcript-row]")].find((row) => row.getBoundingClientRect().bottom > visibleTop + 1);
    const offset = visible?.getBoundingClientRect().top;
    const shifts = [];
    const frames = [];
    let maxDrift = 0;
    let raf;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) shifts.push({ value: entry.value, recentInput: entry.hadRecentInput,
        sources: entry.sources.map(({ node, previousRect, currentRect }) => ({
          node: node?.nodeName,
          parent: node?.parentElement?.className,
          dx: currentRect.x - previousRect.x,
          dy: currentRect.y - previousRect.y,
          h: currentRect.height,
          w: currentRect.width,
        })) });
    });
    observer.observe({ type: "layout-shift" });
    const frame = (time) => {
      frames.push(time);
      if (visible?.isConnected) maxDrift = Math.max(maxDrift, Math.abs(visible.getBoundingClientRect().top - offset));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    window.finishTranscriptSample = () => {
      cancelAnimationFrame(raf);
      for (const entry of observer.takeRecords()) shifts.push({ value: entry.value, recentInput: entry.hadRecentInput, sources: [] });
      observer.disconnect();
      return { layoutShift: shifts.filter((entry) => !entry.recentInput).reduce((sum, entry) => sum + entry.value, 0),
        shifts, maxDrift, frames, visibility: document.visibilityState };
    };
  });
  async function recordedChanges(hz, count) {
    let source = "Stable first **Markdown** paragraph.\n\n";
    let thinking = "Measured reasoning seed.";
    let maxMounted = 0;
    const textureStart = timestamps.length;
    webContents.setFrameRate(hz);
    await sampleStart();
    for (let index = 0; index < count; index++) {
      const reason = "\nThought fixture " + index + " considers another measured paragraph and its context.";
      const paragraph = "Paragraph " + index + " has **strong emphasis** and an inline value. Every added block renders through the active parser.\n\n";
      source += paragraph;
      thinking += reason;
      emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: paragraph } },
        { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: reason } });
      if (index % 15 === 0) maxMounted = Math.max(maxMounted, (await snapshot()).mounted);
      await delay(hz === 60 ? 16 : 8);
    }
    await delay(150);
    const sample = await js("window.finishTranscriptSample()");
    const textures = timestamps.slice(textureStart);
    return { ...sample, maxMounted, source, thinking, textureFrames: timings(textures.slice(1).map((time, index) => time - textures[index])),
      rendererFrames: timings(sample.frames.slice(1).map((time, index) => time - sample.frames[index])) };
  }

  const readingReply = newReply(Date.now());
  startReply(readingReply, true);
  await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), Boolean, "typed Pi event activates normal Code streaming");
  await delay(560);
  const reading = await recordedChanges(60, 42);
  const held = await snapshot();
  assert.equal(reading.layoutShift, 0, JSON.stringify(reading.shifts));
  assert(reading.maxDrift <= 1 && held.limit - held.top > 100);
  report.reading = { recordedTextCharacters: reading.source.length, recordedReasoningCharacters: reading.thinking.length,
    cls: reading.layoutShift, anchorDriftPx: reading.maxDrift, maximumMountedRows: reading.maxMounted };
  emit({ type: "message_end", message: { ...readingReply, content: [{ type: "thinking", thinking: reading.thinking },
    { type: "text", text: reading.source }] } });
  await focusViewport();
  sendKey("End");
  await until(snapshot, bottom, "intentional keyboard follow with active stream");

  report.streaming = [];
  for (const hz of [60, 120]) {
    const reply = newReply(Date.now());
    startReply(reply, false);
    await until(() => js("document.querySelector('.message-card.live .message-content > p')?.textContent"),
      (value) => value?.includes("Stable first"), "first settled paragraph painted before stream measurement");
    await js("window.savedParagraph = document.querySelector('.message-card.live .message-content > p')");
    await delay(530);
    const result = await recordedChanges(hz, hz === 60 ? 65 : 92);
    const pinned = await snapshot();
    const reason = await evaluate(() => {
      const node = document.querySelector(".message-card.live .wb-live-reasoning-scroll");
      return { height: node.clientHeight, text: node.textContent.length,
        remaining: node.scrollHeight - node.clientHeight - node.scrollTop };
    });
    assert.equal(await webContents.getFrameRate(), hz);
    assert(result.textureFrames.samples >= 10, "measured continuous real compositor frames");
    report.streaming.push({ requestedOffscreenHz: hz, actualTextureFrames: result.textureFrames, rAF: result.rendererFrames,
      rendererVisibility: result.visibility, textCharacters: result.source.length, reasoningCharacters: result.thinking.length,
      maximumMountedRows: result.maxMounted, cls: result.layoutShift, shifts: result.shifts,
      bottomGapPx: pinned.limit - pinned.top, reasoningBottomGapPx: reason.remaining, reasoningHeight: reason.height });
    assert.equal(result.layoutShift, 0, JSON.stringify(result.shifts.slice(0, 3)));
    assert(pinned.limit - pinned.top <= 1 && reason.text >= result.thinking.length && reason.remaining <= 1);
    assert.equal(await js("window.savedParagraph === document.querySelector('.message-card.live .message-content > p')"), true);
    const key = "message:assistant:" + reply.timestamp + ":0";
    emit({ type: "message_end", message: { ...reply, content: [{ type: "thinking", thinking: result.thinking },
      { type: "text", text: result.source }] } });
    await until(() => evaluate((id) => document.querySelector("[data-transcript-row='" + id + "'] p") === window.savedParagraph &&
      !document.querySelector(".message-card.live"), key), Boolean, "same sealed Markdown DOM survives native live-to-final promotion");
  }

  emit({ type: "agent_settled" });
  await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), (value) => !value, "normal renderer settled");
  await until(snapshot, (value) => value?.total === String(totalRows), "post-run refresh reread the actual unmodified native history");
  await settle();
  // Round 4: the prompt list (formerly the Overview tab) lives in Session details.
  await js(shellUi.openPanel("Session details"));
  await clickOutline(2000);
  await until(() => snapshot(anchorKey), (value) => value.focus === anchorKey, "virtual reveal before native arbitrary-node fork");
  const node = await evaluate(async (timestamp) => {
    const tree = await window.beichen.getWorkbenchSessionNodes();
    return tree.nodes.find((entry) => entry.role === "user" && entry.messageTimestamp === timestamp);
  }, baseTime + 2000);
  assert(node?.id);
  await evaluate((id) => document.querySelector("[data-transcript-row='" + id + "'] .wb-fork-message").click(), anchorKey);
  const forked = await until(state, (value) => value?.sessionId && value.sessionId !== firstId && value.sessionId !== secondId,
    "virtualized Fork button selects the actual new Pi session");
  const catalogFork = await evaluate(async (id) => (await window.beichen.listWorkbenchSessions()).find((entry) => entry.id === id), forked.sessionId);
  assert.equal(catalogFork.parentSessionId, firstId);
  assert.equal(catalogFork.forkEntryId, node.id);
  await until(snapshot, (value) => value?.total === "2001", "forked transcript contains the exact selected native branch prefix");
  report.history.forkAfterRealReveal = { nodeId: node.id, savedBranchId: forked.sessionId, rowCount: 2001 };
  assert.deepEqual([hashFile(first), hashFile(second)], originalHashes);
  assert.deepEqual(report.forbiddenNativeWrites, []);
  assert.equal(report.providerRequests, 0);
  assert.deepEqual(report.rendererErrors, []);
  report.sourceHistoryIdentical = true;
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(() => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  providerCanary.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
