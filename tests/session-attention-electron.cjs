"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Desktop evidence for per-session status in the sidebar (O05/O06): running,
// waiting for you, failed and finished-unread glyphs, the pinned "Needs
// attention" list, Ctrl+Alt+A (next session needing attention) and Shift+Esc
// (mark all read), with three concurrent windows on real Pi 0.84.4 RPC children
// and, after a restart, ten more sessions.
//
// The only model endpoint is a loopback OpenAI-compatible fixture started here.
// Windows stay hidden, so no window counts as "looking"; a session becomes seen
// only when it is opened.
//
//   BEICHEN_ATTENTION_QA=<empty %TEMP%\beichen-attention-qa-*> electron tests/session-attention-electron.cjs [--require-RTX5080]
//   BEICHEN_ATTENTION_QA=<same directory>                       electron tests/session-attention-electron.cjs --reopen [--require-RTX5080]

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_ATTENTION_QA || "");
assert.match(path.basename(root), /^beichen-attention-qa-[a-z0-9]+$/i);
assert.equal(path.dirname(root).toLowerCase(), fs.realpathSync.native(require("node:os").tmpdir()).toLowerCase(), "QA root must be in %TEMP%");
const reopening = process.argv.includes("--reopen");
const requireGpu = process.argv.includes("--require-RTX5080");
const profile = path.join(root, "profile");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const ledger = path.join(root, "phase-one.json");
if (!reopening) assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
else assert(fs.existsSync(ledger), "run the first phase before --reopen");
for (const directory of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.focus = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

const report = { phase: reopening ? "reopen" : "run", startedAt: new Date().toISOString(), steps: [], rendererErrors: [] };
// OS notifications are recorded instead of shown on the desktop.
const notifications = [];
require("./../electron/session-notifications.cjs").setNotificationFactory((options) => {
  const notification = new (require("node:events").EventEmitter)();
  notification.show = () => notifications.push({ ...options, at: Date.now() });
  return notification;
});
const carry = reopening ? JSON.parse(fs.readFileSync(ledger, "utf8")) : {};
let releaseA;
const holdA = new Promise((resolve) => { releaseA = resolve; });

const fixture = createScriptedOpenAI({
  model: "attention-model",
  async plan(request, { lastUserText, trailingToolResults }) {
    const last = lastUserText(request.body);
    if (last.includes("[HOLD-A]")) {
      return { label: "a", until: holdA, holdInterval: 60, holdText: "Session A still working ", after: [{ text: "Session A finished." }] };
    }
    if (last.includes("[WRITE-B]")) {
      if (trailingToolResults(request.body).length) return { label: "b-done", steps: [{ text: "Session B finished after approval." }] };
      return { label: "b-write", steps: [{ tool: { id: "call-b-write", name: "write", arguments: { path: "b.txt", content: "approved\n" } } }] };
    }
    if (last.includes("[FAIL-C]")) return { label: "c", status: 400, error: "The fixture rejects session C." };
    return { label: "default", steps: [{ text: "Default fixture reply." }] };
  },
});

async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 1500));
}

function surface(win) {
  const web = win.webContents;
  const js = (source) => web.executeJavaScript(source);
  const onPage = (fn, ...args) => js("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const state = () => js("window.beichen?.command({type:'get_state'}).catch(() => null)");
  const key = (keyCode, modifiers = []) => {
    web.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    web.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  async function submit(text) {
    await until(() => js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "composer");
    await onPage((value) => {
      const area = document.querySelector(".composer textarea");
      area.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, value);
      area.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
    }, text);
    await until(() => js("document.querySelector('.composer textarea').value"), (value) => value === text, "draft");
    for (let attempt = 0; attempt < 8; attempt++) {
      await js("document.querySelector('.composer textarea').focus()");
      key("Return");
      const taken = await until(() => js("document.querySelector('.composer textarea').value"), (value) => value !== text, "taken", 1500)
        .then(() => true, () => false);
      if (taken) return;
    }
    const why = await js("JSON.stringify({ active: document.activeElement?.className, value: document.querySelector('.composer textarea')?.value, disabled: document.querySelector('.composer textarea')?.disabled, dialogs: [...document.querySelectorAll('dialog[open], [role=dialog]')].map((node) => node.className), streaming: Boolean(document.querySelector('.composer.streaming')), toast: document.querySelector('.toast')?.textContent, focus: document.hasFocus(), tag: document.activeElement?.tagName, shell: document.querySelector('.app-shell')?.className, html: document.documentElement.getAttribute('style') })");
    throw new Error("the composer did not accept " + text + " " + why);
  }
  const attention = () => onPage(() => {
    const section = document.querySelector(".wb-attention");
    if (!section) return null;
    const heading = document.getElementById(section.getAttribute("aria-labelledby"));
    return {
      heading: heading?.textContent ?? "",
      count: Number(section.querySelector(".wb-attention-count")?.textContent ?? 0),
      rows: [...section.querySelectorAll(".wb-attention-row")].map((row) => ({ id: row.dataset.sessionId, status: row.closest("li").dataset.status,
        name: row.textContent.replace(/\s+/g, " ").trim() })),
      more: section.querySelector(".wb-attention-more")?.textContent ?? "",
    };
  });
  const rowStatus = (id) => js(`document.querySelector('.wb-session-row[data-session-id="${id}"]')?.dataset.attention ?? document.querySelector('.wb-attention-row[data-session-id="${id}"] .wb-session-status')?.dataset.status ?? null`);
  return { win, web, js, onPage, state, key, submit, attention, rowStatus };
}

async function step(name, run) {
  const started = Date.now();
  const entry = { name, ok: false };
  report.steps.push(entry);
  try {
    entry.result = await run();
    entry.ok = true;
  } catch (error) {
    entry.error = error.stack;
    throw error;
  } finally {
    entry.ms = Date.now() - started;
  }
}

function seedSettings() {
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "attention-model", thinkingLevel: "off",
      contextPolicy: "off", permissionMode: "manual" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: fixture.baseUrl, api: "openai-completions", apiKey: "loopback-fixture",
    models: [{ id: "attention-model", name: "Attention fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "attention-model",
    defaultThinkingLevel: "off" }));
}

async function openWindow(from) {
  const before = new Set(BrowserWindow.getAllWindows());
  await from.js("window.beichen.newWindow()");
  const win = await until(() => BrowserWindow.getAllWindows().find((candidate) => !before.has(candidate)), Boolean, "new window");
  const ui = surface(win);
  ui.web.on("console-message", (event) => { if (event.level === "error") report.rendererErrors.push(event.message.slice(0, 400)); });
  await until(() => ui.state(), (value) => Boolean(value?.sessionId), "Pi ready in the new window", 30_000);
  return ui;
}

const tasks = (ui) => ui.js("window.beichen.listWorkbenchTasks()");
const taskState = async (ui, sessionId) => (await tasks(ui)).find((task) => task.sessionId === sessionId)?.state;

async function runPhase(w1) {
  await step("O05 three concurrent windows show running, waiting and failed sessions", async () => {
    carry.a = (await w1.state()).sessionId;
    // Pi writes a new session file with its first reply, so A answers once before it is held open.
    await w1.submit("Session A warm-up");
    await until(() => taskState(w1, carry.a), (value) => value === "completed", "A warm-up finished", 30_000);
    await until(() => w1.js("!document.querySelector('.composer.streaming')"), Boolean, "A composer idle");
    // Wait past main.cjs's 60 ms sessionNotifier debounce and drop any warm-up notification before O05 begins.
    await delay(150);
    notifications.length = 0;
    await w1.submit("Session A [HOLD-A]");
    await until(() => fixture.requests.some((request) => request.label === "a"), Boolean, "A request");
    await until(() => taskState(w1, carry.a), (value) => value === "running", "A running");

    const w2 = await openWindow(w1);
    carry.b = (await w2.state()).sessionId;
    assert.notEqual(carry.b, carry.a);
    await w2.submit("Session B [WRITE-B]");
    await until(() => w2.js("Boolean(document.querySelector('.wb-approval-dock'))"), Boolean, "approval card in window 2", 30_000);
    await until(() => taskState(w1, carry.b), (value) => value === "awaiting_input", "B waiting");

    const w3 = await openWindow(w1);
    carry.c = (await w3.state()).sessionId;
    await w3.submit("Session C [FAIL-C]");
    await until(() => taskState(w1, carry.c), (value) => value === "failed", "C failed", 30_000);

    // Hidden windows are never in front, so the approval wait and the failure raise OS notifications.
    await until(() => notifications.length >= 2, Boolean, "notifications for B and C");
    assert.deepEqual(notifications.map(({ title, body }) => [title, body]), [
      ["Waiting for your approval or answer", "Session B [WRITE-B]"], ["Session failed", "Session C [FAIL-C]"]]);
    const shown = await until(() => w1.attention(), (value) => value?.rows.length === 2, "attention list in window 1");
    assert.deepEqual(shown.rows.map(({ id, status }) => [id, status]), [[carry.b, "waiting"], [carry.c, "failed"]], "waiting before failed");
    assert.equal(shown.count, 2);
    assert.equal(shown.heading.replace(/\d+$/, ""), "Needs you");
    assert.match(shown.rows[0].name, /Waiting for you/, "the status is part of the row's accessible name");
    assert.equal(await until(() => w1.rowStatus(carry.a), (value) => value === "running", "A row glyph"), "running");
    report.concurrent = shown;
    // Round B: the status glyphs are a 16 px slot (dot, dot, dot, triangle) and the title keeps the label column.
    const glyphs = await w1.onPage(() => [...document.querySelectorAll(".wb-session-row .wb-session-status, .wb-attention .wb-session-status")].map((node) => {
      const box = node.getBoundingClientRect();
      const dot = node.querySelector("i")?.getBoundingClientRect();
      return { status: node.dataset.status, box: [box.width, box.height], dot: dot ? [dot.width, dot.height] : null, triangle: Boolean(node.querySelector("svg")) };
    }));
    for (const glyph of glyphs) {
      assert.deepEqual(glyph.box, [16, 16], "status glyphs sit in a 16 px slot");
      if (glyph.status === "failed") assert.equal(glyph.triangle, true);
      else assert.deepEqual(glyph.dot, glyph.status === "waiting" ? [7, 7] : [6, 6]);
    }
    report.glyphs = glyphs;
    await until(() => w1.onPage(() => Boolean(document.querySelector('.shell-titlebar') && document.querySelector('.wb-conversation .composer')) && !/Opening…|Starting…|正在启动|正在打开/.test(document.querySelector('.app-shell')?.innerText ?? '')), Boolean, "the shell is on screen before the live shot");
    fs.writeFileSync(path.join(root, "attention-live-charcoal.png"), (await w1.web.capturePage(undefined, { stayHidden: true })).toPNG());
    carry.windows = { w2: w2.win.id, w3: w3.win.id };
    return shown;
  });

  await step("O06 finished runs become unread and the list reorders by urgency and wait", async () => {
    const w2 = surface(BrowserWindow.fromId(carry.windows.w2));
    const w3 = surface(BrowserWindow.fromId(carry.windows.w3));
    const allow = await w2.onPage(() => {
      const button = [...document.querySelectorAll(".wb-approval-dock button")].find((node) => node.textContent.trim() === "Allow once" && !node.disabled);
      button?.click();
      return Boolean(button);
    });
    assert(allow, "approve the write in window 2");
    await until(() => taskState(w1, carry.b), (value) => value === "completed", "B completed", 30_000);
    await until(() => notifications.some(({ title, body }) => title === "Session finished" && body === "Session B [WRITE-B]"), Boolean, "B finished notification");
    // Turning "A session finishes" off in Settings silences the next finish.
    assert.deepEqual(await w1.js("window.beichen.notifications.set({ finished: false })"), { finished: false, waiting: true, failed: true });
    const beforeA = notifications.length;
    await delay(50);
    releaseA();
    await until(() => taskState(w1, carry.a), (value) => value === "completed", "A completed", 30_000);
    const listed = await until(() => w1.attention(), (value) => value?.rows.length === 3, "three sessions need attention");
    await delay(300);
    assert.equal(notifications.length, beforeA, "no notification for A while finished notifications are off");
    report.notifications = notifications.map(({ title, body, silent }) => ({ title, body, silent }));
    assert.deepEqual(listed.rows.map(({ id, status }) => [id, status]), [[carry.c, "failed"], [carry.b, "unread"], [carry.a, "unread"]]);
    assert.equal(await until(() => w1.rowStatus(carry.a), (value) => value === "unread", "A unread glyph"), "unread",
      "a run that finished in a hidden window stays unread");
    // Close the other windows so window 1 can open their sessions.
    for (const ui of [w2, w3]) ui.win.close();
    await until(() => BrowserWindow.getAllWindows().length, (value) => value === 1, "other windows closed", 30_000);
    return listed;
  });

  await step("O06 the Next button and Ctrl+Alt+A open the next session needing attention and mark it seen", async () => {
    // The first jump uses the list's Next button, so window focus cannot mark A as looked at.
    assert(await w1.js("(() => { const next = document.querySelector('.wb-attention-action[aria-keyshortcuts=\"Control+Alt+A\"]'); next?.click(); return Boolean(next); })()"));
    await until(() => w1.state(), (value) => value?.sessionId === carry.c, "jumped to the failed session");
    const afterFirst = await until(() => w1.attention(), (value) => value?.rows.length === 2 && !value.rows.some(({ id }) => id === carry.c), "C left the list");
    assert.deepEqual(afterFirst.rows.map(({ id }) => id), [carry.b, carry.a]);
    // The keyboard jump starts from C, which is no longer listed, so it opens the first remaining session.
    w1.web.focus();
    w1.key("A", ["control", "alt"]);
    await until(() => w1.state(), (value) => value?.sessionId === carry.b, "jumped to the next unread session");
    const afterSecond = await until(() => w1.attention(), (value) => value?.rows.length === 1 && value.rows[0].id === carry.a, "B left the list");
    assert.deepEqual(afterSecond.rows.map(({ id }) => id), [carry.a], "A stays unread for the restart check");
    const stored = JSON.parse(await w1.js("localStorage.getItem('beichen-session-seen-v1')"));
    const finishedA = (await tasks(w1)).find((task) => task.sessionId === carry.a).updatedAt;
    assert(stored[carry.b] && stored[carry.c] && !(stored[carry.a] >= finishedA), JSON.stringify({ stored, finishedA }));
    return { afterFirst: afterFirst.rows.map(({ id }) => id), afterSecond: afterSecond.rows.map(({ id }) => id) };
  });
}

async function reopenPhase(w1) {
  await step("O06 unread state survives a restart and ten more sessions stay ordered", async () => {
    const listed = await until(() => w1.attention(), (value) => value?.count === 11, "eleven sessions need attention after restart", 30_000);
    assert.equal(listed.rows.length, 5, "five rows are shown");
    assert.equal(listed.more, "6 more");
    assert.deepEqual(listed.rows.map(({ status }) => status), ["failed", "failed", "failed", "failed", "failed"]);
    assert.deepEqual(listed.rows.map(({ id }) => id), carry.seededFailed, "failures by longest wait");
    const titles = await w1.js("[...document.querySelectorAll('.wb-attention-row .wb-attention-title')].map((node) => node.textContent)");
    assert.deepEqual(titles, carry.seededFailed.map((id) => carry.seededTitles[id]));
    const stored = JSON.parse(await w1.js("localStorage.getItem('beichen-session-seen-v1')"));
    const finishedA = (await tasks(w1)).find((task) => task.sessionId === carry.a).updatedAt;
    assert(!(stored[carry.a] >= finishedA), "A's last run was never looked at, so it is still unread");
    const frame = await w1.web.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(root, "attention-charcoal.png"), frame.toPNG());
    await w1.js(shellUi.toggleTone());
    await until(() => w1.js("document.querySelector('.app-shell')?.dataset.workbenchTone"), (value) => value === "parchment", "parchment");
    await w1.js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const contrast = await w1.onPage(() => {
      const row = document.querySelector(".wb-attention-row");
      const glyph = document.querySelector('.wb-attention .wb-session-status[data-status="failed"]');
      return { text: getComputedStyle(row).color, glyph: getComputedStyle(glyph).color, panel: getComputedStyle(document.querySelector(".wb-attention")).backgroundColor };
    });
    const parchment = await w1.web.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(root, "attention-parchment.png"), parchment.toPNG());
    await w1.js(shellUi.toggleTone());
    return { count: listed.count, rows: listed.rows, more: listed.more, parchment: contrast };
  });

  await step("Settings shows the saved notification choices", async () => {
    w1.web.focus();
    w1.key("K", ["control"]);
    await until(() => w1.js("Boolean(document.querySelector('dialog[open].wb-command-center'))"), Boolean, "command center");
    assert(await w1.onPage(() => {
      const option = [...document.querySelectorAll(".wb-command-option")].find((node) => node.querySelector("strong")?.textContent.trim() === "Settings");
      option?.click();
      return Boolean(option);
    }), "settings command");
    const group = await until(() => w1.onPage(() => {
      const rows = [...document.querySelectorAll(".settings-panel [data-setting^='general.notifications']")];
      if (rows.length < 3 || rows.some((row) => !row.querySelector("[role=switch]"))) return null;
      return { label: document.querySelector(".settings-panel [data-setting='general.notifications']")?.closest(".wb-setting-section")?.querySelector("h3")?.textContent,
        options: rows.map((row) => [row.querySelector(".wb-setting-label")?.textContent.trim(), row.querySelector("[role=switch]").getAttribute("aria-checked") === "true"]) };
    }), (value) => value?.options.length === 3, "notification settings");
    assert.deepEqual(group, { label: "Notifications", options: [["When a session finishes", false],
      ["When a session needs you", true], ["When a session fails", true]] });
    await w1.onPage(() => document.querySelector(".settings-panel [data-setting='general.notifications'] [role=switch]").click());
    await until(() => w1.js("window.beichen.notifications.get()"), (value) => value.finished === true, "finished re-enabled from Settings");
    w1.key("Escape");
    await until(() => w1.js("!document.querySelector('.settings-panel')"), Boolean, "settings closed");
    return group;
  });

  await step("O06 Shift+Esc marks every session read and the list disappears", async () => {
    w1.web.focus();
    await w1.js("document.querySelector('.composer textarea')?.focus()");
    w1.key("Escape", ["shift"]);
    await until(() => w1.attention(), (value) => value === null, "attention list cleared");
    const stored = JSON.parse(await w1.js("localStorage.getItem('beichen-session-seen-v1')"));
    for (const id of [carry.a, carry.b, carry.c, ...carry.seeded]) assert(stored[id], "seen " + id);
    const statuses = await w1.js("[...document.querySelectorAll('.wb-session-row[data-attention]')].map((row) => row.dataset.attention)");
    assert(statuses.every((status) => status === "running" || status === "waiting"), JSON.stringify(statuses));
    return { seen: Object.keys(stored).length };
  });
}

function seedTenSessions() {
  // Ten finished sessions from other runs: five failed and five completed, none seen yet.
  const { WorkbenchStore } = require("../electron/workbench/store.cjs");
  const store = new WorkbenchStore(path.join(profile, "workbench", "state.sqlite"));
  const base = Date.now() - 60 * 60_000;
  carry.seeded = [];
  carry.seededFailed = [];
  carry.seededTitles = {};
  try {
    for (let index = 0; index < 10; index++) {
      const id = crypto.randomUUID();
      const failed = index % 2 === 0;
      const title = `Seeded ${failed ? "failure" : "result"} ${index + 1}`;
      store.putTask({ id, sessionId: id, title, cwd: project, updatedAt: base + index * 60_000, state: failed ? "failed" : "completed" });
      carry.seeded.push(id);
      carry.seededTitles[id] = title;
      if (failed) carry.seededFailed.push(id);
    }
  } finally {
    store.close();
  }
}

void (async () => {
  await fixture.start();
  if (!reopening) seedSettings();
  else {
    const models = JSON.parse(fs.readFileSync(path.join(agent, "models.json"), "utf8"));
    models.providers.fixture.baseUrl = fixture.baseUrl;
    fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify(models));
    seedTenSessions();
  }
  require("../electron/main.cjs");
  await app.whenReady();
  const first = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  first.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
  const w1 = surface(first);
  w1.web.on("console-message", (event) => { if (event.level === "error") report.rendererErrors.push(event.message.slice(0, 400)); });
  await until(() => w1.state(), (value) => Boolean(value?.sessionId), "real Pi RPC ready", 30_000);
  await until(() => w1.js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "workbench composer");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
  if (requireGpu) assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
  if (!reopening) await runPhase(w1);
  else await reopenPhase(w1);
  report.ok = report.steps.every((entry) => entry.ok);
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(async () => {
  report.providerRequests = fixture.requests.map(({ label, at }) => ({ label, at: Math.round(at) }));
  if (!reopening) fs.writeFileSync(ledger, JSON.stringify(carry, null, 2));
  else fs.writeFileSync(ledger, JSON.stringify(carry, null, 2));
  fs.writeFileSync(path.join(root, reopening ? "report-reopen.json" : "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, phase: report.phase, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
  releaseA();
  await fixture.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
