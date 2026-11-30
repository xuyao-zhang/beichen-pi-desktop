"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, ipcMain } = require("electron");
const { CodeReviewService } = require("../electron/code-review/service.cjs");
const { CodeReviewStore } = require("../electron/code-review/store.cjs");
const { registerCodeReviewIpc } = require("../electron/code-review/ipc.cjs");
const { WorkspaceReviewComments } = require("../electron/workspace/review-service.cjs");
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");

const repo = path.join(__dirname, "..");
const fixture = path.join(__dirname, "fixtures", "code-review-panel");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-code-review-electron-"));
const cwd = path.join(root, "source");
const userData = path.join(root, "data");
const sessionData = path.join(root, "browser");
const output = path.join(root, "ui");
for (const directory of [cwd, userData, sessionData]) fs.mkdirSync(directory);
app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");

const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: {
  ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
} });
let window;
let dispose;
let store;
let comments;

async function until(check, label) {
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    const found = await check();
    if (found) return found;
    await delay(30);
  }
  throw new Error(label + "\n" + await window.webContents.executeJavaScript("document.body.innerText"));
}

async function verify() {
  git("init", "--initial-branch=main");
  git("config", "core.autocrlf", "false");
  const source = path.join(cwd, "scoring.txt");
  fs.writeFileSync(source, "baseline\n");
  git("add", "scoring.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Baseline");
  fs.writeFileSync(source, "modified threshold\n");
  git("add", "scoring.txt");
  const statusBefore = git("status", "--porcelain=v1", "-z");
  const { build } = await import("vite");
  await build({ root: repo, configFile: path.join(repo, "vite.config.ts"), logLevel: "error",
    build: { outDir: output, sourcemap: false, rollupOptions: { input: path.join(fixture, "index.html") } },
  });
  window = new BrowserWindow({ show: false, width: 382, height: 720, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    preload: path.join(fixture, "preload.cjs"),
  } });
  const record = { window, config: { cwd, surface: "codex", routeTier: "full" } };
  let scope = { cwd, sessionId: "foreground-first" };
  store = new CodeReviewStore(path.join(userData, "review.sqlite"));
  comments = new WorkspaceReviewComments(path.join(userData, "comments.sqlite"));
  const service = new CodeReviewService({ store, comments, stateDirectory: userData });
  const calls = new Map();
  dispose = registerCodeReviewIpc({
    ipcMain: {
      handle: (channel, listener) => ipcMain.handle(channel, (...args) => {
        calls.set(channel, (calls.get(channel) ?? 0) + 1);
        return listener(...args);
      }),
      removeHandler: (channel) => ipcMain.removeHandler(channel),
    },
    recordForEvent: (event) => event.sender === window.webContents ? record : undefined,
    scopeForRecord: () => {
      const current = scope;
      return { ...current, assertCurrent: () => assert.equal(scope, current) };
    },
    getService: () => service,
    notify: () => window.webContents.send("code-review:changed"),
  });
  ipcMain.handle("code-review-fixture:scenario", (event, target) => {
    assert.equal(event.sender, window.webContents);
    assert.equal(target, "second");
    scope = { cwd, sessionId: "foreground-second" };
  });
  let networkRequests = 0;
  window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => {
    networkRequests++;
    callback({ cancel: true });
  });
  await window.loadFile(path.join(output, "tests", "fixtures", "code-review-panel", "index.html"));
  const js = (sourceText) => window.webContents.executeJavaScript(sourceText);
  const click = (label) => js("Array.from(document.querySelectorAll('button')).find((item) => item.textContent.trim() === " +
    JSON.stringify(label) + ").click()");
  async function capture(name) {
    await js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
    const frame = await window.webContents.capturePage();
    assert(!frame.isEmpty());
    const png = frame.toPNG();
    fs.writeFileSync(path.join(root, name), png);
    return png;
  }
  const gpu = await app.getGPUInfo("complete");
  const gpuRenderer = gpu.auxAttributes.glRenderer;
  const composing = app.getGPUFeatureStatus().gpu_compositing;
  if (process.env.BEICHEN_EXPECT_CODE_REVIEW_GPU) {
    assert(gpuRenderer.includes(process.env.BEICHEN_EXPECT_CODE_REVIEW_GPU), gpuRenderer);
    assert(gpu.gpuDevice.some((device) => device.active && device.vendorId === 0x10de));
    assert.match(composing, /^enabled/);
  }
  assert.equal(await js("typeof require + ',' + typeof process"), "undefined,undefined");
  await until(() => js("document.querySelector('.wb-code-review-capture .wb-select')?.dataset.value === 'staged'"), "Scoped slash capture intent");
  assert.deepEqual(await service.list(scope), []);
  await click("Capture diff");
  await until(() => js("document.querySelector('.wb-code-review-start textarea')?.value === 'Check the regression path'"), "Captured review draft");
  const [review] = await service.list(scope);
  assert.equal(review.state, "draft");
  assert.equal(review.selection.mode, "staged");
  assert.deepEqual(review.files.map(({ staged, path: filename }) => ({ staged, filename })), [{ staged: true, filename: "scoring.txt" }]);
  assert.equal(await js("document.querySelector('.wb-code-review-fingerprint').title"), review.fingerprint);
  assert.equal(await js("document.querySelector('.wb-code-review-fingerprint').textContent"), review.fingerprint.slice(0, 7));
  await click("scoring.txt");
  await until(() => js("document.querySelector('output').textContent.includes('scoring.txt')"), "Captured file pointer");
  assert.deepEqual(JSON.parse(await js("document.querySelector('output').textContent")), {
    path: "scoring.txt", staged: true, revision: review.files[0].revision,
  });
  const draftFrame = await capture("draft.png");

  // A deterministic recorded finding, constrained by the same durable worker grant and exact evidence checks as the Pi tool.
  const prepared = await service.prepareStart(scope, { id: review.id, fingerprint: review.fingerprint });
  const checkout = await createWorktreeService({ stateDir: userData }).create({ cwd, title: "Test reviewer", sessionId: prepared.missionId });
  const worker = { reviewId: review.id, missionId: prepared.missionId, taskId: "review-fixture", cwd: checkout.cwd, sessionId: "review-worker" };
  worker.token = store.bindWorker(worker);
  store.activate(worker);
  const [file] = store.workerSnapshot(worker).files;
  const [hunk] = file.hunks;
  const line = hunk.lines.find((entry) => entry.text === "modified threshold");
  store.publish(worker, { fileId: file.id, revision: file.revision, hunkId: hunk.id, side: "new", line: line.newLine, quote: line.text,
    severity: "medium", title: "Cover the threshold boundary", body: "Verify the new threshold at its lower bound." });
  store.settle(review.id, prepared.missionId, "completed");
  window.webContents.send("code-review:changed");

  await until(() => js("document.querySelector('.wb-code-review-findings strong')?.textContent === 'Cover the threshold boundary'"), "Persisted finding");
  await click("scoring.txt:1 · Staged");
  const anchored = await until(() => js("JSON.parse(document.querySelector('output').textContent || '{}').hunkId"), "Finding source anchor");
  assert.equal(anchored, hunk.id);
  assert.deepEqual(JSON.parse(await js("document.querySelector('output').textContent")), {
    path: "scoring.txt", staged: true, revision: file.revision, hunkId: hunk.id, side: "new", line: 1, quote: "modified threshold",
  });
  assert.deepEqual(await comments.list(cwd, { path: "scoring.txt", staged: true }), []);
  await click("Add as line comment");
  await until(() => js("document.querySelector('.wb-code-review-findings li small')?.textContent === 'Added to Diff'"), "Durable Diff comment");
  const [comment] = await comments.list(cwd, { path: "scoring.txt", staged: true });
  assert.equal(comment.lineText, "modified threshold");
  assert.equal(comment.hunkId, hunk.id);
  assert.notDeepEqual(await capture("findings.png"), draftFrame);

  await click("Second session");
  await until(() => js("document.querySelector('.wb-code-review h2')?.textContent === '代码审查'"), "Bilingual new session");
  assert.equal(await js("document.querySelector('.wb-code-review-findings')"), null);
  assert.deepEqual(await service.list(scope), []);
  await assert.rejects(js("window.fixtureReview.details({id:" + JSON.stringify(review.id) + "})"), /code_review_not_found/);
  assert.equal(networkRequests, 0);
  assert.equal(calls.get("code-review:start") ?? 0, 0);
  assert.equal(calls.get("code-review:attach-comment"), 1);
  assert.equal(git("status", "--porcelain=v1", "-z"), statusBefore);
  assert.equal(fs.readFileSync(source, "utf8"), "modified threshold\n");
  const report = { gpuRenderer, composing, capturedFiles: 1, verifiedAnchors: 1, comments: 1, networkRequests, nativeStarts: 0, root };
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

app.whenReady().then(verify).catch((error) => {
  process.exitCode = 1;
  console.error(error);
}).finally(async () => {
  await dispose?.();
  ipcMain.removeHandler("code-review-fixture:scenario");
  comments?.close();
  store?.close();
  window?.destroy();
  app.exit(process.exitCode ?? 0);
});
