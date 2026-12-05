"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for the Diff's "This turn" scope. Real Electron,
// the real main session's Pi RPC with the workbench tools (prompt and
// turn-end checkpoints, apply_patch), a real Git repository and a counted
// loopback scripted provider. The turn view must equal the checkpoint delta
// byte for byte, stay identical across refreshes and later edits, and move to
// the next turn, which is live until Pi settles.
//
//   BEICHEN_TURN_REVIEW_QA=<new temp folder named beichen-turn-review-qa-*> electron tests/turn-review-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_TURN_REVIEW_QA);
assert.match(path.basename(root), /^beichen-turn-review-qa-/);
assert.equal(fs.readdirSync(root).length, 0, "Use an empty QA root");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const screens = path.join(root, "screens");
const report = { startedAt: new Date().toISOString(), screenshots: [] };

const git = (...args) => children.execFileSync("git", ["-C", project, ...args], { windowsHide: true, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } });

for (const directory of [profile, project, agent, screens, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; window.setBounds({ x: 0, y: 0, width: 1440, height: 920 }); });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;

const BASE_APP = "export const ready = true;\nexport const count = 1;\nexport const label = \"one\";\n";
const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";
const turns = {
  "turn-a": [
    { delay: 200, tool: { name: "apply_patch", arguments: { patch: patch([
      "*** Update File: src/app.ts", "@@", " export const ready = true;", "-export const count = 1;", "+export const count = 2;", "+export const feature = true;",
      "*** Add File: src/new.ts", "+export const fresh = 1;",
      "*** Delete File: old.txt",
    ].join("\n")) } } },
    { delay: 150, text: "Exported the feature flag." },
  ],
  "turn-b": [
    { delay: 200, tool: { name: "apply_patch", arguments: { patch: patch(["*** Add File: docs/notes.md", "+# Notes", "+The feature flag is on."].join("\n")) } } },
    // Held long enough to observe the live (unsealed) turn in the UI.
    { delay: 3500, text: "Documented the flag." },
  ],
};
const scripts = {
  session: ({ lastUser, stepInTurn }) => {
    const turn = /\{\{(turn-[a-z])\}\}/.exec(lastUser)?.[1];
    return turns[turn]?.[Math.min(stepInTurn, 1)] ?? { text: "Fixture reply." };
  },
};

function seedProject() {
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(project, "src"));
  fs.writeFileSync(path.join(project, "src", "app.ts"), BASE_APP);
  fs.writeFileSync(path.join(project, "README.md"), "Fixture project\n");
  fs.writeFileSync(path.join(project, "old.txt"), "remove me\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "main-model", thinkingLevel: "off", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "main-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
}

async function until(read, accepts, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(50);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 2500));
}

/** Applies Diff hunks to an old image (the oracle for "byte for byte"). */
function apply(oldText, hunks) {
  const old = oldText.length ? oldText.split("\n") : [];
  if (oldText.endsWith("\n")) old.pop();
  const oldEol = oldText.endsWith("\n");
  const out = [];
  let cursor = 0;
  const copy = () => { out.push({ text: old[cursor], noEol: cursor === old.length - 1 && !oldEol }); cursor += 1; };
  for (const hunk of hunks) {
    const first = hunk.lines.find((line) => line.oldLine !== undefined)?.oldLine;
    const start = first === undefined ? Number(/^@@ -([0-9]+)/.exec(hunk.header)[1]) : first - 1;
    while (cursor < start) copy();
    hunk.lines.forEach((line, index) => {
      const noEol = hunk.lines[index + 1]?.kind === "note";
      if (line.kind === "context") { assert.equal(old[cursor], line.text); cursor += 1; out.push({ text: line.text, noEol }); }
      else if (line.kind === "remove") { assert.equal(old[cursor], line.text); cursor += 1; }
      else if (line.kind === "add") out.push({ text: line.text, noEol });
    });
  }
  while (cursor < old.length) copy();
  return out.map((line) => line.text + (line.noEol ? "" : "\n")).join("");
}

function contrast(foreground, background) {
  const parse = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map((channel) => value.startsWith("color(") ? channel * 255 : channel);
  const channel = (value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const [light, dark] = [luminance(parse(foreground)), luminance(parse(background))].sort((a, b) => b - a);
  return Number(((light + 0.05) / (dark + 0.05)).toFixed(2));
}

let provider;
void (async () => {
  seedProject();
  provider = await startScriptedProvider({ scripts, defaultScript: "session" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "main-model", name: "main-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const click = (selector, label) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && item.offsetParent !== null && (text === null || item.textContent.trim() === text));
    element?.click();
    return Boolean(element);
  }, selector, label ?? null), Boolean, "click " + selector + " " + label);
  const setValue = (selector, value) => until(() => evaluate((query, text) => {
    const element = document.querySelector(query);
    if (!element || element.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return element.value === text;
  }, selector, value), Boolean, "set " + selector);
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await delay(120);
    const file = path.join(screens, name);
    fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(file);
  };
  // Round 5: the review scope is a radio group in the header's ⋯ menu, and the file list folds away once a file is open.
  const chooseScope = async (label) => {
    const id = { "This turn": "turn", "Uncommitted": "worktree", "Branch": "branch" }[label];
    await click(".wb-diff:not([hidden]) .wb-diff-more", null);
    await click(".shell-menu [data-menu-item=scope-" + id + "]", null);
  };
  const openList = () => evaluate(() => {
    const toggle = document.querySelector(".wb-diff:not([hidden]) .wb-diff-files-toggle");
    if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
    return true;
  });
  const state = () => js("window.beichen.command({ type: 'get_state' })");
  const turnApi = () => js("window.beichen.listWorkbenchTurnChanges()");
  const turnView = () => evaluate(() => {
    const panel = document.querySelector(".wb-turn-diff");
    if (!panel || panel.hidden) return null;
    return {
      state: panel.querySelector(".wb-turn-state")?.dataset.state ?? null,
      badge: panel.querySelector(".wb-turn-state")?.textContent ?? null,
      origin: panel.querySelector(".wb-turn-origin q")?.textContent ?? null,
      totals: panel.querySelector(".wb-diff-totals") ? [...panel.querySelector(".wb-diff-totals").children].map((node) => node.textContent.trim()).filter(Boolean).join(" ") : null,
      files: [...panel.querySelectorAll(".wb-review-files button")].map((button) => [button.querySelector("code")?.textContent,
        button.querySelector("span")?.textContent, button.querySelector("small")?.textContent.replace(/\s+/g, " ").trim()]),
      empty: panel.querySelector(".wb-review-files .wb-empty")?.textContent ?? null,
      rows: [...panel.querySelectorAll(".wb-diff-scroll .wb-diff-segment code")].map((node) => node.textContent),
      rowCount: Number(panel.querySelector(".wb-diff-scroll [role=table]")?.getAttribute("aria-rowcount") ?? 0),
      actions: [...panel.querySelectorAll(".wb-hunk-heading button, .wb-review-actions button")].map((button) => button.textContent),
      tokens: panel.querySelectorAll(".wb-diff-scroll [class^=wb-syn-]").length,
    };
  });
  const send = async (text) => {
    await js(shellUi.openView("Code"));
    await setValue("main.wb-conversation textarea", text);
    await click("main.wb-conversation button.send-button", null);
  };
  const idle = () => until(state, (value) => value && !value.isStreaming && !value.isCompacting && !value.pendingMessageCount, "idle session", 30_000);

  await until(() => js("typeof window.beichen?.listWorkbenchTurnChanges === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  assert.equal((await turnApi()).state, "none");

  // Empty state before the first turn.
  await js(shellUi.openPanel("Changes"));
  await chooseScope("This turn");
  await until(turnView, (view) => view?.empty === "No turn yet. The files the next Agent turn changes appear here.", "empty this-turn state");

  // Turn A: the Agent edits, adds and deletes files with apply_patch.
  await send("[[script:session]] {{turn-a}} Export the feature flag.");
  await idle();
  const sealed = await until(turnApi, (value) => value.state === "sealed", "turn sealed");
  report.turnA = { api: sealed };
  assert.equal(sealed.turn.label, "[[script:session]] {{turn-a}} Export the feature flag.");
  assert.deepEqual(sealed.entries.map(({ path: file, action, added, removed }) => [file, action, added, removed]),
    [["old.txt", "delete", 0, 1], ["src/app.ts", "update", 2, 1], ["src/new.ts", "add", 1, 0]]);
  // The oracle: Git still holds the turn's starting point, the disk holds its end.
  const numstat = git("diff", "--numstat", "HEAD").trim().split("\n").map((row) => row.split("\t"));
  assert.deepEqual(numstat.map(([added, removed, file]) => [file, Number(added), Number(removed)]), [["old.txt", 0, 1], ["src/app.ts", 2, 1]]);
  const diffA = await js("window.beichen.readWorkbenchTurnDiff({ path: 'src/app.ts' })");
  assert.equal(apply(BASE_APP, diffA.hunks), fs.readFileSync(path.join(project, "src", "app.ts"), "utf8"));
  const newFile = await js("window.beichen.readWorkbenchTurnDiff({ path: 'src/new.ts' })");
  assert.equal(apply("", newFile.hunks), fs.readFileSync(path.join(project, "src", "new.ts"), "utf8"));
  const removedFile = await js("window.beichen.readWorkbenchTurnDiff({ path: 'old.txt' })");
  assert.equal(apply("remove me\n", removedFile.hunks), "");
  report.turnA.byteExact = true;

  // The UI shows the same files, badges and totals, read-only.
  const view = await until(turnView, (value) => value?.state === "sealed" && value.files.length === 3, "sealed turn listed");
  assert.deepEqual(view.files, [["D", "old.txt", "+0 −1"], ["M", "src/app.ts", "+2 −1"], ["A", "src/new.ts", "+1 −0"]]);
  assert.equal(view.totals, "This turn 3 files +3 −2", "the open scope names itself in the header");
  assert.equal(view.badge, "Since your last message");
  await evaluate(() => [...document.querySelectorAll(".wb-turn-diff .wb-review-files button")].find((button) => button.querySelector("span")?.textContent === "src/app.ts").click());
  const opened = await until(turnView, (value) => value?.rowCount === diffA.hunks.reduce((total, hunk) => total + 1 + hunk.lines.length, 0), "turn diff rows");
  assert.deepEqual(opened.rows, diffA.hunks.flatMap((hunk) => hunk.lines.map((line) => line.text)));
  assert.deepEqual(opened.actions.filter((label) => /Stage|Discard|Delete/.test(label)), [], "no index or discard actions in the turn view");
  assert(opened.tokens > 0, "syntax colours in the turn diff");
  report.turnA.ui = opened;
  await capture("turn-sealed-charcoal.png");

  // Stable across refreshes and unaffected by later edits.
  fs.writeFileSync(path.join(project, "src", "app.ts"), "export const userEdit = true;\n");
  fs.writeFileSync(path.join(project, "README.md"), "Fixture project\nEdited by the user after the turn.\n");
  await click(".wb-turn-diff .wb-diff-more", null);
  await click(".shell-menu [data-menu-item=refresh]", null);
  await delay(2600);
  assert.deepEqual(await turnApi(), sealed);
  assert.deepEqual((await turnView()).rows, opened.rows);
  assert.deepEqual(await js("window.beichen.readWorkbenchTurnDiff({ path: 'src/app.ts' })"), diffA);
  // The Uncommitted (Git) scope does show the user's edits, and switching back keeps the turn selection.
  await chooseScope("Uncommitted");
  await until(() => evaluate(() => [...document.querySelectorAll(".wb-diff:not(.wb-turn-diff) .wb-review-files button span")].map((node) => node.textContent)),
    (files) => files.includes("README.md") && files.includes("src/app.ts"), "Git scope sees later edits");
  await chooseScope("This turn");
  assert.deepEqual((await until(turnView, (value) => value?.rowCount > 0, "turn view restored")).rows, opened.rows);
  report.turnA.stable = true;

  // Keyboard: arrows move between files, the scope menu exposes its state.
  await openList();
  await until(() => js("!document.querySelector('.wb-turn-diff .wb-review-files').hidden"), Boolean, "file list open");
  await evaluate(() => document.querySelector(".wb-turn-diff .wb-review-files button").focus());
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Down" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Down" });
  await until(() => js("document.activeElement?.querySelector('span')?.textContent"), (file) => file === "src/app.ts", "ArrowDown moves to the next file");
  await click(".wb-turn-diff .wb-diff-more", null);
  await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=scope-turn]'))"), Boolean, "scope menu");
  report.a11y = await evaluate(() => ({
    scope: document.querySelector(".shell-menu")?.textContent.includes("Review scope"),
    pressed: [...document.querySelectorAll(".shell-menu [data-menu-item^=scope-]")].map((item) => [item.textContent.trim(), item.getAttribute("aria-checked")]),
    status: document.querySelector(".wb-turn-diff .wb-turn-state")?.getAttribute("role"),
    region: document.querySelector(".wb-turn-diff")?.getAttribute("aria-label"),
    stacked: document.querySelectorAll(".wb-diff-scope, .wb-review-tabs").length,
  }));
  assert.deepEqual(report.a11y, { scope: true, pressed: [["This turn", "true"], ["Uncommitted", "false"], ["Branch", "false"]], status: "status", region: "This turn", stacked: 0 });
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await until(() => js("!document.querySelector('.shell-menu')"), Boolean, "scope menu closes");

  // Both themes keep the turn badge and origin legible.
  report.contrast = {};
  for (const tone of ["charcoal", "parchment"]) {
    if (await js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone") !== tone) {
      await js(shellUi.toggleTone());
      await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === tone, tone);
      await delay(200);
    }
    const colors = await evaluate(() => {
      const background = (node) => { for (let item = node; item; item = item.parentElement) { const color = getComputedStyle(item).backgroundColor; if (!/rgba\(0, 0, 0, 0\)|transparent/.test(color)) return color; } return "rgb(255,255,255)"; };
      const badge = document.querySelector(".wb-turn-diff .wb-turn-state");
      const origin = document.querySelector(".wb-turn-diff .wb-turn-origin q");
      const note = document.querySelector(".wb-turn-diff .wb-turn-note");
      return { badge: [getComputedStyle(badge).color, background(badge)], origin: [getComputedStyle(origin).color, background(origin)], note: [getComputedStyle(note).color, background(note)] };
    });
    report.contrast[tone] = Object.fromEntries(Object.entries(colors).map(([key, [fg, bg]]) => [key, contrast(fg, bg)]));
    for (const [key, ratio] of Object.entries(report.contrast[tone])) assert(ratio >= 4.5, `${tone} ${key} ${ratio}`);
    await capture(`turn-sealed-${tone}.png`);
  }

  // Chinese copy parity.
  report.langBefore = await js("document.querySelector('.app-shell').className + '|' + localStorage.getItem('beichen-preferences-v2')");
  await js(shellUi.toggleLocale());
  report.langWritten = await js("localStorage.getItem('beichen-preferences-v2')");
  await new Promise((resolve) => setTimeout(resolve, 600));
  report.langAfterToggle = await until(() => js("document.documentElement.lang + '|' + localStorage.getItem('beichen-preferences-v2')"), Boolean, "lang");
  await click(".wb-turn-diff .wb-diff-more", null);
  const zh = await until(() => evaluate(() => ({ scope: [...document.querySelectorAll(".shell-menu [data-menu-item^=scope-]")].map((item) => item.textContent.trim()),
    badge: document.querySelector(".wb-turn-diff .wb-turn-state")?.textContent, totals: document.querySelector(".wb-turn-diff .wb-diff-totals span")?.textContent })),
  (value) => value.scope.join("|") === "本轮|未提交|分支", "zh copy");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await until(() => js("!document.querySelector('.shell-menu')"), Boolean, "zh scope menu closes");
  assert.equal(zh.badge, "自你上一条消息以来");
  assert.deepEqual(zh.scope, ["本轮", "未提交", "分支"]);
  report.zh = zh;
  await capture("turn-sealed-zh.png");
  await js(shellUi.toggleLocale());
  await until(() => js("document.querySelector('.wb-turn-diff .wb-diff-more')?.getAttribute('aria-label')"), (value) => value === "More actions", "en copy");

  // Turn B: a new message starts a new turn that is live until Pi settles,
  // and it never includes the user's edits made between the turns.
  await send("[[script:session]] {{turn-b}} Document the flag.");
  const liveView = await until(turnView, (value) => value?.state === "live" && value.files.some(([, file]) => file === "docs/notes.md"), "live turn", 20_000);
  assert.equal(liveView.badge, "Turn in progress · live");
  assert.deepEqual(liveView.files, [["A", "docs/notes.md", "+2 −0"]]);
  await capture("turn-live.png");
  await idle();
  const second = await until(turnApi, (value) => value.state === "sealed" && value.turn.label.includes("{{turn-b}}"), "second turn sealed");
  assert.deepEqual(second.entries.map(({ path: file, action }) => [file, action]), [["docs/notes.md", "add"]]);
  assert.notEqual(second.revision, sealed.revision);
  report.turnB = { live: liveView.files, sealed: second.entries };

  // Branch: everything the branch changed since it left main, committed or not.
  git("checkout", "-q", "-b", "feature");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "feature work");
  fs.writeFileSync(path.join(project, "src", "extra.ts"), "export const extra = 1;\nexport const more = 2;\n");
  await chooseScope("Branch");
  const branchView = () => evaluate(() => {
    const panel = document.querySelector(".wb-branch-diff");
    if (!panel || panel.hidden) return null;
    return { base: panel.querySelector(".wb-branch-base")?.textContent.replace(/^Compare with /, "") ?? null,
      totals: panel.querySelector(".wb-diff-totals") ? [...panel.querySelector(".wb-diff-totals").children].map((node) => node.textContent.trim()).filter(Boolean).join(" ") : null,
      files: [...panel.querySelectorAll(".wb-review-files button")].map((button) => [button.querySelector("code")?.textContent,
        button.querySelector("span")?.textContent, button.querySelector("small")?.textContent.replace(/\s+/g, " ").trim()]),
      rows: [...panel.querySelectorAll(".wb-diff-scroll .wb-diff-segment code")].map((node) => node.textContent) };
  });
  const branch = await until(branchView, (value) => value?.base === "main" && value.files.length === 6, "branch scope listed");
  const numstatBranch = git("diff", "--numstat", "main").trim().split("\n").map((row) => row.split("\t"));
  for (const [added, removed, file] of numstatBranch) {
    const row = branch.files.find(([, name]) => name === file);
    assert(row, file);
    assert.equal(row[2], `+${added} −${removed}`, file);
  }
  assert.deepEqual(branch.files.find(([, name]) => name === "src/extra.ts"), ["A", "src/extra.ts", "+2 −0"]);
  assert.deepEqual(branch.files.find(([, name]) => name === "old.txt"), ["D", "old.txt", "+0 −1"]);
  await evaluate(() => [...document.querySelectorAll(".wb-branch-diff .wb-review-files button")].find((button) => button.querySelector("span")?.textContent === "README.md").click());
  const readme = await until(branchView, (value) => value?.rows.length > 0, "branch diff rows");
  assert(readme.rows.includes("Edited by the user after the turn."));
  report.branch = { totals: branch.totals, files: branch.files };
  await capture("branch-scope.png");

  report.loopbackRequests = provider.requests.length;
  report.mainSessionRequests = provider.requests.filter((request) => !request.role).length;
  report.rejectedRequests = provider.rejected.length;
  report.realProviderRequests = 0;
  assert.equal(report.rejectedRequests, 0);
  assert.equal(report.mainSessionRequests, 4);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, role, script, stepInTurn, step, aborted }) => ({ at, model, role, script, stepInTurn, step, aborted }));
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  process.exitCode = report.ok ? 0 : 1;
  app.quit();
});

// Electron ignores process.exitCode; app.exit after the app's own quit
// handlers have run is what reaches the calling shell.
app.once("quit", () => app.exit(report.ok ? 0 : 1));
