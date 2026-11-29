"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for delegate_task. Real Electron, the real main
// session's Pi RPC with the delegate extension, a real read-only Mission
// worker in its own managed checkout, and a counted loopback scripted provider.
//
//   BEICHEN_DELEGATION_QA=<new temp folder named beichen-delegation-qa-*> electron tests/delegation-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_DELEGATION_QA);
assert.match(path.basename(root), /^beichen-delegation-qa-/);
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

const scripts = {
  session: ({ stepInTurn }) => stepInTurn === 0
    ? { delay: 100, tool: { id: "call-delegate", name: "delegate_task", arguments: { role: "research", title: "Map the exports",
      instructions: "[[script:child]] List what src/app.ts exports." } } }
    : { delay: 100, text: "The delegated research is back." },
  child: ({ turn }) => [
    { delay: 100, tool: { id: "child-read", name: "read", arguments: { path: "src/app.ts" } } },
    { delay: 100, tool: { name: "finish_task", arguments: { summary: "src/app.ts exports ready and count.",
      checks: [{ label: "read src/app.ts", state: "passed", toolCallId: "child-read" }] } } },
    { text: "Done." },
  ][Math.min(turn, 2)],
};

async function until(read, accepts, label, timeout = 45_000) {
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
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(project, "src"));
  fs.writeFileSync(path.join(project, "src", "app.ts"), "export const ready = true;\nexport const count = 1;\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  provider = await startScriptedProvider({ scripts, defaultScript: "session" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "main-model", name: "main-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "main-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "main-model", thinkingLevel: "off", contextPolicy: "off" } }));
  fs.mkdirSync(path.join(profile, "workbench"), { recursive: true });
  fs.writeFileSync(path.join(profile, "workbench", "mission-scheduler.json"), JSON.stringify({ concurrency: 3, localModelConcurrency: 3 }));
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

  await js(shellUi.openView("Code"));
  await until(() => evaluate(() => {
    const field = document.querySelector("main.wb-conversation textarea");
    if (!field || field.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, "[[script:session]] Delegate the export survey.");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }), Boolean, "composer");
  await click("main.wb-conversation button.send-button", null);
  await until(() => js("window.beichen.command({ type: 'get_state' })"), (state) => state && !state.isStreaming && !state.pendingMessageCount &&
    provider.requests.filter((request) => !request.role).length >= 2, "the main turn to finish", 60_000);

  // The main session offered delegate_task and received only the bounded result.
  const mainRequests = provider.requests.filter((request) => !request.role);
  assert(mainRequests.every((request) => request.tools.includes("delegate_task")));
  assert.match(mainRequests[1].lastToolResult, /^Delegated research task "Map the exports" completed\.\nSummary: src\/app\.ts exports ready and count\./);
  const childRequests = provider.requests.filter((request) => request.role === "reviewer");
  assert(childRequests.length >= 2 && childRequests.every((request) => !request.firstUser.includes("Delegate the export survey")));
  report.mainResult = mainRequests[1].lastToolResult;

  // Mission Control lists the delegation with its structured result.
  await js(shellUi.openView("Mission Control"));
  const card = await until(() => evaluate(() => {
    const button = document.querySelector(".wb-mission-plan-picker .wb-select");
    if (!button) return null;
    if (button.textContent.trim() !== "Delegated · Map the exports") {
      const item = [...document.querySelectorAll("[data-menu-item^='option:']")].find((node) => node.dataset.label === "Delegated · Map the exports");
      if (item) item.click();
      else if (button.getAttribute("aria-expanded") !== "true") button.click();
      return null;
    }
    const row = document.querySelector(".wb-mission-plan-tasks li");
    return row ? { state: row.dataset.state, summary: row.querySelector(".wb-task-result-summary")?.textContent ?? null,
      evidence: row.querySelector(".wb-task-result-evidence")?.textContent ?? null } : null;
  }), (value) => value?.state === "completed" && value.summary, "delegated mission card");
  assert.deepEqual(card, { state: "completed", summary: "src/app.ts exports ready and count.", evidence: "Verified · read" });
  report.missionCard = card;
  await capture("delegation-mission-control.png");
  assert.equal(git("status", "--porcelain"), "", "the delegated research changed nothing in the project");
  report.loopbackRequests = provider.requests.length;
  report.rejectedRequests = provider.rejected.length;
  assert.equal(report.rejectedRequests, 0);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, role, script, stepInTurn, step }) => ({ at, model, role, script, stepInTurn, step }));
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  app.quit();
});

app.once("quit", () => app.exit(report.ok ? 0 : 1));
