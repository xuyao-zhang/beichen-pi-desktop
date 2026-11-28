"use strict";

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");

const root = fs.realpathSync.native(process.env.BEICHEN_OPERATOR_APP_QA);
const reopening = process.argv.includes("--operator-reopen");
assert.match(path.basename(root), /^beichen-operator-app-qa-/);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const histories = path.join(agent, "sessions", "fixture");
const sessionData = path.join(root, "chromium");
const first = "a8804ec3-d017-4c65-8ee4-b013a2249738";
const second = "9f23e365-b6ca-4c59-b10e-dd8e537869c2";
const firstTitle = "First isolated operator session";
const secondTitle = "Second isolated operator session";
const firstFile = path.join(histories, first + ".jsonl");
const secondFile = path.join(histories, second + ".jsonl");
const phaseFile = path.join(root, reopening ? "report-reopen.json" : "report.json");
const report = { phase: reopening ? "reopen" : "exercise", modelRequests: 0, forbiddenCommands: [], nativeLocalCommands: 0 };
const tools = ["AskUserQuestion", "TodoWrite"];
const fields = [
  { id: "method", kind: "single", header: "Method", question: "Select an approach.", options: [
    { id: "keep", label: "Keep" }, { id: "move", label: "Move" },
  ] },
  { id: "checks", kind: "multi", header: "Checks", question: "Select two checks.", minimum: 2, maximum: 2, options: [
    { id: "runtime", label: "Runtime" }, { id: "keyboard", label: "Keyboard" }, { id: "layout", label: "Layout" },
  ] },
  { id: "notes", kind: "text", header: "Notes", question: "Enter the expected result." },
];
const items = [
  { id: "review", content: "Review result", status: "completed" },
  { id: "measure", content: "Measure second pass", status: "in_progress", activeForm: "Measuring" },
];
const exactText = "核验完成\nKeep exact case.";
const topic = "Choose how to present the fixture";
const reserved = "bEiChEn_OpErAtOr_STALE_PRESET";
const sessions = [];
const natives = [];
let controlGate;

assert(reopening ? fs.existsSync(path.join(root, "report.json")) : fs.readdirSync(root).length === 0);
for (const directory of [profile, project, histories, sessionData, path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
process.env[reserved] = "stale-fixture-value";
delete process.env.VITE_DEV_SERVER_URL;

const spawn = children.spawn;
children.spawn = function captureOperatorNative(executable, args, options) {
  const child = spawn.call(this, executable, args, options);
  if (options?.cwd !== project || !args?.includes("rpc")) return child;
  assert(!Object.keys(options.env).some((name) => name.toLowerCase() === reserved.toLowerCase()));
  const toolsIndex = args.indexOf("--tools");
  const grant = Object.fromEntries(Object.entries(options.env).filter(([name]) => /^BEICHEN_OPERATOR_/i.test(name)));
  natives.push({ pid: child.pid, listedTools: toolsIndex >= 0 ? args[toolsIndex + 1].split(",") : [], grant });
  const write = child.stdin.write;
  child.stdin.write = function preventModelTraffic(data, ...rest) {
    const { type, message } = JSON.parse(String(data));
    if (type === "get_commands" && controlGate) {
      const gate = controlGate;
      controlGate = undefined;
      gate.seen.resolve();
      void gate.release.promise.then(() => write.call(this, data, ...rest));
      return true;
    }
    if (type === "prompt" && /^\/grill-me(?: off| Delayed scope fence)?$/.test(message)) {
      report.nativeLocalCommands++;
    } else if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.forbiddenCommands.push(type);
      throw new Error("Operator fixture blocks provider requests");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

function seedSession(target, id, title) {
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: project },
    { type: "model_change", id: "model-initial", parentId: null, timestamp, provider: "fixture", modelId: "operator-model" },
    { type: "thinking_level_change", id: "thinking-initial", parentId: "model-initial", timestamp, thinkingLevel: "off" },
    { type: "message", id: "message-initial", parentId: "thinking-initial", timestamp,
      message: { role: "user", timestamp: now, content: [{ type: "text", text: title }] } },
  ];
  fs.writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

async function until(read, accepts, label) {
  const deadline = Date.now() + 15_000;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(35);
  }
  throw new Error(label + " " + JSON.stringify(value));
}

async function createNativeTools(sessionId, grant) {
  const prior = Object.fromEntries(Object.keys(grant).map((name) => [name, process.env[name]]));
  Object.assign(process.env, grant);
  try {
    const pi = await import("@earendil-works/pi-coding-agent");
    const modelRuntime = await pi.ModelRuntime.create({ allowModelNetwork: false });
    const settingsManager = pi.SettingsManager.inMemory();
    const loader = new pi.DefaultResourceLoader({ cwd: project, agentDir: agent, settingsManager, noExtensions: true,
      noSkills: true, noContextFiles: true, noPromptTemplates: true,
      additionalExtensionPaths: [path.resolve(__dirname, "../resources/pi-extensions/operator-tools.ts")] });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await pi.createAgentSession({ cwd: project, agentDir: agent, settingsManager, modelRuntime, resourceLoader: loader,
      sessionManager: pi.SessionManager.inMemory(project, { id: sessionId }), tools });
    sessions.push(session);
    await session.bindExtensions({ mode: "rpc" });
    assert.deepEqual(session.getActiveToolNames(), tools);
    assert.deepEqual(session.messages, []);
    const runner = session.extensionRunner;
    return (tool, id, params) => runner.getToolDefinition(tool).execute(id, params, undefined, undefined, runner.createContext());
  } finally {
    for (const [name, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

const provider = http.createServer((_request, response) => { report.modelRequests++; response.writeHead(500).end(); });
void (async () => {
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));
  const providerUrl = "http://127.0.0.1:" + provider.address().port + "/v1";
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: providerUrl, apiKey: "fixture-not-sent",
    models: [{ id: "operator-model", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  if (!reopening) {
    fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project, surface: "codex", profile: "codex",
      provider: "fixture", modelId: "operator-model", contextPolicy: "off", permissionMode: "plan" } }));
    seedSession(firstFile, first, firstTitle);
    seedSession(secondFile, second, secondTitle);
  }
  const originals = [firstFile, secondFile].map((file) => fs.readFileSync(file));
  process.argv.push("--capture-locale=en", "--capture-session=" + firstFile);
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production Workbench window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const state = () => js("window.beichen?.command({type:'get_state'})");
  const view = () => js("window.beichen.operator.view()");
  const click = (selector, label) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && (text === null || item.textContent.trim() === text));
    element?.click();
    return Boolean(element);
  }, selector, label ?? null), Boolean, "Finding " + selector + " " + label);
  const type = (selector, value) => evaluate((query, text) => {
    const element = document.querySelector(query);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(element, text);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }, selector, value);
  const capture = async (selector, name) => {
    const geometry = await evaluate(async (query) => {
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const panel = document.querySelector(query);
      const { width, height, y, bottom } = panel.getBoundingClientRect();
      return { width, height, visible: y >= 0 && bottom <= innerHeight, active: getComputedStyle(panel).visibility === "visible" };
    }, selector);
    assert(geometry.width > 180 && geometry.height > 30 && geometry.visible && geometry.active);
    await window.webContents.capturePage();
    await delay(150);
    fs.writeFileSync(path.join(root, name), (await window.webContents.capturePage()).toPNG());
  };
  const select = (title) => until(() => evaluate((label) => {
    const element = [...document.querySelectorAll(".wb-session-open")].find((item) => item.title.startsWith(label) && !item.disabled);
    element?.click();
    return Boolean(element);
  }, title), Boolean, "Selecting " + title);
  const open = (id) => until(state, (value) => value?.sessionId === id, "Native session " + id);
  await open(first);
  await until(() => js("window.beichen.operator.available()"), Boolean, "native marker present");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;
  // A Plan stored by an older version is never restored (Plan belongs to one session); enter it through the picker.
  assert.notEqual((await js("window.beichen.bootstrap()")).config.permissionMode, "plan");
  const beforePlan = natives.length;
  await evaluate(() => {
    const select = document.querySelector(".wb-permission-control select");
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, "plan");
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  });
  await until(() => natives.length > beforePlan, Boolean, "Pi child for Plan");
  await until(() => js("window.beichen.bootstrap()").then((value) => value.config.permissionMode), (mode) => mode === "plan", "Plan mode");
  await open(first);
  await until(() => js("window.beichen.operator.available()"), Boolean, "native marker present in Plan");
  const planChildren = natives.length;
  const { listedTools, grant } = natives.at(-1);
  assert(tools.every((name) => listedTools.includes(name)));
  assert.deepEqual(Object.keys(grant).sort(), ["BEICHEN_OPERATOR_AUTH", "BEICHEN_OPERATOR_SOCKET"]);
  const commands = (await js("window.beichen.command({type:'get_commands'})")).commands;
  assert(commands.some(({ name, source }) => name === "grill-me" && source === "extension"));
  assert(!commands.some(({ name }) => name === "beichen-workbench-operator"));

  if (!reopening) {
    const execute = await createNativeTools(first, grant);
    const ask = (id) => execute("AskUserQuestion", id, { questions: fields });
    await assert.rejects(js("window.beichen.command({type:'prompt',message:'/grill-me'})"), /operator_use_interview/);
    const answering = ask("fixture-answer");
    await until(() => js("Boolean(document.querySelector('.wb-operator-dock form'))"), Boolean, "actual docked question");
    assert.equal(await js("document.querySelectorAll('.wb-operator-panel form').length"), 1);
    await click(".wb-operator-dock input[type=radio]");
    const checked = await js(`[...document.querySelectorAll(".wb-operator-dock input[type=checkbox]")].slice(0,2).map(input => (input.click(), input.checked))`);
    assert.deepEqual(checked, [true, true]);
    await type(".wb-operator-dock textarea", exactText);
    await capture(".wb-operator-dock", "operator-question.png");
    await click(".wb-operator-dock button[type=submit]");
    assert.deepEqual((await answering).details.responses, [
      { id: "method", choices: ["keep"] }, { id: "checks", choices: ["runtime", "keyboard"] }, { id: "notes", choices: [], text: exactText },
    ]);
    assert.equal((await execute("TodoWrite", "fixture-checklist", { todos: items, expectedRevision: 0 })).details.revision, 1);
    await until(() => js("document.querySelector('.wb-operator-checklist')?.textContent"), (text) => text?.includes("1 of 2 complete"),
      "actual checklist status");
    report.answeredRealTool = true;

    const stopped = ask("fixture-stop");
    await until(view, (value) => value.pending, "pending question before native Stop");
    await js("window.beichen.stopWorkbenchRun()");
    assert.equal((await stopped).details.cause, "stop");
    report.stopSettledTool = true;

    const before = report.nativeLocalCommands;
    const gate = { seen: Promise.withResolvers(), release: Promise.withResolvers() };
    controlGate = gate;
    const delayed = js("window.beichen.operator.interview('/grill-me Delayed scope fence')").then(() => undefined, (error) => error.message);
    try {
      await Promise.race([gate.seen.promise, delay(7_000).then(() => { throw new Error("native governance was not held"); })]);
      await js("window.beichen.stopWorkbenchRun()");
    } finally { gate.release.resolve(); }
    assert.match(await delayed, /operator_scope_unavailable/);
    assert.equal(report.nativeLocalCommands, before);
    assert.equal((await view()).interview.enabled, false);
    report.stopFencedUnwrittenCommand = true;

    const switching = ask("fixture-switch");
    await until(view, (value) => value.pending, "pending before same-directory session switch");
    await select(secondTitle);
    await open(second);
    assert.equal((await switching).details.cause, "scope-changed");
    assert.deepEqual((await view()).checklist.items, []);
    await assert.rejects(execute("TodoWrite", "stale-child-scope", { todos: items }), { code: "operator_scope_unavailable" });
    assert.equal(natives.length, planChildren);
    await select(firstTitle);
    await open(first);
    assert.deepEqual((await view()).checklist.items, items);
    report.sameChildSwitchIsolated = true;

    await until(() => js("Boolean(document.querySelector('.wb-operator-checklist'))"), Boolean, "restored operator dock");
    await type(".composer > textarea", "/grill-me");
    await click(".composer .send-button");
    await until(view, (value) => value.pending?.source === "grill", "native slash opened topic question");
    await until(() => js("Boolean(document.querySelector('.wb-operator-dock textarea'))"), Boolean, "actual topic form");
    await type(".wb-operator-dock textarea", topic);
    await click(".wb-operator-dock button[type=submit]");
    await until(view, (value) => value.interview.topic === topic, "interview status");
    assert.equal(report.nativeLocalCommands, 1);
    report.nativeLocalInterview = true;
  } else {
    const settled = await view();
    assert.deepEqual(settled.checklist.items, items);
    assert.equal(settled.checklist.revision, 1);
    assert.equal(settled.interview.topic, topic);
    assert(settled.latest.some(({ responses }) => responses?.some(({ text }) => text === exactText)));
    assert(settled.latest.some(({ cause }) => cause === "stop"));
    assert(settled.latest.some(({ cause }) => cause === "scope-changed"));
    // T13: the reopened session shows the saved steps and their states in the sticky composer checklist.
    const restored = await until(() => js("Array.from(document.querySelectorAll('.wb-operator-dock .wb-operator-checklist li')).map((row) => [row.className, row.innerText])"),
      (rows) => rows.length === items.length, "restored checklist rows");
    assert.deepEqual(restored.map(([state]) => state), items.map(({ status }) => "wb-task-" + status));
    assert(restored.every(([, label], index) => label.includes(items[index].content)));
    assert(restored[1][1].includes("Measuring"));
    report.restoredChecklistUi = restored.map(([state, label]) => ({ state, label }));
    await click(".wb-inspector-tabs button", "Questions and tasks");
    await until(() => js("Boolean(document.querySelector('.wb-operator-inspector .wb-operator-history'))"), Boolean, "operator history");
    await click(".wb-operator-history summary");
    const visible = await js("document.querySelector('.wb-operator-inspector').innerText");
    assert(visible.includes("Keep exact case.") && visible.includes(topic));
    assert.equal(await js("document.querySelectorAll('.wb-operator-dock').length"), 0);
    await capture(".wb-operator-inspector", "operator-reopen.png");
    await js("window.beichen.operator.interview('/grill-me off')");
    assert.equal((await view()).interview.enabled, false);
    report.reopenedHistory = true;
  }
  assert.deepEqual([firstFile, secondFile].map((file) => fs.readFileSync(file)), originals);
  assert.equal(report.modelRequests, 0);
  assert.deepEqual(report.forbiddenCommands, []);
  report.transcriptBytesUnchanged = true;
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  for (const session of sessions) await session.dispose();
  fs.writeFileSync(phaseFile, JSON.stringify(report, null, 2) + "\n");
  provider.close();
  // The app's own before-quit cleanup runs first; the final quit then reports the verified outcome as the exit code.
  app.once("quit", () => app.exit(report.ok ? 0 : 1));
  app.quit();
});
