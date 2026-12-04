"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");
const { settledCapture } = require("./fixtures/settled-shot.cjs");

const assert = require("node:assert/strict");
const children = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { pickExpression } = require("./helpers/kit-select.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_SESSION_LABEL_QA);
const reopening = process.argv.includes("--label-reopen");
assert.match(path.basename(root), /^beichen-session-label-qa-/);
const profile = path.join(root, "profile");
const cwd = path.join(root, "project");
const agent = path.join(root, "agent");
const sessionDir = path.join(agent, "sessions", "fixture");
const cache = path.join(root, "native-ids.json");
const title = "Renamed branch evidence";
const answer = "Preserved fork boundary.";
const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const report = { phase: reopening ? "reopen" : "edit", nativeProviderPackets: 0 };
assert(reopening ? fs.existsSync(cache) : fs.readdirSync(root).length === 0);
for (const directory of [profile, cwd, sessionDir, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", cwd);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const spawn = children.spawn;
children.spawn = function noModelPackets(executable, args, options) {
  const child = spawn.call(this, executable, args, options);
  if (options?.cwd !== cwd || !args?.includes("rpc")) return child;
  const write = child.stdin.write;
  child.stdin.write = function guardedWrite(data, ...rest) {
    const { type } = JSON.parse(String(data));
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.nativeProviderPackets++;
      throw new Error("Session presentation fixture allows only saved session controls");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

async function seed() {
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd, surface: "codex", profile: "codex",
    provider: "fixture", modelId: "labels", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "unused",
    models: [{ id: "labels", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const native = SessionManager.create(cwd, sessionDir);
  native.appendModelChange("fixture", "labels");
  native.appendThinkingLevelChange("off");
  native.appendMessage({ role: "user", timestamp: Date.now(), content: [{ type: "text", text: "Initial disposable question." }] });
  const entryId = native.appendMessage({ role: "assistant", timestamp: Date.now(), content: [{ type: "text", text: answer }],
    api: "openai-completions", provider: "fixture", model: "labels", stopReason: "stop",
    usage: { input: 7, output: 9, cacheRead: 0, cacheWrite: 0, totalTokens: 16, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  native.appendMessage({ role: "user", timestamp: Date.now(), content: [{ type: "text", text: "Unselected later node." }] });
  const parent = native.getSessionFile();
  return { parent, parentId: native.getSessionId(), parentHash: hash(parent), entryId };
}

async function until(observe, use, label) {
  const deadline = Date.now() + 18_000;
  let result;
  while (Date.now() < deadline) {
    result = await observe();
    if (use(result)) return result;
    await delay(30);
  }
  throw new Error(label + " " + JSON.stringify(result));
}

void (async () => {
  const fixture = reopening ? JSON.parse(fs.readFileSync(cache, "utf8")) : await seed();
  process.argv.push("--capture-locale=en", "--capture-session=" + fixture.parent);
  require("../electron/main.cjs");
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  const web = win.webContents;
  const js = (text) => web.executeJavaScript(text);
  const onPage = (fn, ...args) => js("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const state = () => js("window.beichen?.command({type:'get_state'})");
  const list = () => js("window.beichen.listWorkbenchSessions()");
  await until(state, (value) => value?.sessionId === fixture.parentId, "native parent is selected");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;

  if (!reopening) {
    await until(() => onPage((boundary) => {
      const rows = [...document.querySelectorAll(".wb-message")];
      const fork = rows.find((row) => row.textContent.includes(boundary))?.querySelector(".wb-fork-message");
      fork?.click();
      return Boolean(fork);
    }, answer), Boolean, "actual inline fork control");
    const branch = await until(list, (sessions) => sessions.some(({ parentSessionId }) => parentSessionId === fixture.parentId), "actual native branch");
    const { id, forkEntryId, path: branchFile } = branch.find(({ parentSessionId }) => parentSessionId === fixture.parentId);
    assert.equal(forkEntryId, fixture.entryId);
    fixture.childId = id;
    fixture.childFile = branchFile;
    await until(state, (value) => value?.sessionId === id, "forked native child is selected");
    // Round 4: the row's ⋯ opens a menu; "Name, colour and archive…" opens the editor.
    await js(shellUi.sessionMenu(".wb-session-row:has(.wb-session-open[aria-current=true] .wb-session-fork)", "details"));
    await until(() => js("Boolean(document.querySelector('.wb-session-editor'))"), Boolean, "live metadata form");
    await until(() => js(pickExpression(".wb-session-editor .wb-select", "olive")), Boolean, "choose the olive color");
    assert(await onPage((name) => {
      const form = document.querySelector(".wb-session-editor");
      const titleInput = form.querySelector("input[required]");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(titleInput, name);
      titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, data: name, inputType: "insertText" }));
      const pin = form.querySelector("input[type=checkbox]");
      if (!pin.checked) pin.click();
      form.querySelector("button[type=submit]").click();
      return pin.checked;
    }, title));
    await until(() => js("!document.querySelector('.wb-session-editor')"), Boolean, "saved editor");
    fixture.childHash = hash(fixture.childFile);
    fs.writeFileSync(cache, JSON.stringify(fixture));
  } else {
    await until(() => onPage((name) => {
      const row = [...document.querySelectorAll(".wb-session-open")].find((item) => item.querySelector(".wb-session-title-text").textContent === name);
      row?.click();
      return Boolean(row);
    }, title), Boolean, "reopen actual saved branch from the tree");
    await until(state, (value) => value?.sessionId === fixture.childId, "reopened native child");
  }

  const inspect = () => onPage((name) => {
    const button = [...document.querySelectorAll(".wb-session-open")].find((item) => item.querySelector(".wb-session-title-text").textContent === name);
    const fork = button?.querySelector(".wb-session-fork");
    const pin = button?.querySelector("svg.lucide-pin");
    if (!fork || !pin) return undefined;
    const row = button.closest(".wb-session-row");
    const sample = document.createElement("span");
    sample.style.color = "var(--wb-good)";
    row.append(sample);
    const observation = { label: button.querySelector(".wb-session-title-text").textContent, color: row.dataset.sessionColor,
      marker: getComputedStyle(fork).color, expected: getComputedStyle(sample).color, pin: pin.getAttribute("aria-label"),
      pinColor: getComputedStyle(pin).color, depth: parseFloat(getComputedStyle(row).paddingInlineStart),
      current: button.getAttribute("aria-current"), viewport: row.getBoundingClientRect().width > 0 };
    sample.remove();
    return observation;
  }, title);
  report.row = await until(inspect, (value) => value?.current === "true", "computed visible persisted child marker");
  assert.equal(report.row.label, title);
  assert.equal(report.row.color, "olive");
  assert.equal(report.row.marker, report.row.expected);
  assert.notEqual(report.row.marker, report.row.pinColor);
  assert.match(report.row.pin, /pin/i);
  assert(report.row.viewport);
  const saved = (await list()).find(({ id }) => id === fixture.childId);
  assert.equal(saved.title, title);
  assert.equal(saved.parentSessionId, fixture.parentId);
  assert(saved.pinned && saved.color === "olive");
  assert.equal(hash(fixture.parent), fixture.parentHash);
  assert.equal(hash(fixture.childFile), fixture.childHash);
  assert.equal(report.nativeProviderPackets, 0);
  await until(() => js(`(() => Boolean(document.querySelector('.shell-titlebar') && document.querySelector('.wb-conversation .composer')) && !/Opening…|Starting…|正在启动|正在打开/.test(document.querySelector('.app-shell')?.innerText ?? ''))()`), Boolean, "the shell is on screen before the label shot");
  const frame = await settledCapture(web, { ready: [".shell-titlebar", ".wb-conversation .composer"] });
  fs.writeFileSync(path.join(root, reopening ? "label-reopen.png" : "label-edit.png"), frame.toPNG());
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(() => {
  fs.writeFileSync(path.join(root, reopening ? "report-reopen.json" : "report.json"), JSON.stringify(report, null, 2) + "\n");
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
