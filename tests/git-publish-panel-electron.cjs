"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, ipcMain, safeStorage } = require("electron");
const { createGit, resolveGitExecutable } = require("../electron/git-publish/git.cjs");
const { GitCommitService } = require("../electron/git-publish/commit.cjs");
const { GitPushService } = require("../electron/git-publish/push.cjs");
const { GitHubPublicationService } = require("../electron/git-publish/github.cjs");
const { GitMessageService } = require("../electron/git-publish/message.cjs");
const { GithubCredentials, protectedGithubVault } = require("../electron/git-publish/github-credentials.cjs");
const { registerGitPublishIpc } = require("../electron/git-publish/ipc.cjs");

const repo = path.join(__dirname, "..");
const fixture = path.join(__dirname, "fixtures", "git-publish-panel");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-git-publish-electron-"));
const cwd = path.join(root, "source");
const bare = path.join(root, "bare-remote.git");
const data = path.join(root, "user");
const browser = path.join(root, "browser");
const stateDir = path.join(data, "publication");
const output = path.join(root, "ui");
for (const directory of [cwd, bare, data, browser]) fs.mkdirSync(directory);
app.setPath("userData", data);
app.setPath("sessionData", browser);
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");

let owner;
let server;
let dispose;
let commit;
let credentials;

async function until(check, label) {
  const deadline = Date.now() + 14_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(30);
  }
  throw new Error(label + "\n" + await owner.webContents.executeJavaScript("document.body.innerText"));
}

async function verify() {
  const git = createGit({ executable: await resolveGitExecutable(), configNoSystem: true, configGlobal: path.join(root, "unused-config") });
  const run = (args, options) => git(cwd, args, options);
  await run(["init", "--initial-branch=feature"]);
  await run(["config", "user.name", "Workbench Fixture"]);
  await run(["config", "user.email", "fixture@invalid"]);
  await run(["config", "core.autocrlf", "false"]);
  const selectedFile = path.join(cwd, "selected.txt");
  const independent = path.join(cwd, "unfinished.txt");
  fs.writeFileSync(selectedFile, "Baseline threshold\n");
  fs.writeFileSync(independent, "Independent baseline\n");
  await run(["add", "--", "selected.txt", "unfinished.txt"]);
  await run(["commit", "-qm", "Baseline"]);
  const base = (await run(["rev-parse", "HEAD"])).text();
  fs.writeFileSync(selectedFile, "Reviewed threshold\n");
  fs.writeFileSync(independent, "Independent live edits\n");
  await run(["add", "--", "selected.txt"]);
  await git(bare, ["init", "--bare"]);
  await run(["remote", "add", "test-local", bare]);
  await run(["remote", "add", "hosted", "https://github.com/test-team/git-publication.git"]);

  commit = new GitCommitService({ git, stateDir, workspaceStateDir: path.join(data, "workspace") });
  const token = "fixture_sealed_github_actor";
  credentials = new GithubCredentials(path.join(stateDir, "credentials.sqlite"), protectedGithubVault(safeStorage));
  credentials.configure({ cwd, owner: "test-team", repo: "git-publication", token, operations: ["pull-request", "checks"] });
  assert(!fs.readFileSync(path.join(stateDir, "credentials.sqlite-wal")).includes(token));
  let approvedHead = "";
  let modelCalls = 0;
  const apiCalls = [];
  const repoRoute = "/repos/test-team/git-publication";
  const commentLink = () => locator + repoRoute + "/issues/7/comments";
  server = http.createServer((request, response) => {
    if (request.url.startsWith("/model/")) { modelCalls++; response.writeHead(501).end(); return; }
    apiCalls.push([request.method, request.url]);
    const send = (code, result) => response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    if (request.headers.authorization !== "Bearer " + token) { send(401, {}); return; }
    if (request.url === repoRoute + "/git/ref/heads/main") { send(200, { ref: "refs/heads/main", object: { sha: base, type: "commit" } }); return; }
    if (request.url === repoRoute + "/git/ref/heads/feature") { send(200, { ref: "refs/heads/feature", object: { sha: approvedHead, type: "commit" } }); return; }
    if (request.method === "POST" && request.url === repoRoute + "/pulls") {
      const parts = [];
      request.on("data", (chunk) => parts.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
        const remote = { full_name: "test-team/git-publication" };
        send(201, { number: 7, ...body, html_url: "https://github.com/test-team/git-publication/pull/7",
          head: { ref: body.head, sha: approvedHead, repo: remote }, base: { ref: body.base, sha: base, repo: remote },
          comments_url: commentLink(), statuses_url: locator + repoRoute + "/statuses/" + approvedHead });
      });
      return;
    }
    if (request.url === repoRoute + "/commits/" + approvedHead + "/check-runs?filter=latest&per_page=50") {
      send(200, { total_count: 1, check_runs: [{ id: 2, head_sha: approvedHead, name: "Windows CI", status: "completed", conclusion: "failure" }] }); return;
    }
    if (request.url === repoRoute + "/commits/" + approvedHead + "/status?per_page=50") {
      send(200, { sha: approvedHead, state: "pending", total_count: 0, statuses: [] }); return;
    }
    send(404, {});
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const locator = "http://127.0.0.1:" + server.address().port;
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const modelsPath = path.join(stateDir, "fixture-models.json");
  fs.writeFileSync(modelsPath, JSON.stringify({ providers: { "git-fixture": { api: "openai-completions",
    baseUrl: locator + "/model/v1", apiKey: "offline-fixture", models: [
      { id: "office-review", name: "Offline reviewer", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 1024 },
    ],
  } } }));
  const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(stateDir, "fixture-auth.json"),
    modelsStorePath: path.join(stateDir, "fixture-cache.json"), allowModelNetwork: false, refreshOnCreate: false });
  const message = new GitMessageService({ commit, getModelRuntime: () => runtime });
  const push = new GitPushService({ git, store: commit.store, stateDir, allowLocalRemote: (candidate) => candidate === bare });
  const github = new GitHubPublicationService({ git, store: commit.store, credentials, apiBase: locator, allowLoopback: true });
  const { build } = await import("vite");
  await build({ root: repo, configFile: path.join(repo, "vite.config.ts"), logLevel: "error",
    build: { outDir: output, sourcemap: false, rollupOptions: { input: path.join(fixture, "index.html") } } });
  owner = new BrowserWindow({ show: false, width: 460, height: 780, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(fixture, "preload.cjs"),
  } });
  const record = { window: owner, config: { cwd, surface: "codex", routeTier: "full" } };
  let scope = { cwd, sessionId: "authoritative-session-1" };
  dispose = registerGitPublishIpc({ ipcMain, commit, push, github, message,
    recordForEvent: (event) => event.sender === owner.webContents ? record : undefined,
    scopeForRecord: () => {
      const selected = scope;
      return { ...selected, assertCurrent() { assert.equal(scope, selected); } };
    },
    notify: () => owner.webContents.send("git-publish:changed"),
  });
  ipcMain.handle("git-publish-fixture:switch", (event) => {
    assert.equal(event.sender, owner.webContents);
    scope = { cwd, sessionId: "authoritative-session-2" };
  });
  let rendererNetwork = 0;
  owner.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => {
    rendererNetwork++;
    callback({ cancel: true });
  });
  const entry = path.join(output, "tests", "fixtures", "git-publish-panel", "index.html");
  await owner.loadFile(entry);
  const js = (code) => owner.webContents.executeJavaScript(code);
  const button = (label) => "Array.from(document.querySelectorAll('button')).find((item) => item.textContent.trim() === " + JSON.stringify(label) + ")";
  const click = async (label) => assert(await js("(() => { const item = " + button(label) +
    "; if (!item || item.disabled) return false; item.click(); return true; })()"), label);
  const write = (selector, value) => js("(() => { const field = document.querySelector(" + JSON.stringify(selector) + "); " +
    "Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field," + JSON.stringify(value) + "); " +
    "field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', {bubbles:true})); })()");
  const status = (text) => until(() => js("document.querySelector('.wb-git-publish')?.innerText.includes(" + JSON.stringify(text) + ")"), text);
  const option = (selector, value) => until(() => js("Array.from(document.querySelector(" + JSON.stringify(selector) +
    ")?.options ?? []).some((item) => item.value === " + JSON.stringify(value) + ")"), "Available option");
  async function capture(name) {
    await js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
    const frame = await owner.webContents.capturePage();
    assert(!frame.isEmpty());
    fs.writeFileSync(path.join(root, name), frame.toPNG());
  }
  const gpu = await app.getGPUInfo("complete");
  const renderer = gpu.auxAttributes.glRenderer;
  const composing = app.getGPUFeatureStatus().gpu_compositing;
  if (process.env.BEICHEN_EXPECT_GIT_PUBLISH_GPU) {
    assert(renderer.includes(process.env.BEICHEN_EXPECT_GIT_PUBLISH_GPU), renderer);
    assert(gpu.gpuDevice.some((device) => device.active && device.vendorId === 0x10de));
    assert.match(composing, /^enabled/);
  }
  assert.equal(await js("typeof process + ',' + typeof require"), "undefined,undefined");
  await status("Git publication");
  await click("Preview message draft");
  await status("git-fixture / office-review");
  assert.equal(modelCalls, 0);
  assert.equal(await js(button("Generate with selected model") + "?.disabled"), false);
  const stage = ".wb-git-publish-commit textarea";
  await write(stage, "Fix reviewed threshold");
  await click("Review staged commit");
  await until(() => js("Boolean(" + button("Create commit") + ")"), "Commit preview ready");
  assert.equal((await run(["rev-parse", "HEAD"])).text(), base);
  await write(stage, "An edited proposal");
  assert.equal(await js(button("Create commit") + "?.disabled"), true);
  await write(stage, "Fix reviewed threshold");
  await capture("reviewed-commit.png");
  await click("Create commit");
  await status("Commit SHA");
  approvedHead = (await run(["rev-parse", "HEAD"])).text();
  assert.notEqual(approvedHead, base);
  assert.equal((await run(["show", "-s", "--format=%s", "HEAD"])).text(), "Fix reviewed threshold");
  assert.equal(fs.readFileSync(independent, "utf8"), "Independent live edits\n");

  await click("Push");
  await write("form select", "test-local");
  await write("form input", "verified/only");
  await click("Preview push");
  await status("refs/heads/verified/only");
  assert.equal((await git(bare, ["show-ref"], { allowed: [0, 1] })).code, 1);
  await click("Push approved commit");
  await status("Branch created");
  assert.equal((await git(bare, ["show-ref"])).text(), approvedHead + " refs/heads/verified/only");

  await click("Pull request");
  await write("form select", "hosted");
  await write("form label:nth-child(3) input", "main");
  await write("form label:nth-child(4) input", "Review fixed threshold");
  await write("form textarea", "Reviewed and staged via the fixture.");
  await click("Preview pull request");
  await until(() => js("Boolean(" + button("Create pull request") + ")"), "Pull request preview ready");
  assert.equal(apiCalls.length, 0);
  await click("Create pull request");
  await status("Pull request #7");
  assert.equal(apiCalls.filter(([method]) => method === "POST").length, 1);
  await click("Comments");
  assert.equal(await js("document.querySelector('output').textContent"), commentLink());

  await click("Checks");
  await write("form label:nth-child(1) select", "pull");
  const pullId = await until(() => js("window.fixtureGit.history().then((entries) => entries.find((item) => item.kind === 'pull-request' && item.status === 'applied')?.id)"), "Saved pull request");
  await option("form label:nth-child(2) select", pullId);
  await write("form label:nth-child(2) select", pullId);
  await click("Preview check refresh");
  await status(approvedHead);
  assert.equal(apiCalls.length, 3);
  await click("Fetch checks");
  await status("Windows CI");
  assert.equal(await js("document.querySelector('[data-check-state=failure]')?.textContent"), "failure");
  await capture("verified-checks.png");
  const count = apiCalls.length;
  const checksId = await js("window.fixtureGit.history().then((entries) => entries.find((entry) => entry.kind === 'checks')?.id)");
  await owner.loadFile(entry);
  await status("Publication history");
  await option(".wb-git-publish > label select", checksId);
  await write(".wb-git-publish > label select", checksId);
  await status("Windows CI");
  assert.equal(apiCalls.length, count);
  assert.equal(await js("document.body.innerText.includes(" + JSON.stringify(token) + ")"), false);
  await click("Second session");
  await status("Git 发布");
  assert.deepEqual(await js("window.fixtureGit.history()"), []);
  assert.equal(await js("Boolean(document.querySelector('.wb-git-publish-record'))"), false);
  assert.equal(rendererNetwork, 0);
  assert.equal(modelCalls, 0);
  const report = { renderer, composing, bareCommit: approvedHead, prNumber: 7, verifiedChecks: 1, gitHubHttpCalls: count,
    rendererNetwork, modelCalls, durableReopen: true, root };
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

let exitCode = 0;
app.whenReady().then(verify).catch((error) => {
  console.error(error);
  exitCode = 1;
}).finally(async () => {
  await dispose?.();
  ipcMain.removeHandler("git-publish-fixture:switch");
  owner?.destroy();
  if (server) await new Promise((resolve) => server.close(resolve));
  credentials?.close();
  commit?.store.close();
  app.exit(exitCode);
});
