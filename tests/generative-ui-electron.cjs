"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for /generative_ui (O12). Real Electron, the real
// main session's Pi RPC, and a counted loopback scripted provider. Proves: the
// command reaches the model as one ordinary tracked prompt; the Agent's
// interactive artifact mounts its debug controls in the Artifacts panel; mouse
// and keyboard input update the views reproducibly; values outside the
// declaration are refused; and nothing the Agent wrote executes (an HTML
// payload renders as text, a publication carrying script is refused).
//
//   BEICHEN_GENERATIVE_UI_QA=<new empty temp folder named beichen-generative-ui-qa-*> electron tests/generative-ui-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { contrastAudit } = require("./fixtures/visual-audit.cjs");
const { debugArtifact, PAYLOAD } = require("./fixtures/generative-ui.cjs");
const { pickExpression } = require("./helpers/kit-select.cjs");

const qaRoot = process.env.BEICHEN_GENERATIVE_UI_QA;
if (!qaRoot || !fs.existsSync(qaRoot) || !/^beichen-generative-ui-qa-/.test(path.basename(qaRoot)) || fs.readdirSync(qaRoot).length) {
  process.stderr.write("Set BEICHEN_GENERATIVE_UI_QA to a new empty folder named beichen-generative-ui-qa-*\n");
  process.exit(1);
}
const root = fs.realpathSync.native(qaRoot);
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

const scripts = { session: ({ lastUser, stepInTurn }) => {
  if (!/^Build interactive debug controls for: /.test(lastUser ?? "")) return { text: "Unscripted turn." };
  return [
    { delay: 50, tool: { id: "call-publish", name: "publish_artifact", arguments: { kind: "interactive", title: "Latency debug", content: debugArtifact } } },
    // A second publication that tries to carry code is refused by the schema.
    { delay: 50, tool: { id: "call-script", name: "publish_artifact", arguments: { kind: "interactive", title: "Latency debug with code",
      content: { ...debugArtifact, script: "window.__generativePwned = 2" } } } },
    { delay: 50, text: "Published the latency debug controls." },
  ][Math.min(stepInTurn, 2)];
} };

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
  fs.writeFileSync(path.join(project, "README.md"), "Latency fixture\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  provider = await startScriptedProvider({ scripts, defaultScript: "session" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "main-model", name: "main-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "main-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "main-model", thinkingLevel: "off", contextPolicy: "off" } }));
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const click = (selector, label) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && item.offsetParent !== null &&
      (text === null || item.textContent.trim() === text));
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
  const state = () => js("window.beichen.command({ type: 'get_state' })");

  await until(() => js("typeof window.beichen?.command === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  // 1. The slash menu offers the command; sending it is one ordinary tracked prompt.
  await js(shellUi.openView("Code"));
  const setDraft = (value) => until(() => evaluate((text) => {
    const field = document.querySelector("main.wb-conversation textarea");
    if (!field || field.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, value), Boolean, "composer");
  await setDraft("");
  window.webContents.focus();
  await js("document.querySelector('main.wb-conversation textarea').blur(); document.querySelector('main.wb-conversation textarea').focus()");
  for (const character of "/generative") window.webContents.sendInputEvent({ type: "char", keyCode: character });
  const offered = await until(() => js("[...document.querySelectorAll('.wb-slash-menu [role=option]')].map((item) => item.textContent).join(' | ')"),
    (text) => /generative_ui/.test(text), "slash menu offers /generative_ui");
  report.slashMenu = offered;
  await setDraft("/generative_ui latency budget by region");
  await click("main.wb-conversation button.send-button", null);
  await until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount && provider.requests.length >= 3, "the turn to finish", 60_000);
  const [first, second, third] = provider.requests;
  assert.match(first.lastUser, /^Build interactive debug controls for: latency budget by region\n/);
  assert(first.tools.includes("publish_artifact"));
  assert.match(second.lastToolResult, /"kind":"interactive"/);
  assert.match(third.lastToolResult, /Invalid artifact/, "a publication carrying script is refused");
  report.prompt = first.lastUser.split("\n")[0];
  report.refused = third.lastToolResult.slice(0, 200);

  // 2. The Artifacts panel mounts the controls; inputs update the views.
  await js(shellUi.openPanel("Artifacts"));
  const metric = () => js("document.querySelector('.wb-artifact-metric')?.textContent ?? ''");
  const rows = () => js("document.querySelectorAll('.wb-artifact-table tbody tr').length");
  const bars = () => js("document.querySelectorAll('.wb-artifact-bars li').length");
  await until(metric, (value) => value === "2", "initial metric");
  assert.equal(await rows(), 3);
  assert.equal(await bars(), 3);
  const controls = await evaluate(() => [...document.querySelectorAll(".wb-artifact-controls label")].map((label) => label.textContent.trim()));
  assert.deepEqual(controls.map((label) => label.replace(/\d+$/, "").replace(/eu.*$/s, "").trim()), ["Latency budget (ms)", "Region", "Cached only"]);
  const setControl = (selector, value) => evaluate((query, next) => {
    const element = document.querySelector(query);
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    if (element.type === "checkbox") { element.click(); return true; }
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, next);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    return true;
  }, selector, value);
  await setControl(".wb-artifact-controls input[type=range]", "300");
  await until(metric, (value) => value === "3", "metric after raising the budget");
  await setControl(".wb-artifact-controls input[type=range]", "200");
  await until(metric, (value) => value === "2", "the same value gives the same view");
  await until(() => js(pickExpression(".wb-artifact-controls .wb-select", "us")), Boolean, "choose the us region");
  await until(rows, (value) => value === 2, "table filtered to us");
  await setControl(".wb-artifact-controls input[type=checkbox]", true);
  await until(bars, (value) => value === 2, "bars filtered to cached routes");
  // Keyboard: a real ArrowRight on the focused slider moves it by one step.
  await js("document.querySelector('.wb-artifact-controls input[type=range]').focus()");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Right" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Right" });
  await until(() => js("document.querySelector('.wb-artifact-controls input[type=range]').value"), (value) => value === "250", "keyboard step");
  await until(metric, (value) => value === "2", "metric at 250");
  await click(".wb-artifact-controls button", "Reset controls");
  await until(() => Promise.all([metric(), rows(), bars()]), ([value, tableRows, points]) => value === "2" && tableRows === 3 && points === 3, "reset to the declared initial values");

  // 3. Reproducible through the host evaluation, and only declared inputs are accepted.
  const listed = await js("window.beichen.listWorkbenchArtifacts()");
  const artifact = listed.find((item) => item.kind === "interactive");
  assert.equal(listed.filter((item) => item.kind === "interactive").length, 1, "the refused publication saved nothing");
  const pointer = { id: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash };
  const evaluated = (controls) => js("window.beichen.evaluateWorkbenchArtifact(" + JSON.stringify({ ...pointer, controls }) + ")");
  assert.deepEqual(await evaluated({ threshold: 300, region: "us" }), await evaluated({ threshold: 300, region: "us" }));
  await assert.rejects(evaluated({ threshold: 999 }), /slider value/);
  await assert.rejects(evaluated({ shell: "rm" }), /Invalid artifact/);

  // 4. Nothing the Agent wrote executed: the payload is text, never an element.
  assert.equal(await js("window.__generativePwned ?? null"), null);
  assert.equal(await js("document.querySelectorAll('.wb-artifact-panel img, .wb-artifact-panel iframe, .wb-artifact-panel script').length"), 0);
  assert.equal(await evaluate((payload) => [...document.querySelectorAll(".wb-artifact-table td")].some((cell) => cell.textContent === payload), PAYLOAD), true);

  // 5. Both themes keep the controls and views legible.
  report.contrast = {};
  for (const tone of ["charcoal", "parchment"]) {
    if (await js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone") !== tone) {
      await js(shellUi.toggleTone());
      await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === tone, tone);
      await delay(250);
    }
    await js("document.querySelector('.wb-artifact-controls').scrollIntoView({ block: 'start' })");
    await until(() => js("(() => { let o = 1; for (let n = document.querySelector('.wb-artifact-controls'); n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; })()"),
      (value) => value === 1, "settled pane opacity", 5000);
    const audit = await js("(" + contrastAudit.toString() + ")('.wb-artifact-controls')");
    report.contrast[tone] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures };
    assert(audit.measured >= 3, tone + " measured " + audit.measured);
    assert.deepEqual(audit.failures, [], tone + " contrast");
    await capture("generative-ui-" + tone + ".png");
  }
  assert.equal(git("status", "--porcelain"), "", "the debug controls changed nothing in the project");
  report.loopbackRequests = provider.requests.length;
  assert.equal(provider.rejected.length, 0);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, script, stepInTurn, step }) => ({ at, model, script, stepInTurn, step }));
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
