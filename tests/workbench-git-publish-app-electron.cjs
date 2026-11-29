"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Real-app verification of Git publication in the Code inspector: launches the actual Electron main process with an
// isolated profile, Pi agent directory (PI_OFFLINE=1) and Git fixture, then drives the production UI.
// Network policy: renderer HTTP(S) is blocked; main-process fetch may reach only the two loopback fixtures below;
// the hosted remote is never pushed to; GitHub REST goes to a loopback fixture injected through the test-only
// module seam installed here before main.cjs loads (the production path never constructs it with a loopback base).
//   node_modules/electron/dist/electron.exe tests/workbench-git-publish-app-electron.cjs --require-RTX5080 [--reuse-build]

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, safeStorage, shell } = require("electron");

const repo = path.join(__dirname, "..");
const requireGpu = process.argv.includes("--require-RTX5080");
const reuseBuild = process.argv.includes("--reuse-build");
const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(temp, "beichen-git-publish-app-")));
assert.equal(path.dirname(root), temp);
const profile = path.join(root, "app");
const sessionData = path.join(root, "chromium");
const project = path.join(root, "project");
const bare = path.join(root, "remote.git");
const agent = path.join(root, "agent");
const histories = path.join(agent, "sessions", "fixture");
const home = path.join(root, "home");
const hooks = path.join(root, "no-hooks");
for (const directory of [profile, sessionData, project, bare, histories, home, hooks, path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
const publishState = path.join(profile, "workbench", "git-publish");
const workspaceState = path.join(profile, "workbench", "workspace");
const helper = path.join(repo, "output", "native", "beichen-windows-sandbox.exe");
const token = "fixture_sealed_github_actor_0001";
const sessionA = "6a1f0f43-2c5e-4c2b-9d0e-5f7ad1a0c001";
const sessionB = "6a1f0f43-2c5e-4c2b-9d0e-5f7ad1a0c002";
const titleA = "Publish session A";
const titleB = "Publish session B";
const fileA = path.join(histories, sessionA + ".jsonl");
const fileB = path.join(histories, sessionB + ".jsonl");
const report = { root, modelRequests: 0, rendererRequests: 0, foreignFetches: [], openedExternal: [], githubCalls: [], steps: [] };

// Git (fixture and app) never reads the developer's global configuration.
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), GIT_TERMINAL_PROMPT: "0" };
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const gitCode = (cwd, ...args) => {
  try { git(cwd, ...args); return 0; } catch (error) { return error.status; }
};

app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.setPath("home", home);
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, created) => { created.show = () => {}; });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

// ── Test-only seams (installed before main.cjs loads; production never runs this file) ─────────────────────────
// 1. Main-process fetch may reach only the loopback fixtures.
const loopbackOrigins = new Set();
const nativeFetch = globalThis.fetch;
globalThis.fetch = function guardedFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!loopbackOrigins.has(url.origin)) {
    report.foreignFetches.push(url.origin);
    return Promise.reject(new Error("Fixture blocks non-loopback fetch"));
  }
  return nativeFetch.call(this, input, init);
};
// 2. External links are recorded instead of opening a browser.
shell.openExternal = async (url) => { report.openedExternal.push(url); };
// 3. Native Git calls can be held at an exact step so Stop and session changes land before the last write.
const gates = [];
function gate(match, skip = 0) {
  const entry = { match, skip, seen: Promise.withResolvers(), release: Promise.withResolvers(), args: undefined };
  gates.push(entry);
  return entry;
}
const gitModule = require("../electron/git-publish/git.cjs");
const createGit = gitModule.createGit;
gitModule.createGit = (options) => {
  const run = createGit(options);
  return async (cwd, args, extra) => {
    const held = gates.find((entry) => !entry.args && entry.match(args) && entry.skip-- <= 0);
    if (held) {
      held.args = args;
      held.seen.resolve(args);
      await held.release.promise;
    }
    return run(cwd, args, extra);
  };
};
// 4. GitHub REST goes to the loopback fixture (allowLoopback exists only for this seam and the unit tests).
let githubOrigin;
const githubModule = require("../electron/git-publish/github.cjs");
const GitHubPublicationService = githubModule.GitHubPublicationService;
githubModule.GitHubPublicationService = class LoopbackGitHubPublication extends GitHubPublicationService {
  constructor(options) { super({ ...options, apiBase: githubOrigin, allowLoopback: true }); }
};

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────
function seedSession(target, id, title) {
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: project },
    { type: "model_change", id: "model-initial", parentId: null, timestamp, provider: "fixture", modelId: "offline" },
    { type: "thinking_level_change", id: "thinking-initial", parentId: "model-initial", timestamp, thinkingLevel: "off" },
    { type: "message", id: "message-initial", parentId: "thinking-initial", timestamp,
      message: { role: "user", timestamp: now, content: [{ type: "text", text: title }] } },
  ];
  fs.writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

git(project, "init", "--initial-branch=feature");
for (const [key, value] of [["user.name", "Publication Fixture"], ["user.email", "publication-fixture@invalid"],
  ["core.autocrlf", "false"], ["commit.gpgSign", "false"], ["core.hooksPath", hooks]]) git(project, "config", key, value);
const selected = path.join(project, "selected.txt");
const unfinished = path.join(project, "unfinished.txt");
fs.writeFileSync(selected, "Baseline threshold\n");
fs.writeFileSync(unfinished, "Independent baseline\n");
git(project, "add", "--", "selected.txt", "unfinished.txt");
git(project, "commit", "-qm", "Baseline");
const base = git(project, "rev-parse", "HEAD");
fs.writeFileSync(selected, "Reviewed threshold\n");
fs.writeFileSync(unfinished, "Independent live edits\n");
git(project, "add", "--", "selected.txt");
git(bare, "init", "--bare", "-q");
git(project, "remote", "add", "test-local", bare);
git(project, "remote", "add", "hosted", "https://github.com/test-team/git-publication.git");
let approvedHead = "";

const modelServer = http.createServer((_request, response) => { report.modelRequests++; response.writeHead(501).end(); });
let githubHold;
const repoRoute = "/repos/test-team/git-publication";
const githubServer = http.createServer(async (request, response) => {
  report.githubCalls.push([request.method, request.url]);
  if (githubHold && !githubHold.hit) {
    githubHold.hit = true;
    githubHold.seen.resolve();
    await githubHold.release.promise;
  }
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
        comments_url: githubOrigin + repoRoute + "/issues/7/comments", statuses_url: githubOrigin + repoRoute + "/statuses/" + approvedHead });
    });
    return;
  }
  const failed = { id: 2, head_sha: approvedHead, name: "Windows CI", status: "completed", conclusion: "failure" };
  if (request.url === repoRoute + "/commits/" + approvedHead + "/check-runs?filter=latest&per_page=50") {
    send(200, { total_count: 1, check_runs: [failed] }); return;
  }
  if (request.url === repoRoute + "/commits/" + approvedHead + "/status?per_page=50") {
    send(200, { sha: approvedHead, state: "pending", total_count: 0, statuses: [] }); return;
  }
  if (request.url === repoRoute + "/check-runs/2") { send(200, failed); return; }
  if (request.url === repoRoute + "/check-runs/2/annotations?per_page=16") {
    const line = { path: "selected.txt", start_line: 1, end_line: 1, annotation_level: "failure",
      title: "Threshold assertions", message: "Fixture failure at the committed threshold." };
    send(200, [line, { ...line, path: ".ssh/hidden.txt" }]); return;
  }
  send(404, {});
});

let window;
const js = (source, gesture = false) => window.webContents.executeJavaScript(source, gesture);
const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");

async function until(read, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (value) return value;
    await delay(40);
  }
  const body = window && !window.isDestroyed() ? await js("document.querySelector('.wb-git-publish-host')?.innerText ?? document.body?.innerText") : "";
  throw new Error(label + " " + JSON.stringify(value) + "\n" + body);
}

const PANEL = ".wb-git-publish-host";
const findButton = (scope, label) => evaluate((query, text) => {
  const item = [...document.querySelectorAll(query + " button")].find((node) => node.textContent.trim() === text);
  return item ? { disabled: item.disabled } : null;
}, scope, label);
async function click(label, scope = PANEL) {
  await until(() => evaluate((query, text) => {
    const item = [...document.querySelectorAll(query + " button")].find((node) =>
      (node.textContent.trim() === text || node.getAttribute("aria-label") === text) && node.getAttribute("aria-disabled") !== "true");
    item?.click();
    return Boolean(item);
  }, scope, label), "Button " + label);
}
async function write(selector, value) {
  const ok = await evaluate((query, text) => {
    const field = document.querySelector(query);
    if (!field) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, text);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    return true;
  }, selector, value);
  assert(ok, "Field " + selector);
}
const panelText = () => js(`document.querySelector(${JSON.stringify(PANEL)})?.innerText ?? ""`);
const shows = (text, label = text, timeout) => until(async () => (await panelText()).includes(text), "Panel text " + label, timeout);
const option = (selector, value) => until(() => evaluate((query, wanted) =>
  [...(document.querySelector(query)?.options ?? [])].some((item) => item.value === wanted && item.getAttribute("aria-disabled") !== "true"), selector, value), "Option " + value);
// Renderer API calls report the real rejection text instead of executeJavaScript's generic failure.
async function api(expression) {
  const result = await js(`Promise.resolve().then(() => ${expression}).then((value) => ({ value }), (error) => ({ error: String(error?.message ?? error) }))`);
  if (Object.hasOwn(result, "error")) throw new Error(result.error);
  return result.value;
}
const publication = () => api("window.beichen.gitPublish.history()");
const state = () => js("window.beichen.command({type:'get_state'})");
async function realClick(selector) {
  const box = await evaluate((query) => {
    const item = document.querySelector(query);
    if (!item) return null;
    item.scrollIntoView({ block: "center" });
    const { x, y, width, height } = item.getBoundingClientRect();
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  }, selector);
  assert(box, "Clickable " + selector);
  for (const type of ["mouseDown", "mouseUp"]) window.webContents.sendInputEvent({ type, x: box.x, y: box.y, button: "left", clickCount: 1 });
}
async function capture(name) {
  await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
  await window.webContents.capturePage();
  await delay(120);
  const image = await window.webContents.capturePage();
  assert(!image.isEmpty());
  fs.writeFileSync(path.join(root, name), image.toPNG());
}
async function stop() {
  const generation = await js("window.beichen.stopWorkbenchRun().then(() => true)");
  assert.equal(generation, true);
}
async function selectSession(title, id) {
  await until(() => evaluate((label) => {
    const item = [...document.querySelectorAll(".wb-session-open")].find((node) => node.title.startsWith(label) && node.getAttribute("aria-disabled") !== "true");
    item?.click();
    return Boolean(item);
  }, title), "Session " + title);
  await until(async () => (await state())?.sessionId === id, "Native session " + id);
}
async function openPublishTab() {
  await until(() => js("Boolean(document.querySelector('.shell-command-button'))"), "Command center trigger");
  await js("document.querySelector('.shell-command-button').click()");
  await until(() => evaluate(() => {
    const item = [...document.querySelectorAll(".wb-command-option")].find((node) => node.textContent.includes("Git publication"));
    item?.click();
    return Boolean(item);
  }), "Ctrl+K Git publication command");
  await until(() => js("Boolean(document.querySelector('.wb-git-publish-host .wb-git-publish'))"), "Lazily mounted Git publication tab");
  // The inspector is a dock: each group's active tab is a role=tab with aria-selected.
  await until(() => js("[...document.querySelectorAll('.wb-inspector-tabs [role=tab][aria-selected=true]')].some((tab) => tab.textContent === 'Git publication')"),
    "Publish inspector tab selected");
}
const head = (cwd = project) => git(cwd, "rev-parse", "HEAD");
// A preview is fresh only once the main process recorded it and the panel selected it (a stale card can look alike).
async function freshPreview(kind, action) {
  const before = new Set((await publication()).map(({ id }) => id));
  await action();
  const id = await until(async () => (await publication()).find((item) => item.kind === kind && item.status === "preview" && !before.has(item.id))?.id,
    "Fresh " + kind + " preview");
  await until(() => js("document.querySelector('.wb-git-publish > label select')?.value").then((value) => value === id), "Panel selected " + id);
  return id;
}
const step = (name, details = {}) => { report.steps.push({ name, ...details }); };

async function verify() {
  for (const server of [modelServer, githubServer]) {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    loopbackOrigins.add("http://127.0.0.1:" + server.address().port);
  }
  githubOrigin = "http://127.0.0.1:" + githubServer.address().port;
  const modelUrl = "http://127.0.0.1:" + modelServer.address().port + "/v1";
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: modelUrl, apiKey: "fixture-not-sent",
    models: [{ id: "offline", name: "Offline Fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1, defaults: {
    cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off", contextPolicy: "off" } }));
  seedSession(fileA, sessionA, titleA);
  seedSession(fileB, sessionB, titleB);
  if (!fs.existsSync(helper)) {
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(repo, "tools", "build-windows-sandbox.ps1")],
      { cwd: repo, stdio: "ignore", windowsHide: true });
  }
  assert(fs.existsSync(helper), "Native sandbox helper");
  if (!reuseBuild || !fs.existsSync(path.join(repo, "dist", "index.html"))) {
    const { build } = await import("vite");
    await build({ root: repo, configFile: path.join(repo, "vite.config.ts"), logLevel: "error" });
  }

  process.argv.push("--capture-locale=en", "--capture-session=" + fileA);
  require("../electron/main.cjs");
  await app.whenReady();
  // Sealed, project-bound GitHub authorization for PR and checks only (no push grant): seeded before first use.
  {
    const { GithubCredentials, protectedGithubVault } = require("../electron/git-publish/github-credentials.cjs");
    const credentials = new GithubCredentials(path.join(publishState, "credentials.sqlite"), protectedGithubVault(safeStorage));
    try { credentials.configure({ cwd: project, owner: "test-team", repo: "git-publication", token, operations: ["pull-request", "checks"] }); }
    finally { credentials.close(); }
    for (const name of ["credentials.sqlite", "credentials.sqlite-wal"]) {
      const file = path.join(publishState, name);
      if (fs.existsSync(file)) assert(!fs.readFileSync(file).includes(token), "Token sealed in " + name);
    }
  }
  window = await until(() => BrowserWindow.getAllWindows()[0], "Production Workbench window");
  window.setBounds({ x: 40, y: 40, width: 1440, height: 960 });
  window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => {
    report.rendererRequests++;
    callback({ cancel: true });
  });
  await until(async () => (await state())?.sessionId === sessionA, "Session A open");
  await until(() => js("typeof window.beichen?.gitPublish?.commit?.preview === 'function' && Boolean(document.querySelector('.wb-view-switch'))"),
    "Production Git publication bridge");
  assert.equal(await js("typeof require + ',' + typeof process"), "undefined,undefined");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  report.gpuCompositing = app.getGPUFeatureStatus().gpu_compositing;
  if (requireGpu) {
    assert.match(report.gpu, /NVIDIA GeForce RTX 5080/i);
    assert(gpu.gpuDevice.some((device) => device.active && device.vendorId === 0x10de));
    assert.match(report.gpuCompositing, /^enabled/);
  }
  if (await js("Boolean(document.querySelector('#wb-inspector')?.hidden)")) await click("Show inspector", "body");
  assert.equal(fs.existsSync(path.join(publishState, "git-publication.sqlite")), false, "Publication store opens lazily");
  await openPublishTab();
  step("ctrl-k-lazy-tab");

  // ── G13 · message preview, explicit generation is cancelled by Stop before any model request ───────────────
  await freshPreview("message", () => click("Preview message draft"));
  await shows("fixture / offline · off", "Selected model and thinking level");
  assert.equal(report.modelRequests, 0);
  const reviewerHold = gate((args) => args[0] === "diff" && args.includes("--unified=2"), 1);
  await click("Generate with selected model");
  await reviewerHold.seen.promise;
  await stop();
  reviewerHold.release.resolve();
  await shows("Stopped before the next Git or GitHub step.", "Stop fenced reviewer");
  await until(async () => (await publication()).some((item) => item.kind === "message" && item.status === "cancelled"), "Reviewer cancelled");
  assert.equal(report.modelRequests, 0);
  step("reviewer-stop", { modelRequests: report.modelRequests });

  // ── G13 · review the staged commit; Stop between the object write and the ref update blocks the commit ─────
  const stage = ".wb-git-publish-commit textarea";
  await write(stage, "Fix reviewed threshold");
  await freshPreview("commit", () => click("Review staged commit"));
  await until(() => findButton(PANEL, "Create commit"), "Commit preview");
  assert.equal(head(), base);
  await write(stage, "An edited proposal");
  assert.equal((await findButton(PANEL, "Create commit")).disabled, true, "Edited message needs a new review");
  await write(stage, "Fix reviewed threshold");
  const refHold = gate((args) => args[0] === "cat-file" && args[1] === "commit");
  await click("Create commit");
  await refHold.seen.promise;
  await stop();
  refHold.release.resolve();
  await shows("Stopped before the next Git or GitHub step.", "Stop fenced commit");
  assert.equal(head(), base, "Stop blocked the branch update");
  await until(async () => (await publication()).some((item) => item.kind === "commit" && item.status === "failed"), "Stopped commit receipt");
  step("commit-stop", { head: head() });

  // A concurrent patch / restore (the workspace image lease) blocks the commit; the same preview then succeeds.
  await freshPreview("commit", () => click("Review staged commit"));
  await until(async () => (await findButton(PANEL, "Create commit"))?.disabled === false, "Fresh commit preview");
  const { withWorkspaceImageLease } = require("../electron/workspace/apply-patch.cjs");
  const leased = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const patchLease = withWorkspaceImageLease({ cwd: project, stateDir: workspaceState }, async () => { leased.resolve(); await hold.promise; });
  await leased.promise;
  await click("Create commit");
  await shows("Another edit, terminal or task is using this workspace.", "Patch lease blocks commit");
  assert.equal(head(), base);
  hold.resolve();
  await patchLease;
  await capture("reviewed-commit.png");
  await click("Create commit");
  await shows("Commit SHA", "Commit receipt");
  approvedHead = head();
  assert.notEqual(approvedHead, base);
  assert.equal(git(project, "show", "-s", "--format=%s", "HEAD"), "Fix reviewed threshold");
  assert.equal(git(project, "rev-parse", "HEAD^"), base);
  assert.equal(git(project, "show", "HEAD:selected.txt"), "Reviewed threshold");
  assert.equal(git(project, "show", "HEAD:unfinished.txt"), "Independent baseline");
  assert.equal(fs.readFileSync(unfinished, "utf8"), "Independent live edits\n", "Unstaged bytes remain");
  assert.equal(git(project, "diff", "--name-only"), "unfinished.txt", "Unstaged change remains unstaged");
  assert.equal(git(project, "diff", "--cached", "--name-only"), "");
  assert.equal(git(project, "cat-file", "-t", approvedHead), "commit");
  const commitReceipt = (await publication()).find((item) => item.kind === "commit" && item.status === "applied");
  assert(commitReceipt);
  step("commit", { approvedHead, tree: git(project, "rev-parse", "HEAD^{tree}") });

  // ── G14 · push to the explicitly selected local bare remote; Stop before git push blocks it ────────────────
  await click("Push");
  await option(".wb-git-publish form select", "test-local");
  await write(".wb-git-publish form select", "test-local");
  await write(".wb-git-publish form input", "verified/only");
  await freshPreview("push", () => click("Preview push"));
  await shows("refs/heads/verified/only", "Push destination");
  await shows("remote.git", "Local bare destination");
  assert.equal(gitCode(bare, "show-ref"), 1, "Preview does not push");
  const pushHold = gate((args) => args[0] === "init" && args[1] === "--bare");
  await click("Push approved commit");
  await pushHold.seen.promise;
  await stop();
  pushHold.release.resolve();
  await shows("Stopped before the next Git or GitHub step.", "Stop fenced push");
  assert.equal(gitCode(bare, "show-ref"), 1, "Stop blocked the push");
  await freshPreview("push", () => click("Preview push"));
  await until(async () => (await findButton(PANEL, "Push approved commit"))?.disabled === false, "Fresh push preview");
  await click("Push approved commit");
  await shows("Branch created", "Push receipt");
  assert.equal(git(bare, "show-ref"), approvedHead + " refs/heads/verified/only");
  step("push", { bareRefs: git(bare, "show-ref") });

  // ── G15 · PR + checks through the loopback GitHub API; Stop mid-request sends nothing further ──────────────
  await click("Pull request");
  await option(".wb-git-publish form select", "hosted");
  await write(".wb-git-publish form select", "hosted");
  await write(".wb-git-publish form label:nth-child(3) input", "main");
  await write(".wb-git-publish form label:nth-child(4) input", "Review fixed threshold");
  await write(".wb-git-publish form textarea", "Reviewed, staged and approved in the Workbench.");
  await freshPreview("pull-request", () => click("Preview pull request"));
  await until(() => findButton(PANEL, "Create pull request"), "PR preview");
  assert.equal(report.githubCalls.length, 0, "PR preview is local");
  githubHold = { hit: false, seen: Promise.withResolvers(), release: Promise.withResolvers() };
  await click("Create pull request");
  await githubHold.seen.promise;
  await stop();
  githubHold.release.resolve();
  await shows("Stopped before the next Git or GitHub step.", "Stop fenced PR");
  await delay(300);
  assert.equal(report.githubCalls.length, 1, "Zero GitHub requests after Stop");
  await freshPreview("pull-request", () => click("Preview pull request"));
  await until(async () => (await findButton(PANEL, "Create pull request"))?.disabled === false, "Fresh PR preview");
  await click("Create pull request");
  await shows("Pull request #7", "PR receipt");
  assert.equal(report.githubCalls.filter(([method]) => method === "POST").length, 1);
  assert.equal(report.githubCalls.length, 4);
  await click("Pull request #7");
  await until(() => js("document.querySelector('.wb-git-publish-link-confirm code')?.textContent"), "Link confirmation");
  assert.equal(await js("document.querySelector('.wb-git-publish-link-confirm code').textContent"), "https://github.com/test-team/git-publication/pull/7");
  await delay(200);
  assert.deepEqual(report.openedExternal, [], "Links never open silently");
  await capture("pull-request-link.png");
  await realClick(".wb-git-publish-link-confirm a.wb-git-publish-open-link");
  await until(() => report.openedExternal.length === 1, "Explicit click opens through the external-link path");
  assert.deepEqual(report.openedExternal, ["https://github.com/test-team/git-publication/pull/7"]);
  await until(() => js("!document.querySelector('.wb-git-publish-link-confirm')"), "Link prompt closes");

  await click("Checks");
  await write(".wb-git-publish form label:nth-child(1) select", "pull");
  const pullId = await until(async () => (await publication()).find((item) => item.kind === "pull-request" && item.status === "applied")?.id,
    "Recorded pull request");
  await option(".wb-git-publish form label:nth-child(2) select", pullId);
  await write(".wb-git-publish form label:nth-child(2) select", pullId);
  await freshPreview("checks", () => click("Preview check refresh"));
  await shows(approvedHead, "Checks preview pinned to commit");
  assert.equal(report.githubCalls.length, 4);
  await click("Fetch checks");
  await shows("Windows CI", "Checks receipt");
  assert.equal(await js("document.querySelector('.wb-git-publish [data-check-state=failure]')?.textContent"), "failure");
  assert.equal(report.githubCalls.length, 6);
  await capture("verified-checks.png");
  step("pull-request-checks", { githubCalls: report.githubCalls.length });

  // ── G16 · authorized CI failure -> reviewed repair Workflow pinned to the commit ───────────────────────────
  await click("Preview CI evidence");
  await until(() => findButton(PANEL, "Fetch approved annotations"), "CI evidence consent");
  assert.equal(report.githubCalls.length, 6);
  fs.writeFileSync(selected, "Independent post-commit bytes\n");
  await click("Fetch approved annotations");
  await shows("Fixture failure at the committed threshold.", "Annotations");
  assert.equal(report.githubCalls.length, 8);
  await shows("One annotation had an unverifiable path or line.", "Discarded annotation");
  await click("selected.txt:1");
  await until(() => js("document.querySelector('.wb-ci-source pre')?.textContent.includes('Reviewed threshold')"), "Pinned committed source");
  assert.equal(await js("document.querySelector('.wb-ci-source pre').textContent.includes('Independent post-commit bytes')"), false);
  await click("Create repair workflow draft");
  await until(() => js("Boolean(document.querySelector('.wb-ci-workflow [data-workflow-state=draft]'))"), "Repair workflow draft");
  await click("Approve repair workflow");
  await until(() => findButton(PANEL, "Start repair workflow"), "Approved repair needs a separate Start");
  const checksId = (await publication()).find((item) => item.kind === "checks" && item.status === "applied").id;
  const [evidence] = await api(`window.beichen.gitPublish.ci.history({checksId:${JSON.stringify(checksId)}})`);
  assert.equal(evidence?.status, "applied");
  const repair = (await api("window.beichen.workflows.list()")).find((item) => item.id === evidence.id);
  assert(repair, "CI repair workflow");
  const repairDetails = await api(`window.beichen.workflows.details({id:${JSON.stringify(repair.id)}})`);
  assert.equal(repairDetails.workflow.state, "approved");
  assert.equal(repairDetails.workflow.origin.commit, approvedHead, "Repair pinned to the failed commit");
  assert.equal(repairDetails.workflow.origin.sourceRef, "refs/heads/feature");
  assert.deepEqual(repairDetails.workflow.origin.checkIds, [2]);
  assert.deepEqual(repairDetails.workflow.tasks.map(({ key }) => key), ["repair", "verify"]);
  assert.equal(repairDetails.mission?.tasks?.length ?? 0, 0, "Approval alone dispatches nothing");
  await capture("repair-approved.png");
  await click("Open in Workflows");
  await until(() => js(shellUi.currentView()), "Workflow view").then((view) => assert.equal(view, "workflow"));
  await until(() => evaluate((id) => {
    const nav = [...document.querySelectorAll(".wb-workflow-nav button")];
    return nav.length > 0 && document.querySelector(".wb-workflow-body h3")?.textContent === "Repair reported CI failures" &&
      nav.some((item) => item.getAttribute("aria-pressed") === "true" && item.textContent.includes("Repair reported CI failures"));
  }, repair.id), "Focused repair workflow");
  assert.equal(await js("document.querySelector('.wb-workflow-body [data-ci-commit]')?.dataset.ciCommit"), approvedHead, "Workflow view shows the pinned commit");
  await capture("repair-in-workflows.png");
  await js(shellUi.openView("Code"));
  await until(() => js("Boolean(document.querySelector('.wb-git-publish-host .wb-git-publish'))"), "Back in the Code inspector");
  step("ci-repair", { workflowId: repair.id, state: repairDetails.workflow.state, commit: repairDetails.workflow.origin.commit });

  // ── Session switch A -> B -> A: previews and an in-flight reviewer of A are retired ────────────────────────
  fs.writeFileSync(path.join(project, "second.txt"), "Second staged change\n");
  git(project, "add", "--", "second.txt");
  await click("Commit");
  await write(stage, "Stage the second change");
  const staleId = await freshPreview("commit", () => click("Review staged commit"));
  const staleDetails = await api(`window.beichen.gitPublish.commit.details({id:${JSON.stringify(staleId)}})`);
  await freshPreview("message", () => click("Preview message draft"));
  await shows("fixture / offline · off", "Second message preview");
  const switchHold = gate((args) => args[0] === "diff" && args.includes("--unified=2"), 1);
  await click("Generate with selected model");
  await switchHold.seen.promise;
  await selectSession(titleB, sessionB);
  switchHold.release.resolve();
  await until(() => js("Boolean(document.querySelector('.wb-git-publish-host .wb-git-publish'))"), "Session B panel");
  await until(async () => (await publication()).length === 0, "Session B has its own empty history");
  assert.equal(await js("Boolean(document.querySelector('.wb-git-publish-record'))"), false);
  await selectSession(titleA, sessionA);
  await until(() => js("Boolean(document.querySelector('.wb-git-publish-host .wb-git-publish'))"), "Session A panel again");
  const afterReturn = await publication();
  assert.equal(afterReturn.some((item) => item.id === staleId), false, "A's unapproved preview retired");
  assert.equal(afterReturn.filter((item) => item.kind === "message" && item.status === "cancelled").length, 2, "Both reviewers cancelled");
  await assert.rejects(api(`window.beichen.gitPublish.commit.confirm(${JSON.stringify({ id: staleDetails.id, fingerprint: staleDetails.fingerprint })})`),
    /git_publish_approval_expired/);
  assert.equal(head(), approvedHead);
  assert.equal(report.modelRequests, 0);
  step("session-switch", { retiredPreview: staleId });

  // ── A live ConPTY and the native managed Worktree lease block a commit in a managed Worktree session ───────
  git(project, "reset", "-q", "--", "second.txt");
  await js("document.querySelector('.shell-command-button').click()");
  await until(() => evaluate(() => {
    const item = [...document.querySelectorAll(".wb-command-option")].find((node) => node.textContent.includes("New session in a worktree"));
    item?.click();
    return Boolean(item);
  }), "New session in a worktree command");
  await until(() => evaluate(() => {
    const item = [...document.querySelectorAll(".wb-modal button[type=submit]")].find((node) => node.textContent.trim() === "Create session" && !node.disabled && node.getAttribute("aria-disabled") !== "true");
    item?.click();
    return Boolean(item);
  }), "Create managed session");
  const managed = await until(async () => {
    const current = await state();
    return current?.sessionId && current.sessionId !== sessionA && current.sessionId !== sessionB ? current : undefined;
  }, "Managed Worktree session", 40_000);
  const worktree = await until(async () => {
    const config = (await api("window.beichen.bootstrap()")).config;
    return config.cwd && config.cwd !== project ? config.cwd : undefined;
  }, "Managed Worktree directory");
  assert(worktree.startsWith(path.join(workspaceState, "git-worktrees")), worktree);
  assert.equal(head(worktree), approvedHead);
  fs.writeFileSync(path.join(worktree, "worktree.txt"), "Managed Worktree change\n");
  git(worktree, "add", "--", "worktree.txt");
  const worktreeBase = head(worktree);
  if (!await until(() => js("Boolean(document.querySelector('.wb-git-publish-host .wb-git-publish'))"), "Publish tab kept", 6_000).catch(() => false)) {
    await openPublishTab();
  }
  await until(async () => (await publication()).length === 0, "Managed session has its own history");
  const terminal = await api("window.beichen.terminal.open({columns:90,rows:25})");
  await until(async () => (await api("window.beichen.terminal.list()")).some((tab) => tab.terminalId === terminal.terminalId && tab.state === "running"),
    "Live ConPTY", 40_000);
  await write(stage, "Commit the managed Worktree change");
  await freshPreview("commit", () => click("Review staged commit"));
  await until(async () => (await findButton(PANEL, "Create commit"))?.disabled === false, "Worktree commit preview");
  await click("Create commit");
  await shows("Another edit, terminal or task is using this workspace.", "Live terminal blocks commit");
  assert.equal(head(worktree), worktreeBase);
  await api(`window.beichen.terminal.close({terminalId:${JSON.stringify(terminal.terminalId)}})`);
  await until(async () => !(await api("window.beichen.terminal.list()")).some((tab) => tab.terminalId === terminal.terminalId &&
    ["starting", "running"].includes(tab.state)), "Terminal closed", 30_000);
  const { createSandboxRunner } = require("../electron/sandbox/windows-sandbox.cjs");
  const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
  const registry = createWorktreeService({ stateDir: workspaceState });
  const checkout = (await registry.list({ cwd: worktree })).find((item) => fs.realpathSync.native(item.cwd) === fs.realpathSync.native(worktree));
  assert(checkout, "Managed Worktree registration");
  const runner = createSandboxRunner({ stateDir: path.join(workspaceState, "native-isolation"), helperPath: helper,
    managedWorktrees: { root: path.join(workspaceState, "git-worktrees"), status: registry.status } });
  const nativeHeld = Promise.withResolvers();
  const nativeRelease = Promise.withResolvers();
  const nativeLease = runner.withManagedWorktreeLease(checkout.workspaceId, async () => { nativeHeld.resolve(); await nativeRelease.promise; });
  await nativeHeld.promise;
  await click("Commit");
  await until(() => js("!document.querySelector('.wb-git-publish-error')"), "Busy notice cleared");
  await click("Create commit");
  await shows("Another edit, terminal or task is using this workspace.", "Native Worktree lease blocks commit");
  assert.equal(head(worktree), worktreeBase);
  nativeRelease.resolve();
  await nativeLease;
  await click("Create commit");
  await shows("Commit SHA", "Worktree commit receipt");
  assert.notEqual(head(worktree), worktreeBase);
  assert.equal(git(worktree, "show", "-s", "--format=%s", "HEAD"), "Commit the managed Worktree change");
  assert.equal(head(), approvedHead, "Project branch untouched");
  await capture("worktree-commit.png");
  step("worktree-leases", { sessionId: managed.sessionId, workspaceId: checkout.workspaceId, head: head(worktree) });

  assert.equal(report.rendererRequests, 0);
  assert.equal(report.modelRequests, 0);
  assert.deepEqual(report.foreignFetches, []);
  assert(report.githubCalls.every(([, url]) => url.startsWith(repoRoute)));
  assert.equal(git(bare, "show-ref"), approvedHead + " refs/heads/verified/only");
  assert.equal(await js(`document.body.innerText.includes(${JSON.stringify(token)})`), false);
  for (const name of fs.readdirSync(publishState)) {
    const file = path.join(publishState, name);
    if (fs.statSync(file).isFile()) assert(!fs.readFileSync(file).includes(token), "No plaintext token in " + name);
  }
  const database = new DatabaseSync(path.join(publishState, "git-publication.sqlite"), { readOnly: true });
  try { report.publicationRows = database.prepare("SELECT kind,status,COUNT(*) AS count FROM git_publications GROUP BY kind,status ORDER BY kind,status").all(); }
  finally { database.close(); }
  Object.assign(report, { ok: true, base, approvedHead, bare, project });
}

let exitCode = 0;
app.on("will-quit", () => { if (exitCode) app.exit(exitCode); });
app.whenReady().then(() => delay(0)).then(verify).catch(async (error) => {
  exitCode = 1;
  report.ok = false;
  report.error = error.stack;
  if (window && !window.isDestroyed()) {
    await capture("failure.png").catch(() => undefined);
    report.body = await js("document.body?.innerText").catch(() => undefined);
  }
}).finally(async () => {
  for (const entry of gates) entry.release.resolve();
  githubHold?.release.resolve();
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, root, steps: report.steps.map(({ name }) => name), error: report.error?.split("\n")[0] }));
  for (const server of [modelServer, githubServer]) if (server.listening) server.close();
  app.quit();
});
