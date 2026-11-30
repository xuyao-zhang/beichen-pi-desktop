"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { pickExpression } = require("./helpers/kit-select.cjs");

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-g04-g06-electron-"));
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const userData = path.join(root, "user-data");
const sessionData = path.join(root, "session-data");
for (const directory of [project, agent, userData, sessionData]) fs.mkdirSync(directory);
const untouched = path.join(userData, "prior-user-data.bin");
const untouchedBytes = Buffer.from([0, 13, 10, 255, 17, 42]);
fs.writeFileSync(untouched, untouchedBytes);

const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "no-global-config") };
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}
function commit(cwd, file, content, message) {
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, "add", "--", file);
  git(cwd, "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

git(project, "init", "--initial-branch=main");
git(project, "config", "user.name", "G04 G06 Electron Fixture");
git(project, "config", "user.email", "g04-g06-fixture@invalid");
git(project, "config", "core.autocrlf", "false");
fs.writeFileSync(path.join(project, "shared.txt"), "base value\n");
fs.writeFileSync(path.join(project, "previous.txt"), "previous committed data\n");
const base = (function () {
  git(project, "add", "--", "shared.txt", "previous.txt");
  git(project, "commit", "-m", "Initial protected project data");
  return git(project, "rev-parse", "HEAD");
})();

const modelServer = http.createServer((_request, response) => {
  modelRequests++;
  response.writeHead(501).end();
});
let modelRequests = 0;
let rendererRequests = 0;
let window;
let exitCode = 0;

app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "app-data"));
for (const directory of [app.getPath("home"), app.getPath("appData")]) fs.mkdirSync(directory);
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_SESSION_DIR = path.join(agent, "sessions");
process.argv.push("--capture-locale=en");

async function until(check, description, timeout = 18_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  const body = window && !window.isDestroyed() ? await window.webContents.executeJavaScript("document.body?.innerText") : "";
  throw new Error(description + "\n" + body);
}

function buttonQuery(selector, label, occurrence = 0) {
  return `(() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter((node) =>
    node.textContent.trim() === ${JSON.stringify(label)} || node.getAttribute("aria-label") === ${JSON.stringify(label)})[${occurrence}] ?? null)()`;
}

async function click(selector, label, occurrence = 0) {
  const ok = await window.webContents.executeJavaScript(`(() => {
    const item = ${buttonQuery(selector, label, occurrence)};
    if (!item || item.disabled) return false;
    item.click(); return true;
  })()`);
  if (!ok) {
    const body = await window.webContents.executeJavaScript("document.body?.innerText || ''");
    throw new Error("UI button: " + label + "\n" + body);
  }
}

async function write(selector, value) {
  const ok = await window.webContents.executeJavaScript(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    if (!field) return false;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
    if (!setter) return false;
    setter.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    return true;
  })()`);
  assert(ok, "UI field: " + selector);
}

async function capture(name) {
  await window.webContents.executeJavaScript("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const image = await window.webContents.capturePage();
  assert(!image.isEmpty());
  fs.writeFileSync(path.join(root, name), image.toPNG());
}

async function verify() {
  await new Promise((resolve, reject) => modelServer.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve()));
  const endpoint = "http://127.0.0.1:" + modelServer.address().port + "/v1";
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: endpoint, api: "openai-completions", apiKey: "offline-fixture", models: [
      { id: "offline", name: "Offline Fixture", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512 },
    ],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(userData, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" } }));

  const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
  const registry = createWorktreeService({ stateDir: path.join(userData, "workbench", "workspace") });
  const worktree = await registry.create({ cwd: project, title: "G04 G06 Rebase Verification" });
  const taskCwd = worktree.cwd;
  assert.equal(git(taskCwd, "rev-parse", "HEAD"), base);
  fs.writeFileSync(path.join(taskCwd, "shared.txt"), "task selected resolution\n");
  fs.writeFileSync(path.join(taskCwd, "task-one.txt"), "first task commit data\n");
  git(taskCwd, "add", "--", "shared.txt", "task-one.txt");
  git(taskCwd, "commit", "-m", "Task commit one");
  const taskOne = git(taskCwd, "rev-parse", "HEAD");
  const taskTwo = commit(taskCwd, "task-two.txt", "second task commit data\n", "Task commit two");

  git(project, "checkout", "main");
  fs.writeFileSync(path.join(project, "shared.txt"), "newer target resolution\n");
  fs.writeFileSync(path.join(project, "target-only.txt"), "preserve newer target file\n");
  fs.writeFileSync(path.join(project, "previous.txt"), "previous committed data, advanced\n");
  git(project, "add", "--", "shared.txt", "target-only.txt", "previous.txt");
  git(project, "commit", "-m", "Newer target with prior data");
  const selectedTarget = git(project, "rev-parse", "HEAD");
  assert.notEqual(selectedTarget, base);

  const { build } = await import("vite");
  await build({ root: __dirname + "/..", configFile: path.join(__dirname, "..", "vite.config.ts"), logLevel: "error" });
  require("../electron/main.cjs");
  window = await until(() => BrowserWindow.getAllWindows()[0], "Normal Electron Workbench window");
  window.setBounds({ x: 40, y: 40, width: 1250, height: 900 });
  window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => {
    rendererRequests++;
    callback({ cancel: true });
  });
  await until(() => window.webContents.executeJavaScript("typeof window.beichen?.workspaceLifecycle?.create === 'function' && !!document.querySelector('.wb-view-switch')"),
    "Actual Workbench bridge and Worktree UI");
  assert.equal(await window.webContents.executeJavaScript("typeof require"), "undefined");

  const gpuInfo = await app.getGPUInfo("complete");
  const renderer = gpuInfo.auxAttributes.glRenderer;
  const composing = app.getGPUFeatureStatus().gpu_compositing;
  const requiredGpu = process.env.BEICHEN_EXPECT_WORKTREE_GPU || "NVIDIA GeForce RTX 5080";
  assert(renderer.includes(requiredGpu), renderer);
  assert(gpuInfo.gpuDevice.some((device) => device.active && device.vendorId === 0x10de));
  assert.match(composing, /^enabled/);

  const inspectorOpen = await window.webContents.executeJavaScript("Boolean(document.querySelector('#wb-inspector') && !document.querySelector('#wb-inspector').hidden)");
  void inspectorOpen;
  await window.webContents.executeJavaScript(shellUi.openPanel("Worktrees"));
  const selectedWorktree = await until(() => window.webContents.executeJavaScript(`
    document.querySelector('.wb-lifecycle .wb-select[aria-label="Select a worktree"]')?.dataset.value === ${JSON.stringify(worktree.workspaceId)}`),
    "Registered Worktree visible in normal UI");
  assert(selectedWorktree);
  const selectedId = await window.webContents.executeJavaScript("document.querySelector('.wb-lifecycle .wb-select[aria-label=\"Select a worktree\"]')?.dataset.value");
  assert.equal(selectedId, worktree.workspaceId);
  await until(() => window.webContents.executeJavaScript(`(() => {
    const item = ${buttonQuery(".wb-lifecycle > .wb-lifecycle-actions button", "Integrate changes")};
    return Boolean(item && !item.disabled && document.querySelector('.wb-lifecycle')?.getAttribute('aria-busy') === 'false');
  })()`), "Worktree Git status enables integration controls");
  await click(".wb-lifecycle > .wb-lifecycle-actions button", "Integrate changes");
  await until(() => window.webContents.executeJavaScript(pickExpression(".wb-lifecycle-form .wb-select", "rebase")), "Choose the rebase strategy");
  await click(".wb-lifecycle-form button[type=submit]", "Prepare integration");

  const pending = await until(async () => {
    const rows = await window.webContents.executeJavaScript(`window.beichen.workspaceLifecycle.mergeList({workspaceId:${JSON.stringify(worktree.workspaceId)}})`);
    const merge = rows.find((item) => item.phase === "conflicts");
    if (merge) return await window.webContents.executeJavaScript(`window.beichen.workspaceLifecycle.mergeStatus({mergeId:${JSON.stringify(merge.mergeId)}})`);
    return undefined;
  }, "Real conflict visible in normal Worktree UI");
  assert.equal(pending.strategy, "rebase");
  assert.equal(pending.phase, "conflicts");
  assert.equal(pending.targetHead, selectedTarget);
  assert.deepEqual(pending.conflicts, [{ path: "shared.txt", base: true, target: true, task: true }]);
  assert.equal(git(pending.cwd, "ls-files", "--unmerged").split("\n").length, 3);
  await until(() => window.webContents.executeJavaScript(`(() => {
    const item = ${buttonQuery(".wb-lifecycle-conflicts button", "Use task")};
    return Boolean(item && !item.disabled);
  })()`), "Conflict choices appear in the Worktree UI");
  await capture("g04-conflict.png");

  await click(".wb-lifecycle-conflicts button", "Use task");
  await until(() => window.webContents.executeJavaScript("document.querySelector('.wb-lifecycle-receipt [data-phase=conflicts]')?.textContent === 'Conflicts' && !document.querySelector('.wb-lifecycle-conflicts')"),
    "UI resolution removes unresolved conflict");
  assert.equal(git(pending.cwd, "ls-files", "--unmerged"), "");
  assert.equal(git(pending.cwd, "show", ":shared.txt"), "task selected resolution");
  await capture("g04-resolved-index.png");
  await click(".wb-lifecycle-receipt .wb-lifecycle-actions button", "Continue integration");

  const ready = await until(async () => {
    const rows = await window.webContents.executeJavaScript(`window.beichen.workspaceLifecycle.mergeList({workspaceId:${JSON.stringify(worktree.workspaceId)}})`);
    return rows.find((item) => item.phase === "ready");
  }, "Rebase continues to a reviewed result");
  assert.equal(ready.targetHead, selectedTarget);
  assert.equal(git(ready.cwd, "rev-parse", "HEAD"), ready.resultHead);
  assert.equal(git(ready.cwd, "merge-base", "--is-ancestor", selectedTarget, ready.resultHead), "");
  assert.equal(git(ready.cwd, "rev-list", "--count", selectedTarget + ".." + ready.resultHead), "2");
  assert.equal(git(ready.cwd, "log", "--reverse", "--format=%s", selectedTarget + ".." + ready.resultHead), "Task commit one\nTask commit two");
  assert.equal(fs.readFileSync(path.join(ready.cwd, "shared.txt"), "utf8"), "task selected resolution\n");
  assert.equal(fs.readFileSync(path.join(ready.cwd, "target-only.txt"), "utf8"), "preserve newer target file\n");
  assert.equal(fs.readFileSync(path.join(ready.cwd, "previous.txt"), "utf8"), "previous committed data, advanced\n");
  await capture("g06-ready-rebase.png");

  await until(() => window.webContents.executeJavaScript(`(() => {
    const item = ${buttonQuery(".wb-lifecycle-receipt .wb-lifecycle-actions button", "Apply to target")};
    return Boolean(item && !item.disabled);
  })()`), "Reviewed Rebase result appears in the Worktree UI");
  await click(".wb-lifecycle-receipt .wb-lifecycle-actions button", "Apply to target");
  await click(".wb-lifecycle-form button[type=submit]", "Apply to target");
  const applied = await until(async () => {
    const rows = await window.webContents.executeJavaScript(`window.beichen.workspaceLifecycle.mergeList({workspaceId:${JSON.stringify(worktree.workspaceId)}})`);
    return rows.find((item) => item.mergeId === ready.mergeId && item.phase === "applied");
  }, "UI applied the reviewed Rebase result");
  assert.equal(applied.resultHead, ready.resultHead);
  await until(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.wb-lifecycle-receipt [data-phase=applied]'))"),
    "Applied receipt appears in the Worktree UI");
  assert.equal(git(project, "symbolic-ref", "HEAD"), "refs/heads/main");
  assert.equal(git(project, "rev-parse", "HEAD"), ready.resultHead);
  assert.equal(git(project, "rev-parse", "HEAD~2"), selectedTarget);
  assert.equal(git(project, "rev-list", "--count", selectedTarget + "..HEAD"), "2");
  assert.equal(git(project, "log", "--reverse", "--format=%s", selectedTarget + "..HEAD"), "Task commit one\nTask commit two");
  assert.equal(fs.readFileSync(path.join(project, "shared.txt"), "utf8"), "task selected resolution\n");
  assert.equal(fs.readFileSync(path.join(project, "task-one.txt"), "utf8"), "first task commit data\n");
  assert.equal(fs.readFileSync(path.join(project, "task-two.txt"), "utf8"), "second task commit data\n");
  assert.equal(fs.readFileSync(path.join(project, "target-only.txt"), "utf8"), "preserve newer target file\n");
  assert.equal(fs.readFileSync(path.join(project, "previous.txt"), "utf8"), "previous committed data, advanced\n");
  assert.equal(git(taskCwd, "rev-parse", "HEAD"), taskTwo);
  assert.equal(git(taskCwd, "rev-parse", "HEAD~2"), base);
  assert.equal(fs.readFileSync(path.join(taskCwd, "shared.txt"), "utf8"), "task selected resolution\n");
  assert.deepEqual(fs.readFileSync(untouched), untouchedBytes);
  await capture("g06-applied-rebase.png");

  assert.equal(rendererRequests, 0);
  assert.equal(modelRequests, 0);
  const report = { root, project, taskCwd, workspaceId: worktree.workspaceId, mergeId: ready.mergeId,
    base, target: selectedTarget, taskCommits: [taskOne, taskTwo], result: ready.resultHead,
    conflictResolvedThroughUi: true, indexStagesCleared: true, preservedUserData: true,
    gpu: renderer, gpuCompositing: composing, rendererRequests, modelRequests };
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

app.on("will-quit", () => { if (exitCode) app.exit(exitCode); });
app.whenReady().then(verify).catch((error) => { exitCode = 1; console.error(error); })
  .finally(async () => {
    if (window && !window.isDestroyed()) window.destroy();
    if (modelServer.listening) await new Promise((resolve) => modelServer.close(resolve));
    app.quit();
  });
