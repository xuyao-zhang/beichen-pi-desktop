"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow, ipcMain, screen } = require("electron");
const { listWorkspaceChanges, pollWorkspaceDiff, readWorkspaceDiff } = require("../electron/workspace/review-service.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_DIFF_RENDERER_QA);
const project = path.join(root, "git");
const profile = path.join(root, "app");
const sessionData = path.join(root, "session");
const fixture = path.join(__dirname, "fixtures", "diff-renderer");
for (const dir of [project, profile, sessionData, path.join(project, "src")]) fs.mkdirSync(dir);
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");

const git = (...args) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8", windowsHide: true,
  env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
const file = "src/large-review.ts";
const authored = (label) => Array.from({ length: 5_000 }, (_, index) => `export const ${label}${index} = "${label} number ${index}";\n`).join("");
git("init", "-b", "main");
fs.writeFileSync(path.join(project, file), authored("before"));
git("add", "--", file);
git("-c", "user.name=Local Review Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
  "commit", "-m", "Actual 5,000-line baseline");
const beforeIndex = git("rev-parse", ":src/large-review.ts");
fs.writeFileSync(path.join(project, file), authored("after"));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accepts, label) {
  const end = Date.now() + 7500;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (accepts(value)) return value;
    await delay(20);
  }
  throw new Error(label + " " + JSON.stringify(value));
}

function timeline(values) {
  const intervals = values.slice(1).map((value, index) => value - values[index]).filter((value) => value > 0).sort((a, b) => a - b);
  return { samples: intervals.length, p95Ms: Number(intervals[Math.ceil(intervals.length * 0.95) - 1]?.toFixed(3)),
    maxMs: Number(intervals.at(-1)?.toFixed(3)) };
}

const report = { modelCalls: 0 };
void (async () => {
  const { build } = await import("vite");
  const compiled = path.join(root, "renderer");
  await build({ root: fixture, configFile: false, base: "./", logLevel: "warn", esbuild: { jsx: "automatic" },
    build: { outDir: compiled, emptyOutDir: false } });
  await app.whenReady();
  const window = new BrowserWindow({ show: false, width: 1180, height: 760,
    webPreferences: { preload: path.join(fixture, "preload.cjs"), sandbox: true, contextIsolation: true,
      backgroundThrottling: false, offscreen: { useSharedTexture: true } } });
  const sender = window.webContents;
  function authorize(event) { assert.equal(event.sender, sender); }
  ipcMain.handle("diff-fixture:list", (event) => { authorize(event); return listWorkspaceChanges(project); });
  ipcMain.handle("diff-fixture:read", async (event, input) => {
    authorize(event);
    assert.equal(input.path, file);
    const diff = await readWorkspaceDiff(project, input);
    report.patch = { path: diff.path, nativeLineCount: diff.hunks.reduce((total, hunk) => total + hunk.lines.length, 0),
      gitHunks: diff.hunks.length, truncated: diff.truncated };
    return diff;
  });
  // The production Diff re-reads Git while visible; the fixture answers the same live refresh.
  report.livePolls = 0;
  ipcMain.handle("diff-fixture:poll", (event, input) => {
    authorize(event);
    report.livePolls++;
    return pollWorkspaceDiff(project, input);
  });
  const textures = [];
  sender.on("paint", (event) => {
    const texture = event.texture;
    if (!texture) return;
    try {
      if (texture.textureInfo.widgetType === "frame") textures.push(texture.textureInfo.timestamp / 1_000);
    } finally { texture.release(); }
  });
  sender.setFrameRate(60);
  await window.loadFile(path.join(compiled, "index.html"), { query: { cwd: project } });
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: "enabled", physicalHz: screen.getPrimaryDisplay().displayFrequency };
  const js = (code) => sender.executeJavaScript(code);
  await until(() => js("Boolean(document.querySelector('.wb-review-files button'))"), Boolean, "authentic Git change list");
  report.open = await js(`new Promise((resolve, reject) => {
    const begin = performance.now();
    const observer = new MutationObserver(() => {
      const rows = document.querySelectorAll(".wb-diff-scroll [role=row]");
      if (!rows.length || !rows[0].getBoundingClientRect().width) return;
      observer.disconnect();
      clearTimeout(limit);
      resolve({ ms: performance.now() - begin, mounted: rows.length, logical: Number(rows[0].parentElement.getAttribute("aria-rowcount")) });
    });
    const limit = setTimeout(() => { observer.disconnect(); reject(new Error("Real Git Diff did not mount")); }, 7500);
    observer.observe(document.body, { childList: true, subtree: true });
    document.querySelector(".wb-review-files button").click();
  })`);
  assert.deepEqual(report.patch, { path: file, nativeLineCount: 10_000, gitHunks: 1, truncated: false });
  assert(report.open.logical === 10_001 && report.open.mounted < 60);
  // Syntax colors are on during the measurement: only mounted rows are tokenized.
  report.syntax = await js("({ language: document.querySelector('.wb-diff-scroll').dataset.language, mountedTokens: document.querySelectorAll('.wb-diff-scroll [class^=wb-syn-]').length })");
  assert(report.syntax.language === 'js' && report.syntax.mountedTokens > 0);

  report.scrolling = [];
  for (const [mode, hz] of [["Unified", 60], ["Split", 120]]) {
    await delay(180);
    sender.setFrameRate(hz);
    // Round B: the layout choice lives in the one more menu of the Changes pane.
    await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
    await until(() => js(`Boolean(document.querySelector('.shell-menu [data-menu-item="${mode.toLowerCase()}"]'))`), Boolean, "layout menu item");
    await js(`document.querySelector('.shell-menu [data-menu-item="${mode.toLowerCase()}"]').click()`);
    const position = await until(() => js(`(() => {
      const port = document.querySelector(".wb-diff-scroll");
      const row = port?.querySelector("[role=row]");
      if (!row) return null;
      const box = port.getBoundingClientRect();
      return { x: Math.round(box.x + 24), y: Math.round(box.y + 60), logical: Number(row.parentElement.getAttribute("aria-rowcount")) };
    })()`), (value) => value?.logical === (mode === "Unified" ? 10_001 : 5_001), "real selected Diff mode");
    await js(`(() => {
      const result = { frames: [], top: 0, peakMounted: 0, lowestRow: 0, updates: 0, visible: document.visibilityState };
      window.sampleDiff = result;
      let previousFirst = null;
      const sample = (time) => {
        result.frames.push(time);
        const port = document.querySelector(".wb-diff-scroll");
        const rows = port.querySelectorAll("[role=row]");
        const first = Number(rows[0]?.getAttribute("aria-rowindex"));
        if (previousFirst !== null && first !== previousFirst) result.updates++;
        previousFirst = first;
        result.top = port.scrollTop;
        result.peakMounted = Math.max(result.peakMounted, rows.length);
        result.lowestRow = Math.max(result.lowestRow, first);
        result.cancel = requestAnimationFrame(sample);
      };
      result.cancel = requestAnimationFrame(sample);
    })()`);
    const firstTexture = textures.length;
    sender.focus();
    // An off-screen view routes wheel input by hit-testing its last frame: move the pointer over the Diff and
    // let two frames land first, or the first wheel burst can reach no scroller at all.
    if (mode === "Unified") {
      sender.sendInputEvent({ type: "mouseMove", x: position.x, y: position.y });
      sender.invalidate();
      await js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      await delay(34);
    }
    if (mode === "Split") await js("document.querySelector('.wb-diff-scroll').focus({ preventScroll:true })");
    for (let index = 0; index < 75; index++) {
      if (mode === "Unified") {
        sender.sendInputEvent({ type: "mouseWheel", x: position.x, y: position.y, deltaX: 0, deltaY: -75, canScroll: true });
      } else {
        const keyCode = index % 8 ? "Down" : "PageDown";
        sender.sendInputEvent({ type: "keyDown", keyCode });
        sender.sendInputEvent({ type: "keyUp", keyCode });
      }
      await delay(hz === 60 ? 17 : 9);
    }
    await delay(38);
    const gpuFrames = textures.slice(firstTexture);
    const sample = await js("cancelAnimationFrame(window.sampleDiff.cancel); window.sampleDiff");
    // Which box actually scrolls, so a layout regression is visible in the report.
    const layout = await js(`(() => { const port = document.querySelector(".wb-diff-scroll"); const panel = port.closest(".wb-review-panel");
      return { portClient: port.clientHeight, portScroll: port.scrollHeight, panelClient: panel.clientHeight, panelScroll: panel.scrollHeight,
        panelTop: panel.scrollTop, documentTop: document.scrollingElement.scrollTop, focused: document.activeElement?.className ?? "" }; })()`);
    report.scrolling.push({ mode, input: mode === "Unified" ? "native-wheel" : "native-keyboard", configuredOffscreenHz: hz, logicalRows: position.logical,
      scrollTop: sample.top, leadingMountedRow: sample.lowestRow, peakMounted: sample.peakMounted, layout,
      changedWindows: sample.updates, rendererVisibility: sample.visible,
      rendererIntervals: timeline(sample.frames), compositorTextureIntervals: timeline(gpuFrames) });
    assert(sample.top > 3_000 && sample.updates > 10 && sample.lowestRow > 100 && sample.peakMounted < 60 && gpuFrames.length > 20);
  }
  assert.equal(git("rev-parse", ":src/large-review.ts"), beforeIndex);
  assert.equal(fs.readFileSync(path.join(project, file), "utf8"), authored("after"));
  report.gitIndexUntouched = true;
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(() => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  // Electron ignores process.exitCode; app.exit after quit reaches the shell.
  app.once("quit", () => app.exit(report.ok ? 0 : 1));
  app.quit();
});
