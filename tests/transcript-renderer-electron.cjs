"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, screen } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_TRANSCRIPT_QA);
const report = { modelCalls: 0 };
const appData = path.join(root, "app");
const sessionData = path.join(root, "session");
for (const directory of [appData, sessionData]) fs.mkdirSync(directory);
app.setPath("userData", appData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, label) {
  const limit = Date.now() + 5500;
  let latest;
  while (Date.now() < limit) {
    latest = await read();
    if (accept(latest)) return latest;
    await delay(30);
  }
  throw new Error(label + " " + JSON.stringify(latest));
}

function timings(samples) {
  const sorted = samples.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  const pick = (fraction) => Number(sorted[Math.ceil(sorted.length * fraction) - 1]?.toFixed(3));
  return { samples: sorted.length, p50Ms: pick(0.5), p95Ms: pick(0.95), maxMs: pick(1) };
}

void (async () => {
  const { build } = await import("vite");
  const compiled = path.join(root, "renderer");
  await build({
    root: path.join(__dirname, "fixtures", "transcript"),
    configFile: false,
    base: "./",
    logLevel: "warn",
    esbuild: { jsx: "automatic" },
    build: { outDir: compiled, emptyOutDir: false },
  });
  await app.whenReady();
  const window = new BrowserWindow({
    show: false, width: 1180, height: 760,
    webPreferences: { offscreen: { useSharedTexture: true }, backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  const { webContents } = window;
  const textures = [];
  let format;
  let dimensions;
  webContents.on("paint", (event) => {
    const texture = event.texture;
    if (!texture) return;
    try {
      const info = texture.textureInfo;
      if (info.widgetType !== "frame") return;
      format = info.pixelFormat;
      dimensions = info.codedSize;
      textures.push(info.timestamp / 1000);
    } finally { texture.release(); }
  });
  webContents.on("console-message", (event) => {
    if (event.level === "error") (report.errors ??= []).push(event.message);
  });
  webContents.setFrameRate(60);
  await window.loadFile(path.join(compiled, "index.html"));
  const js = (source) => webContents.executeJavaScript(source);
  const run = (command, ...args) => js("window.transcriptFixture[" + JSON.stringify(command) + "](" + args.map((arg) => JSON.stringify(arg)).join(",") + ")");
  const snapshot = (id) => id === undefined ? run("snapshot") : run("snapshot", id);
  await until(() => js("Boolean(window.transcriptFixture)"), Boolean, "isolated fixture loaded");
  await until(() => textures.length, (value) => value > 0, "real GPU shared texture produced");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing,
    angle: app.commandLine.getSwitchValue("use-angle"), highPerformance: app.commandLine.hasSwitch("force_high_performance_gpu"),
    texture: { format, dimensions }, currentMonitorHz: screen.getPrimaryDisplay().displayFrequency };
  const initial = await until(snapshot, ({ top, max }) => top > 10_000 && Math.abs(top - max) <= 1, "bottom follow after measured startup");
  const count = await js("window.transcriptFixture.count");
  assert(initial.mounted < 60 && count === 4400);
  const marker = "turn-2020";
  assert.equal(await run("reveal", marker, true, "start"), true);
  await until(() => snapshot(marker), (value) => value.focus === marker && !value.position.following,
    "exact mounted/focused jump");
  await run("settle");
  const before = await snapshot(marker);
  assert(before.mounted < 60 && before.marker !== null);
  const saved = before.position;
  await run("changeTool");
  await run("settle");
  const after = await snapshot(marker);
  report.expansionSample = { before, after };
  assert.equal(await run("toolOpen"), true);
  assert(Math.abs(after.marker - before.marker) <= 1, "expanded tool above the view must keep the reading row stationary");
  // 30 reads, 10 searches and 1 command are summarized per kind with exact counts.
  const toolCounts = await js("Object.fromEntries([...document.querySelectorAll('[data-transcript-row=turn-2018] .wb-tool-counts [data-kind]')].map((node) => [node.dataset.kind, node.querySelector('strong').textContent]))");
  assert.deepEqual(toolCounts, { read: "30", search: "10", command: "1" });
  const reading = await run("stream", 40, 16, marker);
  assert.equal(reading.position.following, false);
  assert.equal(reading.layoutShift, 0);
  assert(reading.maxAnchorDrift <= 1);
  assert(reading.sourceLength > 2200 && reading.reasoningLength > 1000);
  report.reading = { maximumMountedRows: Math.max(initial.mounted, before.mounted, after.mounted, reading.mounted),
    totalImmutableRows: count, toolCounts, toolExpansionAnchorDriftPx: Math.abs(after.marker - before.marker),
    streamingAnchorDriftPx: reading.maxAnchorDrift, layoutShift: reading.layoutShift,
    textCharacters: reading.sourceLength, reasoningCharacters: reading.reasoningLength };
  await run("reveal", "turn-4285", true);
  await until(() => snapshot("turn-4285"), (value) => value.focus === "turn-4285", "distant jump discards earlier mounted rows");
  assert.equal(await snapshot(marker).then((value) => value.marker), null);
  await run("restore", saved);
  await until(() => snapshot(marker), (value) => value.position.anchor?.id === saved.anchor?.id && value.marker !== null,
    "restored row-relative location");
  assert.equal(await run("toolOpen"), true);
  report.reading.expansionSurvivedEviction = true;
  report.reading.restoredAnchor = saved.anchor;
  const previousBounds = window.getContentSize();
  const beforeResize = await snapshot(marker);
  window.setContentSize(720, previousBounds[1]);
  await until(() => js("innerWidth"), (width) => Math.abs(width - 720) <= 1, "narrower width reached the renderer");
  await run("settle");
  const afterResize = await snapshot(marker);
  assert(afterResize.position.anchor?.id === saved.anchor?.id && Math.abs(afterResize.marker - beforeResize.marker) <= 1);
  report.reading.resizeAnchorDriftPx = Math.abs(afterResize.marker - beforeResize.marker);
  window.setContentSize(...previousBounds);
  await until(() => js("innerWidth"), (width) => Math.abs(width - previousBounds[0]) <= 1, "original renderer width restored");
  await run("settle");

  await run("follow");
  await until(snapshot, ({ position, top, max }) => position.following && Math.abs(top - max) <= 1, "resumed real latest-row follow");
  await run("settle");
  const wheelPoint = await js(`(() => {
    const box = document.querySelector(".fixture-transcript").getBoundingClientRect();
    return { x: Math.round(box.left + 20), y: Math.round(box.top + 160) };
  })()`);
  webContents.focus();
  webContents.sendInputEvent({ type: "mouseWheel", ...wheelPoint, deltaX: 0, deltaY: 690, canScroll: true });
  const detached = await until(snapshot, ({ position, top, max }) => !position.following && max - top > 20, "real wheel releases following");
  report.reading.nativeWheelDetached = !detached.position.following;

  report.stream = [];
  for (const hz of [60, 120]) {
    webContents.setFrameRate(hz);
    await run("follow");
    await until(snapshot, ({ position, top, max }) => position.following && Math.abs(top - max) <= 1, "latest tail in view");
    const firstTexture = textures.length;
    const stats = await run("stream", hz === 60 ? 66 : 108, hz === 60 ? 16 : 8);
    const frames = textures.slice(firstTexture);
    const reasoning = await js(`(() => {
      const pane = document.querySelector(".wb-live-reasoning-scroll");
      return { height: pane.clientHeight, scrollHeight: pane.scrollHeight, remaining: pane.scrollHeight - pane.clientHeight - pane.scrollTop };
    })()`);
    assert.equal(webContents.getFrameRate(), hz);
    assert(frames.length >= 10, "continuous streaming must actually produce compositor frames");
    report.stream.push({ requestedOffscreenHz: hz, rendererVisibility: stats.visibility,
      textureFrames: timings(frames.slice(1).map((timestamp, index) => timestamp - frames[index])),
      rendererFrames: timings(stats.frames), layoutShift: stats.layoutShift, shifts: stats.rawShifts,
      textCharacters: stats.sourceLength, reasoningCharacters: stats.reasoningLength,
      mountedRows: stats.mounted, bottomGapPx: stats.max - stats.top, position: stats.position, reasoning });
    assert(stats.max - stats.top <= 1, "the latest actual row must remain in view while following");
    assert.equal(stats.layoutShift, 0, "following the growing response must not shift existing visible content");
    assert(reasoning.scrollHeight > 2 * reasoning.height && reasoning.remaining <= 1, "full reasoning remains reachable while the panel follows");
  }
  assert.deepEqual(report.errors ?? [], []);
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(() => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
