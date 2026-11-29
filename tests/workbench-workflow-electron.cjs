"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { DatabaseSync } = require("node:sqlite");
const { app, BrowserWindow } = require("electron");

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-workflow-electron-"));
const cwd = path.join(root, "project");
const agent = path.join(root, "pi");
const userData = path.join(root, "user");
const sessionData = path.join(root, "session");
for (const folder of [cwd, agent, userData, sessionData]) fs.mkdirSync(folder);
fs.writeFileSync(path.join(cwd, "README.md"), "Fixture source\n");
fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline-fixture", models: [
    { id: "offline", name: "Offline fixture", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 },
  ],
} } }));
fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
fs.writeFileSync(path.join(userData, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
  defaults: { cwd, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" } }));
app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_OFFLINE = "1";
delete process.env.PI_CODING_AGENT_SESSION_DIR;
process.argv.push("--capture-locale=en");
require("../electron/main.cjs");

async function until(check, description) {
  const end = Date.now() + 12_000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  const window = BrowserWindow.getAllWindows()[0];
  const view = window && !window.isDestroyed() ? await window.webContents.executeJavaScript("document.body?.innerText") : "";
  throw new Error(description + "\n" + view);
}

async function verify() {
  const win = await until(() => BrowserWindow.getAllWindows()[0], "Workbench window");
  win.setBounds({ x: 10, y: 10, width: 1090, height: 740 });
  const js = (code) => win.webContents.executeJavaScript(code);
  await until(() => js("typeof window.beichen?.workflows?.list === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), "Real Workflow preload");
  const state = await js("window.beichen.command({type:'get_state'})");
  assert(state.sessionId);
  assert.equal(state.model.id, "offline");
  assert.equal(await js("typeof require"), "undefined");
  const gpu = (await app.getGPUInfo("complete")).auxAttributes.glRenderer;
  const feature = app.getGPUFeatureStatus().gpu_compositing;
  if (process.env.BEICHEN_EXPECT_WORKFLOW_GPU) {
    assert(gpu.includes(process.env.BEICHEN_EXPECT_WORKFLOW_GPU), gpu);
    assert.match(feature, /^enabled/);
  }

  const click = async (selector, label) => {
    const clicked = await js(`(() => {
      const items = document.querySelectorAll(${JSON.stringify(selector)});
      const selected = Array.from(items).find((item) => item.textContent.trim() === ${JSON.stringify(label)});
      if (selected && !selected.disabled) { selected.click(); return true; } return false;
    })()`);
    assert(clicked, label);
  };
  const write = (selector, value) => js(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    if (!field) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  const slash = async (text, initial) => {
    await until(() => js("!document.querySelector('main.wb-conversation')?.hidden"), "Code conversation");
    assert(await write("main.wb-conversation textarea", text));
    await until(() => js("!!document.querySelector('main.wb-conversation button.send-button:not([disabled])')"), "Composer command ready");
    await js("document.querySelector('main.wb-conversation button.send-button').click()");
    await until(() => js(`Array.from(document.querySelectorAll(".wb-workflow-dialog textarea")).some((field) => field.value === ${JSON.stringify(initial)})`), "Workflow intercepts " + text);
  };
  for (const [command, phrase, title] of [["/plan", "Inspect scope", "New workflow"], ["/swarm", "Map dependencies", "Swarm planning"]]) {
    await slash(command + " " + phrase, phrase);
    await until(() => js("document.querySelector('.wb-workflow-dialog select')?.value === 'planner'"), title);
    await click(".wb-workflow-dialog button", "Close");
    assert.deepEqual(await js("window.beichen.workflows.list()"), []);
    await js(shellUi.openView("Code"));
  }
  await js(shellUi.openView("Workflows"));
  await until(() => js("!!document.querySelector('.wb-workflow-panel')"), "Reopened workflow list");
  assert.equal(await js("!!document.querySelector('.wb-workflow-dialog')"), false);
  await js(shellUi.openView("Code"));
  await slash("/run-workflow Review fixture README", "Review fixture README");
  assert(await write(".wb-workflow-dialog .wb-workflow-form-row > label input", "Reviewed fixture workflow"));
  assert(await write(".wb-workflow-dialog fieldset input[maxlength='120']", "Read fixture README"));
  assert(await write(".wb-workflow-dialog fieldset .wb-workflow-form-row textarea", "README.md"));
  await click(".wb-workflow-dialog button", "Save draft");
  const draft = await until(() => js("window.beichen.workflows.list().then(([entry]) => entry?.state === 'draft' && entry)"), "Durable reviewed workflow draft");
  assert.equal(draft.title, "Reviewed fixture workflow");
  assert.deepEqual(draft.tasks[0].fileScope, ["README.md"]);
  assert.deepEqual(draft.tasks[0].model, { provider: "fixture", modelId: "offline", thinkingLevel: "off" });
  await until(() => js("!!document.querySelector('.wb-workflow-body .wb-workflow-status[data-state=draft]')"), "Draft in real Workflow panel");
  await click(".wb-workflow-body button", "Review and approve");
  await click(".wb-workflow-dialog button", "Approve this revision");
  await until(() => js("!!document.querySelector('.wb-workflow-body .wb-workflow-status[data-state=approved]')"), "Approval in real Workflow panel");
  await click(".wb-workflow-body button", "Stop");
  await until(() => js("!!document.querySelector('.wb-workflow-body .wb-workflow-status[data-state=cancelled]')"), "Cancel approved draft");
  assert.deepEqual(await js("window.beichen.listWorkbenchMissions()"), []);
  const session = await js("window.beichen.command({type:'get_messages'})");
  assert.deepEqual(session.messages, []);
  const database = new DatabaseSync(path.join(userData, "workbench", "workflows.sqlite"), { readOnly: true });
  try {
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM workflow_attempts").get().n, 0);
    assert.equal(database.prepare("SELECT state FROM workflow_intents WHERE id=?").get(draft.id).state, "cancelled");
  } finally { database.close(); }
  assert.equal(fs.readFileSync(path.join(cwd, "README.md"), "utf8"), "Fixture source\n");
  console.log(JSON.stringify({ gpu, composing: feature, state: "cancelled", attempts: 0, nativeMessages: 0, root }));
}

let status = 0;
app.on("will-quit", () => { if (status) app.exit(status); });
app.whenReady().then(verify).catch((error) => { status = 1; console.error(error); }).finally(() => app.quit());
