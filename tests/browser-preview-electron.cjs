"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { app, BrowserWindow, WebContentsView, nativeImage } = require("electron");
const { BrowserPreviewService } = require("../electron/browser/browser-preview.cjs");

class OffscreenTestView extends WebContentsView {
  constructor(options) {
    super({ ...options, webPreferences: { ...options.webPreferences, offscreen: true } });
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-preview-desktop-"));
const userData = path.join(root, "user");
const sessionData = path.join(root, "session");
const cwd = path.join(root, "fixture");
for (const folder of [userData, sessionData, cwd]) fs.mkdirSync(folder, { recursive: true });
app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");

const servers = [];
const report = { root };
let service;
let owner;
async function serve(handler, upgrade) {
  const server = http.createServer(handler);
  if (upgrade) server.on("upgrade", upgrade);
  servers.push(server);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
async function until(read, matches, label) {
  const limit = Date.now() + 5000;
  let value;
  while (Date.now() < limit) {
    value = await read();
    if (matches(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(label + " " + JSON.stringify(value));
}

async function main() {
  let canaryHits = 0;
  let sameOriginHits = 0;
  let workerStarted = false;
  let requestsAfterClose = 0;
  let changed = false;
  const canary = await serve((_request, response) => {
    canaryHits += 1;
    response.end("forbidden target");
  }, (_request, socket) => { canaryHits += 1; socket.destroy(); });
  const origin = await serve((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/valid") {
      sameOriginHits += 1;
      response.end("expected");
      return;
    }
    if (url.pathname === "/missing") {
      response.writeHead(404).end("not present");
      return;
    }
    if (url.pathname === "/redirect") {
      response.writeHead(302, { Location: canary + "/redirected" }).end();
      return;
    }
    if (url.pathname === "/preview-worker.js") {
      response.setHeader("Content-Type", "application/javascript");
      response.end("self.addEventListener('install', () => self.skipWaiting());" +
        "self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));" +
        "self.addEventListener('message', (event) => event.waitUntil(fetch('/worker-armed')" +
        ".then(() => new Promise(resolve => setTimeout(resolve, 800)))" +
        ".then(() => Promise.allSettled([fetch('/retired-worker'),fetch(" +
        JSON.stringify(canary + "/retired-worker") + ", {mode:'no-cors'})]))));");
      return;
    }
    if (url.pathname === "/worker-armed") {
      workerStarted = true;
      response.end("armed");
      return;
    }
    if (url.pathname.startsWith("/retired-")) {
      requestsAfterClose += 1;
      response.end("unexpected");
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><meta charset=utf-8>" +
      "<style>body{font:16px Arial;margin:16px;color:#221c17;background:#f3eee4} input{margin:8px;caret-color:transparent} :focus{outline:none}</style>" +
      "<h1 id=heading>" + (changed ? "Changed fixture" : "Browser fixture") + "</h1>" +
      "<button id=add>Increase</button><strong id=count>0</strong><input id=query aria-label='Search'>" +
      "<input id=password type=password aria-label='Credential'><div id=display></div>" +
      "<script>let n=0;add.onclick=()=>count.textContent=String(++n);query.oninput=()=>display.textContent=query.value;" +
      "console.error('fixture browser error '+location.origin+'/api?token=qa-private#qa-fragment');" +
      "fetch('/valid');fetch('/missing?token=hidden').catch(()=>{});fetch('/redirect').catch(()=>{});" +
      "fetch(" + JSON.stringify(canary + "/direct?token=canary-query-private") + ").catch(()=>{});" +
      "new WebSocket(" + JSON.stringify(canary.replace("http:", "ws:") + "/socket") + ");</script>" +
      '<img src="' + canary + '/image" alt="" width=1 height=1>' +
      '<iframe src="' + canary + '/frame" hidden></iframe>');
  });

  await app.whenReady();
  owner = new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { sandbox: true, nodeIntegration: false } });
  await owner.loadURL("about:blank");
  const record = { window: owner, config: { cwd, surface: "codex", routeTier: "full" } };
  service = new BrowserPreviewService({ WebContentsView: OffscreenTestView, nativeImage, getStateDirectory: () => userData, notify() {} });
  const first = await service.open(record, { url: origin + "/" });
  assert(first.recordingAvailable, JSON.stringify(first));
  service.bounds(record, { x: 0, y: 0, width: 430, height: 300, visible: true });
  await service.viewport(record, { width: 430, height: 300 });
  let run = service.current(record);
  await run.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const page = (code) => run.webContents.executeJavaScript(code);
  assert.equal(await page("typeof process + ',' + typeof require"), "undefined,undefined");
  assert.deepEqual(await page("[innerWidth, innerHeight]"), [430, 300]);

  const gpu = await app.getGPUInfo("complete");
  const required = process.env.BEICHEN_EXPECT_PREVIEW_GPU;
  if (required) {
    assert(gpu.auxAttributes.glRenderer.includes(required));
    assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  }
  report.gpu = gpu.auxAttributes.glRenderer;
  const diagnostics = await until(() => service.get(record).diagnostics,
    (items) => items.some((item) => item.kind === "network" && item.status === 404) &&
      items.some((item) => item.kind === "console" && item.message.includes("fixture browser error")) &&
      items.some((item) => item.kind === "blocked" && item.url.includes("/socket")), "Browser diagnostics");
  assert(sameOriginHits > 0);
  assert.equal(canaryHits, 0);
  assert(!JSON.stringify(diagnostics).match(/qa-private|qa-fragment|token=|canary-query-private/));
  await assert.rejects(service.navigate(record, { url: canary + "/nav" }), /approved|origin/i);
  report.isolation = { canaryHits, sameOriginHits, diagnostics: diagnostics.length, sandboxed: true };

  const click = async (selector) => {
    const { x, y } = await page("(() => {const box=document.querySelector(" + JSON.stringify(selector) +
      ").getBoundingClientRect();return {x:box.x+box.width/2,y:box.y+box.height/2}})()");
    await run.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await run.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  };
  report.layout = (await run.send("Page.getLayoutMetrics")).cssVisualViewport;
  const beforeActions = await run.screenshot();
  report.beforeSize = [beforeActions.width, beforeActions.height];
  service.bounds(record, { visible: false });
  assert.equal(service.focus(record), false);
  service.bounds(record, { x: 0, y: 0, width: 430, height: 300, visible: true });
  assert.equal(service.focus(record), true);
  await page("localStorage.setItem('only-original-context','original')");
  service.startRecording(record);
  await click("#add");
  await click("#query");
  await run.send("Input.insertText", { text: "sample" });
  await click("#password");
  await run.send("Input.insertText", { text: "not-for-recording" });
  await page("document.querySelector('#password').value='';");
  await click("#heading");
  report.fixtureAfterInput = await page("[count.textContent,display.textContent]");
  await until(() => service.get(record).recording.stepCount, (value) => value >= 3, "Native input recorded");
  assert.equal(await page("display.textContent"), "sample");
  const capture = await service.capture(record, { assertOnReplay: true });
  assert.equal(capture.width, 430);
  assert.equal(capture.height, 300);
  assert(fs.statSync(capture.filePath).size > 100);
  const recording = await service.stopRecording(record);
  const receipt = JSON.parse(fs.readFileSync(recording.filePath, "utf8"));
  assert(receipt.steps.some((step) => step.type === "click" && step.selector === "#add"));
  assert(receipt.steps.some((step) => step.type === "input" && step.text === "sample"));
  assert(receipt.steps.some((step) => step.type === "screenshot" && step.artifactId === capture.id));
  assert(!JSON.stringify(receipt).match(/not-for-recording|#password/));
  const review = await service.artifact(record, { artifactId: recording.id });
  assert.equal(review.steps.length, receipt.steps.length);
  assert(review.steps.some((step) => step.type === "input" && step.selector === "#query" && !Object.hasOwn(step, "text")));
  const passed = await service.replay(record, { artifactId: recording.id });
  assert.equal(passed.result, "passed", JSON.stringify(passed));
  const verified = await service.artifact(record, { artifactId: passed.id });
  assert.deepEqual(verified.results, receipt.steps.map(({ type }, index) => ({ type, index: index + 1, passed: true })));
  assert.notEqual(passed.runId, first.id);
  run = service.current(record);
  assert.equal(await page("localStorage.getItem('only-original-context')"), null);
  assert.equal(await page("display.textContent"), "sample");
  changed = true;
  const failed = await service.replay(record, { artifactId: recording.id });
  assert.equal(failed.result, "failed");
  assert.match(failed.failure, /Screenshot differs/);
  const rejected = await service.artifact(record, { artifactId: failed.id });
  assert.equal(rejected.results.at(-1)?.type, "screenshot");
  assert.equal(rejected.results.at(-1)?.passed, false);
  assert.equal(canaryHits, 0);
  assert((await service.artifacts(record)).some((item) => item.id === failed.id));
  report.recording = { id: recording.id, steps: receipt.steps.length };
  report.replay = { passed: passed.id, failed: failed.id, screenshot: capture.id, isolated: true,
    orderedStepsVerified: verified.results.length, changedScreenshotRejected: true };
  await service.navigate(record, { url: origin + "/retire" });
  const retiring = service.current(record).webContents;
  const detachedPartition = retiring.session;
  await retiring.executeJavaScript("navigator.serviceWorker.register('/preview-worker.js').then(() => navigator.serviceWorker.ready)" +
    ".then((worker) => worker.active.postMessage('start'))");
  await until(() => workerStarted, Boolean, "Fixture worker received the background action");
  assert(service.close(record));
  await until(() => retiring.isDestroyed(), Boolean, "Preview WebContents destroyed");
  await assert.rejects(detachedPartition.fetch(origin + "/retired-session"), /ERR_BLOCKED_BY_CLIENT/);
  await assert.rejects(detachedPartition.fetch(canary + "/retired-session"), /ERR_BLOCKED_BY_CLIENT/);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(requestsAfterClose, 0);
  assert.equal(canaryHits, 0);
  report.teardown = { workerStarted, requestsAfterClose, canaryHits, detachedPartitionDenied: true };
  report.ok = true;
}

main().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(() => {
  service?.dispose();
  owner?.destroy();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  app.exit(report.ok ? 0 : 1);
});
