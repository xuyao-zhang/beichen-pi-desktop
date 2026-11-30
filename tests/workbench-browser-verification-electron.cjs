"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow, dialog } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");
const { pickExpression, optionLabelsExpression } = require("./helpers/kit-select.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_BROWSER_ROLE_APP_QA);
assert.equal(fs.readdirSync(root).length, 0, "use an empty temporary profile");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const histories = path.join(agent, "sessions", "fixture");
const sessionData = path.join(root, "chromium");
for (const directory of [profile, project, histories, sessionData]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const report = { approvals: [], deniedCanaryHits: 0, providerRequests: 0, forbiddenNativeCommands: [], originHits: 0 };
const servers = [];
const browserChildren = [];
const first = "4954d8e1-b66f-46f8-a666-184b08daf3a1";
const second = "f8425bd2-bf82-40e8-a948-bc4f48d63a2a";

function history(id, title) {
  const target = path.join(histories, id + ".jsonl");
  const when = Date.now();
  const date = new Date(when).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp: date, cwd: project },
    { type: "model_change", id: "model-within", parentId: null, timestamp: date, provider: "fixture", modelId: "browser-model" },
    { type: "thinking_level_change", id: "thinking-within", parentId: "model-within", timestamp: date, thinkingLevel: "off" },
    { type: "message", id: "message-within", parentId: "thinking-within", timestamp: date,
      message: { role: "user", timestamp: when, content: [{ type: "text", text: title }] } },
  ];
  fs.writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return target;
}

async function serve(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

let verifier;
const serviceModule = require("../electron/browser-verifier/service.cjs");
const createVerifier = serviceModule.createBrowserVerifier;
serviceModule.createBrowserVerifier = (options) => { verifier = createVerifier(options); return verifier; };

const spawn = children.spawn;
children.spawn = function scopedCompiler(command, args, options) {
  const child = spawn.call(this, command, args, options);
  const role = args?.[0]?.endsWith("role-host.mjs");
  if (options?.cwd !== project || (!role && !args?.includes("rpc"))) return child;
  if (role) browserChildren.push(child);
  const write = child.stdin.write;
  child.stdin.write = function noInference(data, ...rest) {
    const { type } = JSON.parse(String(data));
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.forbiddenNativeCommands.push(type);
      throw new Error("Browser verification desktop fixture cannot send model requests");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

async function until(read, test, label) {
  const time = Date.now() + 12_000;
  let value;
  while (Date.now() < time) {
    value = await read();
    if (test(value)) return value;
    await delay(25);
  }
  throw new Error(label + " " + JSON.stringify(value));
}

void (async () => {
  const provider = await serve((_request, response) => {
    report.providerRequests++;
    response.writeHead(500).end();
  });
  const deniedOrigin = await serve((_request, response) => { report.deniedCanaryHits++; response.end("Never loaded"); });
  const origin = await serve((_request, response) => {
    report.originHits++;
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><meta charset='utf-8'><meta name=viewport content='width=device-width,initial-scale=1'>" +
      "<h1>Local verification page</h1><button id='increment'>Increase count</button><output id='counter'>0</output>" +
      "<img alt='' src='" + deniedOrigin + "/forbidden'><script>increment.onclick=()=>{counter.textContent='1'}</script>");
  });

  const originalModal = dialog.showMessageBox;
  dialog.showMessageBox = async (window, options) => {
    if (options?.title !== "Browser verification") return originalModal.call(dialog, window, options);
    assert(BrowserWindow.getAllWindows().includes(window));
    assert.equal(options.detail, origin + "/check");
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    report.approvals.push({ target: options.detail, defaultButton: options.buttons[0] });
    return { response: report.approvals.length === 1 ? 0 : 1, checkboxChecked: false };
  };

  const firstFile = history(first, "Browser verification source");
  history(second, "Other browser verification session");
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project,
    surface: "codex", profile: "codex", provider: "fixture", modelId: "browser-model", permissionMode: "auto" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: provider + "/v1", api: "openai-completions", apiKey: "fixture-never-sent",
    models: [{ id: "browser-model", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  process.argv.push("--capture-locale=en", "--capture-session=" + firstFile);
  require("../electron/main.cjs");

  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((item) => JSON.stringify(item)).join(",") + ")");
  const state = () => js("window.beichen?.command({type:'get_state'})");
  await until(state, (value) => value?.sessionId === first, "valid real foreground Pi source");
  const clickText = (selector, text) => until(() => evaluate((scope, label) => {
    const node = [...document.querySelectorAll(scope)].find((item) => item.textContent.trim() === label && item.getAttribute("aria-disabled") !== "true");
    if (node) node.click();
    return Boolean(node);
  }, selector, text), Boolean, text);
  const section = ".wb-browser-verification";
  const button = (label) => clickText(section + " button", label);
  const status = () => js("window.beichen.browserVerification.inspect()");
  const notice = () => js("document.querySelector('.wb-browser-verification')?.textContent");
  const change = (selector, value) => evaluate((target, desired) => {
    const element = document.querySelector(target);
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype :
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, desired);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }, selector, value);
  const selectSession = (title) => until(() => evaluate((label) => {
    const row = [...document.querySelectorAll(".wb-session-open")].find((node) => node.title.startsWith(label) && node.getAttribute("aria-disabled") !== "true");
    if (row) row.click();
    return Boolean(row);
  }, title), Boolean, title);
  const renderedSession = (title) => until(() => evaluate((label) => {
    const row = document.querySelector(".wb-session-open[aria-current=true]");
    const models = document.querySelector(".wb-browser-verification .wb-select");
    return row?.title.startsWith(label) && Boolean(models) && !models.disabled;
  }, title), Boolean, "renderer completed the native session switch");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;

  await js(shellUi.openPanel("Browser verification"));
  await until(() => js(optionLabelsExpression(".wb-browser-verification .wb-select")), (labels) => labels.length > 1,
    "lazy Browser preparation controls show a truly configured registry");
  const config = await status();
  assert(config.models.some(({ provider, modelId }) => provider === "fixture" && modelId === "browser-model"));
  assert.equal(await js("document.querySelector('.wb-browser-verification button[type=submit]').disabled"), true);
  await change(section + " input[type=url]", origin + "/check");
  await change(section + " textarea", "Check that Increase count changes the local output to 1.");
  await until(() => js(pickExpression(section + " form > label .wb-select", JSON.stringify(["fixture", "browser-model"]))), Boolean, "choose the model");
  await until(() => js(pickExpression(section + " .wb-browser-verification-selects label:nth-child(2) .wb-select", "mobile")), Boolean, "choose the viewport");
  await button("Approve origin and prepare");
  await until(notice, (value) => value?.includes("Origin approval was canceled"), "native default deny is rendered");
  assert.equal(report.originHits, 0);
  assert.equal(browserChildren.length, 0);

  await button("Approve origin and prepare");
  const prepared = (await until(status, (value) => value?.role?.phase === "prepared", "real isolated native Browser role is ready")).role;
  await until(notice, (value) => value?.includes("Start verification with selected model"), "separate explicit Start is visible only after the native attestation");
  assert.deepEqual(prepared.tools, ["browser_verify"]);
  assert.equal(prepared.seededMessages, 0);
  assert(prepared.workerSessionId && prepared.workerSessionId !== first && prepared.systemPromptBytes < 2048);
  assert.equal(browserChildren.length, 1);
  assert(report.originHits > 0);
  report.nativePrepared = { phase: prepared.phase, separatePiSession: true, systemPromptBytes: prepared.systemPromptBytes,
    tools: prepared.tools, pid: browserChildren[0].pid, origin: prepared.origin };

  // Supply actions through the approved main verifier API. The native model worker is deliberately still in Prepare.
  const scope = { root: project, sessionId: first };
  const perform = (action) => verifier.perform(prepared.id, scope, action);
  const page = await perform({ type: "snapshot" });
  assert.equal(page.snapshot.viewport.width, 390);
  const trigger = page.snapshot.controls.find((control) => control.label === "Increase count");
  const counter = page.snapshot.controls.find((control) => control.role === "status");
  assert(trigger && counter);
  assert.equal((await perform({ type: "click", target: trigger.target })).passed, true);
  assert.equal((await perform({ type: "assert", condition: { kind: "text", target: counter.target, includes: "1" } })).passed, true);
  const capture = (await perform({ type: "screenshot" })).screenshot;
  assert(capture.width > 0 && capture.height > 0);
  assert.equal((await perform({ type: "assert", condition: { kind: "screenshot", baselineId: capture.id } })).passed, true);
  await button("Cancel verification");
  const cancelled = (await until(status, (value) => value?.role?.phase === "cancelled", "actual browser and native role cancelled")).role;
  assert.equal(cancelled.report.result, "cancelled");
  assert.equal(cancelled.report.completedSteps, 5);
  await until(() => browserChildren[0].exitCode !== null || browserChildren[0].signalCode !== null, Boolean,
    "native role process exited");

  await button("Read run · Canceled");
  await until(notice, (value) => value?.includes("Actions completed 5/5"), "actual saved evidence and pass results render");
  await button("View screenshot");
  const pixels = await until(() => js("document.querySelector('.wb-browser-verification img')?.naturalWidth"), (value) => value > 0, "scoped PNG evidence renders");
  assert.equal(pixels, capture.width);
  report.savedEvidence = { actionCount: cancelled.report.completedSteps, savedReportId: cancelled.report.id, pngWidth: pixels };

  await button("Approve origin and prepare");
  await until(status, (value) => value?.role?.phase === "prepared" && value.role.id !== prepared.id, "second native role prepared for switch");
  assert.equal(browserChildren.length, 2);
  await selectSession("Other browser verification session");
  await until(state, (value) => value?.sessionId === second, "same workspace other native session");
  await until(status, (value) => value?.role === null, "prior role hidden in the new session");
  await until(() => browserChildren[1].exitCode !== null || browserChildren[1].signalCode !== null, Boolean,
    "scope switch cancels the old native verification process");
  assert.deepEqual(await js("window.beichen.browserVerification.list()"), []);
  await assert.rejects(js("window.beichen.browserVerification.read(" + JSON.stringify(cancelled.report.id) + ")"), /verification_unavailable/);
  await selectSession("Browser verification source");
  await until(state, (value) => value?.sessionId === first, "first native session reopened");
  await renderedSession("Browser verification source");
  assert((await js("window.beichen.browserVerification.list()")).some(({ id }) => id === cancelled.report.id));
  await button("Saved verification runs");
  await until(notice, (value) => value?.includes(origin + "/check"), "durable evidence returns only in the source scope");

  await js("window.beichen.setWorkbenchPermissionMode('plan')");
  const plan = await until(status, (value) => value?.canRun === false, "Plan keeps only read access");
  assert.deepEqual(plan.models, []);
  await assert.rejects(js("window.beichen.browserVerification.prepare({})"), /plan_mode/);
  assert((await js("window.beichen.browserVerification.list()")).some(({ id }) => id === cancelled.report.id));
  assert.equal(report.deniedCanaryHits, 0);
  assert.equal(report.providerRequests, 0);
  assert.deepEqual(report.forbiddenNativeCommands, []);
  report.safeSessionSwitch = true;
  report.planReadOnly = true;
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(() => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  for (const server of servers) server.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
