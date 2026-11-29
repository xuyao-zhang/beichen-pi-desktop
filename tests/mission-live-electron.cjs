"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for a running Mission worker's live output and
// owner messages. Real Electron, Mission Control, a real Pi worker in its own
// managed checkout and a counted loopback scripted provider. Proves: the task
// row's Live output shows what the worker streams and the tools it starts; a
// message typed in the row reaches the worker's conversation at its next step
// (and shows in the tail); both themes keep it legible; keyboard reachable.
//
//   BEICHEN_MISSION_LIVE_QA=<new empty temp folder named beichen-mission-live-qa-*> electron tests/mission-live-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { contrastAudit } = require("./fixtures/visual-audit.cjs");

const qaRoot = process.env.BEICHEN_MISSION_LIVE_QA;
if (!qaRoot || !fs.existsSync(qaRoot) || !/^beichen-mission-live-qa-/.test(path.basename(qaRoot)) || fs.readdirSync(qaRoot).length) {
  process.stderr.write("Set BEICHEN_MISSION_LIVE_QA to a new empty folder named beichen-mission-live-qa-*\n");
  process.exit(1);
}
const root = fs.realpathSync.native(qaRoot);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const screens = path.join(root, "screens");
const report = { startedAt: new Date().toISOString(), screenshots: [] };
const OWNER = "Also check README.md before you finish.";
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

let messageSent;
const scripts = { live: async ({ lastUser, toolResults }) => {
  const readme = toolResults.some(({ id }) => id === "read-readme");
  if (lastUser === OWNER && !readme) return { delay: 300, tool: { id: "read-readme", name: "read", arguments: { path: "README.md" } } };
  if (readme) return { delay: 300, text: "Checked README.md as asked. Done." };
  if (!toolResults.length) return { text: "Inspecting src/app.ts first.", tool: { id: "read-app", name: "read", arguments: { path: "src/app.ts" } } };
  await Promise.race([messageSent.promise, delay(60_000)]);
  return { delay: 100, tool: { id: "list-src", name: "ls", arguments: { path: "src" } } };
} };

async function until(read, accepts, label, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(50);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 2500));
}

let provider;
void (async () => {
  messageSent = Promise.withResolvers();
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(project, "src"));
  fs.writeFileSync(path.join(project, "src", "app.ts"), "export const ready = true;\n");
  fs.writeFileSync(path.join(project, "README.md"), "# Live fixture\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  provider = await startScriptedProvider({ scripts, defaultScript: "live" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "worker-model", name: "worker-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "worker-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "worker-model", thinkingLevel: "off", contextPolicy: "off" } }));
  // Mission notifications are recorded instead of shown on the desktop.
  const notifications = [];
  require("../electron/orchestration/mission-notifications.cjs").setMissionNotificationFactory((options) => ({
    on() {}, show() { notifications.push(options); } }));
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
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await delay(120);
    const file = path.join(screens, name);
    fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(file);
  };
  await until(() => js("typeof window.beichen?.command === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  await js(shellUi.openView("Mission Control"));
  const mission = await js(`window.beichen.createWorkbenchMission({ title: "Live survey", tasks: [{ key: "survey", title: "Survey the exports",
    role: "executor", text: "[[script:live]] Survey the exports.", model: { provider: "fixture", modelId: "worker-model", thinkingLevel: "off" } }] })`);
  // The mission picker is a kit select: open its menu, choose the row.
  await until(() => evaluate((id, label) => {
    const button = document.querySelector(".wb-mission-plan-picker .wb-select");
    if (!button) return false;
    if (button.dataset.value === id) return true;
    const item = [...document.querySelectorAll("[data-menu-item^='option:']")].find((node) => node.dataset.label === label);
    if (item) item.click();
    else if (button.getAttribute("aria-expanded") !== "true") button.click();
    return false;
  }, mission.id, "Live survey"), Boolean, "select the mission");
  await click(".wb-project-missions button", "Start mission");

  // The running row offers Live output; opening it shows the streamed text and the tool start.
  const row = ".wb-mission-plan-tasks li[data-task-key=survey]";
  await until(() => js(`(() => { const item = document.querySelector('${row} details.wb-mission-item'); if (item && !item.open) item.open = true; return Boolean(document.querySelector('${row} .wb-mission-live summary')); })()`), Boolean, "live output offered once the row is open", 60_000);
  await js(`document.querySelector('${row} .wb-mission-live summary').focus(); true`);
  assert.equal(await js("document.activeElement?.tagName"), "SUMMARY", "the live output toggle is keyboard reachable");
  await js(`document.querySelector('${row} .wb-mission-live summary').click(); true`);
  const tail = () => js(`document.querySelector('${row} .wb-mission-live-tail')?.textContent ?? ''`);
  report.firstTail = await until(tail, (text) => text.includes("Inspecting src/app.ts first.") && text.includes("› read"), "streamed text and tool start");
  assert.equal(await js(`document.querySelector('${row} .wb-mission-live-tail').getAttribute('aria-live')`), "polite");
  await capture("mission-live-output.png");
  // Both themes keep the running row's live output legible (measured while the worker waits).
  report.contrast = {};
  for (const tone of ["charcoal", "parchment"]) {
    if (await js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone") !== tone) {
      await js(shellUi.toggleTone());
      await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === tone, tone);
      await delay(250);
    }
    const audit = await js("(" + contrastAudit.toString() + ")(" + JSON.stringify(row + " .wb-mission-live") + ")");
    report.contrast[tone] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures };
    assert.deepEqual(audit.failures, [], tone + " contrast");
    await capture("mission-live-" + tone + ".png");
  }

  // A message typed in the row reaches the worker at its next step.
  await evaluate((query, value) => {
    const input = document.querySelector(query + " .wb-mission-live-message input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, row, OWNER);
  await click(`${row} .wb-mission-live-message button`, "Send");
  await until(() => js(`document.querySelector('${row} .wb-mission-live-note')?.textContent ?? ''`),
    (text) => /message waiting for the worker|Sent\. The worker reads it at its next step\./.test(text), "message queued");
  messageSent.resolve();
  report.messageTail = await until(tail, (text) => text.includes("» " + OWNER), "the owner message in the tail");
  const done = await until(() => js("window.beichen.listWorkbenchMissions()"), (plans) => ["completed", "failed"].includes(plans.find((plan) => plan.id === mission.id)?.tasks[0].task?.state),
    "the worker to finish", 90_000);
  const task = done.find((plan) => plan.id === mission.id).tasks[0].task;
  assert.equal(task.state, "completed");
  assert.deepEqual(task.result.ledger.map(({ id }) => id), ["read-app", "list-src", "read-readme"]);
  assert.ok(provider.requests.some((request) => request.lastUser === OWNER), "the model received the owner's message");
  // The project's window is in the background, so the finished Mission notifies once.
  report.notifications = await until(() => notifications, (list) => list.some(({ title }) => title === "Mission finished"), "Mission notification");
  assert.deepEqual(report.notifications.filter(({ title }) => title === "Mission finished"), [{ title: "Mission finished", body: "Live survey", silent: true }]);
  // The finished row no longer offers live output.
  await until(() => js(`Boolean(document.querySelector('${row} .wb-mission-live'))`), (value) => value === false, "live output closes with the run");
  assert.deepEqual(Object.keys(report.contrast), ["charcoal", "parchment"]);
  assert.equal(git("status", "--porcelain"), "", "the worker's own checkout kept the project untouched");
  report.loopbackRequests = provider.requests.length;
  assert.equal(provider.rejected.length, 0);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
