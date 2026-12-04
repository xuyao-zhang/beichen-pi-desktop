"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Production desktop acceptance for the Code composer run context (W14), the
// explicit Windows network policy and its execution audit (E05) and
// outside-Worktree file approvals (E06, E07).
//
// Run with an empty disposable directory:
//   BEICHEN_PROJECT_ENV_QA=%TEMP%\beichen-project-env-qa-<id> electron tests/project-env-electron.cjs --require-RTX5080
// No provider is reachable: the fixture provider answers 500 on loopback and
// every inference command written to Pi is refused or replaced by get_state.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, dialog } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_PROJECT_ENV_QA || "");
assert.match(path.basename(root), /^beichen-project-env-qa-/);
assert.equal(fs.readdirSync(root).length, 0, "use an empty temporary QA directory");
const repository = path.join(__dirname, "..");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const otherProject = path.join(root, "other project");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
const references = path.join(root, "reference docs");
const outside = path.join(root, "outside files");
const notes = path.join(outside, "notes.txt");
const second = path.join(outside, "second.txt");
const notesBytes = Buffer.from("outside fixture line one\r\nline two\r\n");
const windows = process.env.SystemRoot || "C:\\Windows";
const curl = path.join(windows, "System32", "curl.exe");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const report = { root, providerRequests: 0, forbidden: [], prompts: [], natives: [], steps: [], timings: {} };
const sessions = [];
let providerServer;
let loopback;

for (const directory of [profile, project, otherProject, agent, sessionData, references, outside, path.join(root, "home")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");
// The native folder picker returns the disposable reference folder.
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [references] });

function git(cwd, ...args) {
  return children.execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
}
function initRepository(directory, file, text) {
  git(directory, "init", "-b", "main");
  fs.writeFileSync(path.join(directory, file), text);
  git(directory, "add", ".");
  git(directory, "-c", "user.name=Env QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
}
initRepository(project, "README.md", "# Project env QA\n");
initRepository(otherProject, "README.md", "# Other project\n");
fs.writeFileSync(path.join(references, "guide.md"), "# Reference guide\nThe reference folder is read-only context.\nThird line\n");
fs.writeFileSync(notes, notesBytes);
fs.writeFileSync(second, "second outside file\n");
for (const helper of ["beichen-windows-sandbox.exe", "beichen-approved-file.exe"]) {
  if (fs.statSync(path.join(repository, "output", "native", helper), { throwIfNoEntry: false })?.isFile()) continue;
  // A load-time throw leaves Electron running with an error dialog, so a missing prerequisite exits non-zero here.
  process.stderr.write(`build output/native/${helper} first (npm run prepare:sandbox)
`);
  process.exit(1);
}

const natives = [];
const spawn = children.spawn;
children.spawn = function captureNative(command, args, options) {
  const child = spawn.call(this, command, args, options);
  if (!args?.includes("rpc") || !options?.env?.BEICHEN_WORKBENCH_WORKSPACE_STATE) return child;
  const env = Object.fromEntries(Object.entries(options.env).filter(([name]) => /^BEICHEN_(?:OUTSIDE_FILE|WORKBENCH)_/.test(name)));
  const toolsAt = args.indexOf("--tools");
  const native = { pid: child.pid, cwd: options.cwd, env, tools: toolsAt >= 0 ? args[toolsAt + 1].split(",") : [] };
  natives.push(native);
  report.natives.push({ pid: child.pid, cwd: options.cwd, mode: env.BEICHEN_WORKBENCH_PERMISSION_MODE,
    outsideBroker: Boolean(env.BEICHEN_OUTSIDE_FILE_PIPE), tools: native.tools });
  const write = child.stdin.write;
  child.stdin.write = function withoutInference(data, ...rest) {
    let message;
    try { message = JSON.parse(String(data)); } catch { return write.call(this, data, ...rest); }
    if (message.type === "prompt") {
      // Record the exact prepared prompt and answer it locally: no model request is made.
      report.prompts.push({ message: message.message, cwd: options.cwd, pid: child.pid });
      return write.call(this, JSON.stringify({ type: "get_state", id: message.id }) + "\n", ...rest);
    }
    if (["steer", "follow_up", "compact"].includes(message.type)) {
      report.forbidden.push(message.type);
      throw new Error("Project environment fixture blocks inference");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

async function until(read, accept, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    try { value = await read(); } catch (error) { value = { error: error.message }; }
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 600));
}

async function nativeSession(cwd, sessionId, env, extension, tools) {
  const prior = { ...process.env };
  Object.assign(process.env, env);
  try {
    const pi = await import("@earendil-works/pi-coding-agent");
    const modelRuntime = await pi.ModelRuntime.create({ allowModelNetwork: false });
    const settingsManager = pi.SettingsManager.inMemory();
    const loader = new pi.DefaultResourceLoader({ cwd, agentDir: agent, settingsManager, noExtensions: true, noSkills: true,
      noContextFiles: true, noPromptTemplates: true, additionalExtensionPaths: [path.join(repository, "resources", "pi-extensions", extension)] });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await pi.createAgentSession({ cwd, agentDir: agent, settingsManager, modelRuntime, resourceLoader: loader,
      sessionManager: pi.SessionManager.inMemory(cwd, { id: sessionId }), tools });
    sessions.push(session);
    await session.bindExtensions({ mode: "rpc" });
    const runner = session.extensionRunner;
    return {
      active: () => session.getActiveToolNames(),
      async call(tool, input, signal) {
        const id = "qa-" + randomUUID();
        const decision = await runner.emitToolCall({ type: "tool_call", toolName: tool, toolCallId: id, input });
        if (decision?.block) throw new Error("blocked: " + decision.reason);
        return runner.getToolDefinition(tool).execute(id, input, signal, undefined, runner.createContext());
      },
    };
  } finally {
    for (const key of Object.keys(env)) {
      if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
    }
  }
}

void (async () => {
  providerServer = http.createServer((_request, response) => { report.providerRequests++; response.writeHead(500).end(); });
  await new Promise((resolve, reject) => providerServer.once("error", reject).listen(0, "127.0.0.1", resolve));
  let loopbackHits = 0;
  loopback = http.createServer((_request, response) => { loopbackHits++; response.end("loopback fixture\n"); });
  await new Promise((resolve, reject) => loopback.once("error", reject).listen(0, "127.0.0.1", resolve));
  const loopbackUrl = "http://127.0.0.1:" + loopback.address().port + "/";
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + providerServer.address().port + "/v1", api: "openai-completions", apiKey: "fixture-not-sent",
    models: [{ id: "fixture-model", name: "Fixture Reasoner", reasoning: true, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project, surface: "codex",
    profile: "codex", provider: "fixture", modelId: "fixture-model", contextPolicy: "off", permissionMode: "bypass" },
    // Bypass is unlocked in Settings → Safety, but a stored Bypass from an older version is never restored.
    permissions: { bypassUnlocked: true } }));

  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production Workbench window");
  const js = (source) => window.webContents.executeJavaScript(source, true);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const state = () => js("window.beichen.command({type:'get_state'})");
  const step = (name, data = {}) => report.steps.push({ name, at: Date.now(), ...data });
  const click = (selector, text, label = selector + " " + text) => until(() => evaluate((query, value) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled &&
      (value === null || item.textContent.trim() === value || item.getAttribute("aria-label") === value));
    element?.click();
    return Boolean(element);
  }, selector, text ?? null), Boolean, "click " + label);
  const text = (selector) => evaluate((query) => [...document.querySelectorAll(query)].map((item) => item.textContent).join("\n"), selector);
  let stripOn = false;
  // Round 4: the chips moved to the title-bar environment popover; the strip above the composer is the interface.runContext preference.
  const chips = async () => { if (!stripOn) stripOn = await js(shellUi.setPreference("interface.runContext", true)); return chipRows(); };
  // Round 10: the strip no longer repeats Permission, Model and Thinking; they are read from the composer footer, and the strip must not carry them.
  const chipRows = () => evaluate(() => {
    const rows = Object.fromEntries([...document.querySelectorAll(".wb-run-context .wb-run-chip")].map((item) => {
      const label = item.querySelector(".wb-run-chip-label")?.textContent ?? "";
      return [label, { value: item.querySelector(".wb-run-chip-value")?.textContent ?? "", title: item.querySelector("[data-wb-tip]")?.getAttribute("title") ?? "",
        tone: item.dataset.tone ?? "" }];
    }));
    const strip = document.querySelector(".wb-run-context");
    if (strip) {
      for (const label of ["Permission", "Model", "Thinking", "权限", "模型", "思考"]) if (rows[label]) throw new Error("the strip repeats " + label);
      const mode = document.querySelector(".wb-permission-trigger");
      const pill = document.querySelector(".model-summary-pill");
      if (mode) rows.Permission = { value: mode.textContent.trim(), title: "", tone: "" };
      if (pill) { rows.Model = { value: pill.querySelector("strong")?.textContent ?? "", title: "", tone: "" };
        rows.Thinking = { value: pill.querySelector("span")?.textContent ?? "", title: "", tone: "" }; }
    }
    return rows;
  });
  const capture = async (selector, name) => {
    const box = await evaluate(async (query) => {
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const element = document.querySelector(query);
      element?.scrollIntoView({ block: "nearest" });
      const rect = element?.getBoundingClientRect();
      return rect ? { x: Math.max(0, Math.floor(rect.x) - 4), y: Math.max(0, Math.floor(rect.y) - 4),
        width: Math.ceil(rect.width) + 8, height: Math.ceil(rect.height) + 8 } : undefined;
    }, selector);
    assert.ok(box && box.width > 120 && box.height > 18, "visible " + selector);
    await delay(120);
    fs.writeFileSync(path.join(root, name), (await window.webContents.capturePage(box)).toPNG());
    report.screenshots = [...(report.screenshots ?? []), name];
  };

  await until(state, (value) => Boolean(value?.sessionId), "real Pi RPC ready");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  // --- A managed Worktree session is the execution directory. ---
  const created = await js("window.beichen.createManagedWorkbenchSession({ title: 'Project env QA' })");
  const sessionA = created.session.id;
  await until(state, (value) => value?.sessionId === sessionA, "managed session selected");
  const worktree = (await js("window.beichen.bootstrap()")).config.cwd;
  assert.notEqual(path.resolve(worktree).toLowerCase(), path.resolve(project).toLowerCase());
  assert.ok(fs.existsSync(path.join(worktree, "README.md")));
  step("managed-session", { sessionA, worktree });

  // --- W14: the composer header shows the effective context read back from the host. ---
  const started = Date.now();
  const header = await until(chips, (value) => value.Environment && value.Worktree && value.Network && value.Model && value.Role &&
    value.Thinking && value.Permission && value.Project, "composer run context");
  report.timings.runContextVisibleMs = Date.now() - started;
  assert.match(header.Environment.value, /Local · sandboxed/);
  assert.match(header.Environment.title, /Verified/);
  assert.equal(header.Project.value, "project");
  assert.match(header.Worktree.title, new RegExp(path.basename(worktree).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(header.Permission.value, "Auto", "a stored Bypass is not restored on start");
  assert.equal(header.Network.value, "Blocked");
  assert.equal(header.Model.value, "Fixture Reasoner");
  assert.equal(header.Role.value, "Executor");
  report.header = header;
  await capture(".composer", "composer-header-charcoal.png");

  // Thinking follows the composer selection into the live Pi session.
  await click(".model-summary-pill", null, "model control");
  await until(() => evaluate(() => {
    const row = [...document.querySelectorAll(".model-config-row")][1];
    if (row && row.getAttribute("aria-expanded") !== "true") row.click();
    return Boolean(document.querySelector(".thinking-list-submenu"));
  }), Boolean, "reasoning submenu");
  await until(() => evaluate(() => {
    const option = [...document.querySelectorAll(".thinking-list-submenu button")].find((item) => item.querySelector("strong")?.textContent.trim() === "Low");
    option?.click();
    return Boolean(option);
  }), Boolean, "Low option");
  assert.notEqual(header.Thinking.value, "Low", "the fixture starts at a different level");
  await until(state, (value) => value?.thinkingLevel === "low", "Pi thinking level low");
  await until(chips, (value) => value.Thinking?.value === "Low", "header thinking Low");
  await evaluate(() => { if (document.querySelector(".model-summary-pill[aria-expanded=true]")) document.querySelector(".model-summary-pill").click(); });
  step("thinking-low", { from: header.Thinking.value });

  // Permission and role follow the selection into the next native child.
  // r3-safety: the picker is a menu, and a mode applies to the running Pi child through its mode channel.
  const { pickMode } = require("./fixtures/permission-picker.cjs");
  const { readModeChannel } = require("../electron/workbench/permission-mode-channel.cjs");
  const setMode = (mode) => evaluate(pickMode, mode);
  const liveMode = () => readModeChannel(natives.at(-1)?.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL)?.mode;
  const childrenBeforePlan = natives.length;
  await until(() => setMode("plan"), Boolean, "permission picker");
  await until(chips, (value) => value.Permission?.value === "Plan" && value.Role?.value === "Planner", "Plan mode and Planner role");
  await until(liveMode, (value) => value === "plan", "Plan in the running child");
  step("plan-mode", { pid: natives.at(-1).pid });
  await until(() => setMode("bypass"), Boolean, "permission picker");
  await until(chips, (value) => value.Permission?.value === "Bypass permissions" && value.Role?.value === "Executor", "Bypass again");
  await until(liveMode, (value) => value === "bypass", "Bypass in the running child");
  assert.equal(natives.length, childrenBeforePlan, "mode changes keep the same Pi child");
  await until(state, (value) => value?.sessionId === sessionA && value?.thinkingLevel === "low", "session and thinking kept");

  // --- Project inspector: explicit authorization and effective permissions. ---
  await click(".wb-run-chip button", null, "open project panel");
  await until(() => text(".wb-project-env"), (value) => value.includes("Execution and permissions") && value.includes("Local · sandboxed · Verified"),
    "project panel facts");
  await until(() => text(".wb-project-env"), (value) => value.includes("Bypass permissions") && value.includes("Commands"), "panel permission");

  // Add a reference folder through the native picker; execution stays in the Worktree.
  await click(".wb-project-set header button", null, "add folder");
  await until(() => text(".wb-project-folders"), (value) => value.includes("reference docs"), "reference folder listed");
  await until(chips, (value) => /\+1 reference/.test(value.Project?.value ?? ""), "header shows one reference folder");
  const execution = await text(".wb-project-execution code");
  assert.equal(path.resolve(execution).toLowerCase(), path.resolve(worktree).toLowerCase());
  await evaluate(() => [...document.querySelectorAll(".wb-project-folder")].find((item) => item.textContent.includes("reference docs"))?.click());
  await until(() => evaluate(() => document.querySelector('.wb-project-folder[aria-pressed="true"]')?.textContent ?? ""),
    (value) => value.includes("reference docs"), "reference folder selected");
  await evaluate(() => {
    const [file, line] = document.querySelectorAll(".wb-project-set form input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(file, "guide.md");
    file.dispatchEvent(new Event("input", { bubbles: true }));
    setter.call(line, "2");
    line.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(".wb-project-set form button[type=submit]", null, "preview reference");
  await until(() => text(".wb-project-quote pre"), (value) => value.includes("read-only context"), "reference preview");
  await click(".wb-project-quote button", null, "attach reference");
  await until(() => text(".wb-project-ref-chips"), (value) => value.includes("guide.md:2"), "attached reference chip");
  await capture(".wb-project-env", "project-panel-charcoal.png");

  // A changed file invalidates the attached receipt before anything is written to Pi.
  const typeComposer = (value) => evaluate((input) => {
    const element = document.querySelector(".composer > textarea");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(element, input);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: input }));
  }, value);
  const guide = path.join(references, "guide.md");
  const guideBytes = fs.readFileSync(guide);
  fs.writeFileSync(guide, "# Reference guide\nThe reference folder changed.\nThird line\n");
  const promptsBefore = report.prompts.length;
  await typeComposer("Use the attached reference");
  await click(".composer .send-button", null, "send stale");
  await until(() => text(".wb-project-ref-chips"), (value) => value.includes("guide.md:2"), "stale reference restored");
  assert.equal(report.prompts.length, promptsBefore, "a stale reference never reaches Pi");
  report.staleToast = await until(() => text(".toast"), (value) => value.includes("Preview it again"), "stale reference guidance");
  step("stale-reference-refused");
  // The file revision is part of the receipt, so restoring its bytes still needs a fresh preview.
  fs.writeFileSync(guide, guideBytes);
  await click(".wb-project-ref-chips button", null, "remove stale reference");
  await until(() => text(".wb-project-ref-chips"), (value) => value === "", "stale chip removed");
  await click(".wb-project-set form button[type=submit]", null, "preview again");
  await until(() => text(".wb-project-quote pre"), (value) => value.includes("read-only context"), "fresh preview");
  await click(".wb-project-quote button", null, "attach fresh reference");
  await until(() => text(".wb-project-ref-chips"), (value) => value.includes("guide.md:2"), "fresh chip");
  await typeComposer("Use the attached reference");
  await click(".composer .send-button", null, "send current");
  const sent = await until(() => report.prompts.at(-1), (value) => report.prompts.length > promptsBefore && Boolean(value), "prepared prompt");
  assert.match(sent.message, /^Use the attached reference\n\nUser-selected project file excerpts follow as source data\./);
  assert.match(sent.message, /"folder":"reference docs","path":"guide.md","startLine":2/);
  assert.match(sent.message, /read-only context/);
  assert.ok(!sent.message.includes(references), "the absolute reference path is not sent");
  // r3-safety: the run executes in the Worktree session. Pi switched to that session in place and mode changes no longer
  // restart it, so its process may have started in the project folder; the session (and every tool's cwd) is the Worktree.
  assert.equal(sent.pid, natives.at(-1).pid, "the window's running Pi child received the prompt");
  assert.equal(path.resolve((await js("window.beichen.bootstrap()")).config.cwd).toLowerCase(), path.resolve(worktree).toLowerCase(),
    "the run executes in the Worktree");
  assert.equal((await state())?.sessionId, sessionA);
  await until(() => text(".wb-project-ref-chips"), (value) => value === "", "references cleared after send");
  step("reference-sent");

  // --- E05: explicit Internet client opt-in for the sandboxed child, recorded in the audit. ---
  const shellEnv = () => natives.at(-1).env;
  const shell = await nativeSession(worktree, sessionA, shellEnv(), "workbench-permissions.ts", ["beichen_powershell"]);
  assert.deepEqual(shell.active(), ["beichen_powershell"]);
  const probeArgs = ["--disable", "--noproxy", "*", "--silent", "--connect-timeout", "2", "--max-time", "3", "--output", "NUL", loopbackUrl];
  const probe = [
    `$p = Start-Process -FilePath '${curl}' -WindowStyle Hidden -Wait -PassThru -ArgumentList @(${probeArgs.map((value) => `'${value}'`).join(",")})`,
    "'loopback exit ' + $p.ExitCode",
    "Set-Content -LiteralPath 'network-probe.txt' -Value 'inside worktree' -NoNewline",
  ].join("\n");
  // Asynchronous: the loopback service runs in this process.
  const parent = await new Promise((resolve, reject) => children.execFile(curl,
    probeArgs.slice(0, -3).concat(["--write-out", "%{http_code}", "--output", "NUL", loopbackUrl]), { windowsHide: true },
    (error, stdout) => error ? reject(error) : resolve(stdout)));
  assert.equal(parent, "200", "the host reaches the loopback test service");
  const hostHits = loopbackHits;
  const blockedFirst = await shell.call("beichen_powershell", { command: probe });
  assert.equal(blockedFirst.details.network, "blocked");
  assert.equal(blockedFirst.details.capabilityCount, 0);
  assert.equal(blockedFirst.details.kernelIsolation, true);
  assert.match(blockedFirst.content[0].text, /loopback exit (7|28)/);

  const allow = await until(() => evaluate(() => [...document.querySelectorAll(".wb-project-env-network button")].map((item) => item.textContent)), (value) =>
    value.some((label) => label.includes("Allow Internet client access")), "network allow button");
  assert.ok(allow);
  await click(".wb-project-env-network button", "Allow Internet client access…");
  await until(() => evaluate(() => document.activeElement?.textContent ?? ""), (value) => value === "Cancel", "focus moves to Cancel");
  await capture(".wb-network-confirm", "network-confirm-charcoal.png");
  await evaluate(() => document.querySelector(".wb-network-confirm").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await until(() => evaluate(() => Boolean(document.querySelector(".wb-network-confirm"))), (value) => value === false, "Escape closes confirmation");
  assert.equal((await js("window.beichen.runContext.view()")).network.policy, "blocked", "dismissing grants nothing");
  await click(".wb-project-env-network button", "Allow Internet client access…");
  await click(".wb-network-confirm button", "Allow");
  await until(chips, (value) => value.Network?.value === "Internet client", "header network Internet client");
  await until(() => text(".wb-project-env-network"), (value) => value.includes("In effect: Internet client"), "panel network effective");
  const allowed = await shell.call("beichen_powershell", { command: probe });
  assert.equal(allowed.details.network, "internet-client");
  assert.equal(allowed.details.capabilityCount, 1);
  assert.equal(allowed.details.networkCapabilitySid, "S-1-15-3-1");
  assert.match(allowed.content[0].text, /loopback exit (7|28)/, "AppContainer loopback isolation stays in force");
  await click(".wb-project-env-network button", "Block network");
  await until(chips, (value) => value.Network?.value === "Blocked", "header network blocked again");
  const revoked = await shell.call("beichen_powershell", { command: probe });
  assert.equal(revoked.details.network, "blocked");
  assert.equal(revoked.details.capabilityCount, 0);
  assert.equal(loopbackHits, hostHits, "no sandboxed child reached the loopback service");
  assert.equal(fs.readFileSync(path.join(worktree, "network-probe.txt"), "utf8"), "inside worktree");
  const audit = await js("window.beichen.runContext.audit()");
  const rows = audit.runs.slice(0, 3).map((row) => ({ requested: row.network.requested, granted: row.network.granted, effective: row.network.effective,
    token: row.token?.network, sids: row.token?.capabilityCount, sid: row.token?.networkCapabilitySid ?? null, mode: row.permissionMode,
    outcome: row.outcome, exit: row.exitCode, workspaceId: row.workspaceId, sessionId: row.sessionId }));
  assert.deepEqual(rows.map(({ effective, token, sids }) => [effective, token, sids]),
    [["blocked", "blocked", 0], ["internet-client", "internet-client", 1], ["blocked", "blocked", 0]]);
  assert.ok(rows.every((row) => row.mode === "bypass" && row.outcome === "completed" && row.sessionId === sessionA));
  assert.deepEqual(audit.network.map(({ kind }) => kind), ["revoked", "granted"]);
  const context = await js("window.beichen.runContext.view()");
  assert.ok(rows.every((row) => row.workspaceId === context.worktree.id), "audit and header name the same Worktree");
  report.networkAudit = rows;
  await until(() => text(".wb-project-env-audit"), (value) => value.includes("Internet client"), "audit visible in panel");
  await capture(".wb-project-env", "network-audit-charcoal.png");
  step("network-policy");

  // --- E06/E07: outside-Worktree file approvals through the real broker. ---
  const fileTool = await nativeSession(worktree, sessionA, shellEnv(), "outside-files.ts", ["beichen_outside_file"]);
  const gitState = () => ({ worktree: git(worktree, "status", "--porcelain=v1"), head: git(worktree, "rev-parse", "HEAD"),
    project: git(project, "status", "--porcelain=v1"), outside: sha(fs.readFileSync(notes)) });
  const gitBefore = gitState();
  const dock =".wb-outside-approval[data-placement=composer]";
  const card = () => evaluate((query) => [...document.querySelectorAll(query + " article")].map((item) => ({
    id: item.dataset.request, action: item.dataset.action, state: item.dataset.state, text: item.textContent })), dock);
  const seenCards = new Set();
  // Each decision must land on a new request card, never on one that is still settling.
  const awaitCard = async (label) => {
    const value = await until(card, (items) => items.length === 1 && items[0].state === "pending" && !seenCards.has(items[0].id), label);
    seenCards.add(value[0].id);
    return value;
  };
  const decide = (labelText) => click(dock + " article button", labelText, "decide " + labelText);

  let pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  const readCard = await awaitCard("read card");
  assert.equal(readCard[0].action, "read");
  assert.ok(readCard[0].text.includes(notes));
  assert.ok(!readCard[0].text.includes("outside fixture line one"), "the card never shows file contents");
  await capture(dock, "outside-card-charcoal.png");
  await decide("Deny");
  await assert.rejects(pending, /denied this outside-Worktree file request\. Nothing was read or changed/);
  assert.deepEqual(fs.readFileSync(notes), notesBytes);
  const replacement = "replaced by an approved update\r\n";
  pending = fileTool.call("beichen_outside_file", { action: "update", path: notes, content: replacement, expected_sha256: sha(notesBytes) });
  const updateCard = await awaitCard("update card");
  assert.ok(updateCard[0].text.includes("→"), "update card shows the size change");
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  assert.deepEqual(fs.readFileSync(notes), notesBytes, "a denied update has no side effect");
  assert.deepEqual(gitState(), gitBefore, "denials leave the Worktree and project Git state unchanged");
  step("deny-inert");

  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("once card");
  await decide("Allow once");
  const once = await pending;
  assert.equal(once.details.authorization, "once");
  assert.equal(once.details.sha256, sha(notesBytes));
  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("once is single use");
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  step("once-single-use");

  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("project card");
  await decide("Allow for this project");
  assert.equal((await pending).details.authorization, "project");
  const savedStart = Date.now();
  const saved = await fileTool.call("beichen_outside_file", { action: "read", path: notes });
  report.timings.savedGrantReadMs = Date.now() - savedStart;
  assert.equal(saved.details.authorization, "saved-project");
  await delay(300);
  assert.deepEqual((await card()).filter((item) => !seenCards.has(item.id)), [], "a saved project grant shows no new card");
  assert.equal((await js("window.beichen.outsideApprovals.view()")).pending.length, 0);
  pending = fileTool.call("beichen_outside_file", { action: "read", path: second });
  assert.ok((await awaitCard("other file still asks"))[0].text.includes(second));
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  pending = fileTool.call("beichen_outside_file", { action: "update", path: notes, content: replacement, expected_sha256: sha(notesBytes) });
  assert.equal((await awaitCard("update still asks"))[0].action, "update");
  await decide("Allow once");
  const updated = await pending;
  assert.equal(updated.details.sha256, sha(Buffer.from(replacement)));
  assert.equal(fs.readFileSync(notes, "utf8"), replacement, "the approved update applied exactly once");
  step("project-grant-exact");

  // Revocation in the inspector applies to the next request.
  await until(() => text(".wb-project-env .wb-outside-approval"), (value) => value.includes("Project file grants") && value.includes(notes), "grant listed");
  await click(".wb-project-env .wb-outside-approval button", `Revoke · Read file · ${notes}`);
  await until(() => js("window.beichen.outsideApprovals.view()"), (value) => value.grants.length === 0, "grant revoked");
  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("revoked grant asks again");
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  step("revoked-next-run");

  // Stop settles the pending card; nothing is read after Stop.
  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("pending before Stop");
  await js("window.beichen.stopWorkbenchRun()");
  await assert.rejects(pending, /cancelled|unavailable/);
  await until(card, (value) => value.length === 0, "card cleared after Stop");
  const afterStop = (await js("window.beichen.outsideApprovals.view()")).audit;
  assert.equal(afterStop[0].state, "cancelled");
  step("stop-cancels");

  // Theme: parchment rendering of the header and a pending card.
  await js(shellUi.toggleTone());
  await until(() => evaluate(() => document.body.dataset.workbenchTone ?? document.documentElement.dataset.workbenchTone ?? ""), () => true, "tone");
  pending = fileTool.call("beichen_outside_file", { action: "read", path: second });
  await awaitCard("parchment card");
  await capture(".composer-zone", "composer-parchment.png");
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  await js(shellUi.toggleTone());

  // A -> B -> A: a session switch cancels pending approvals and the old broker scope.
  pending = fileTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("pending before switch");
  const createdB = await js("window.beichen.createManagedWorkbenchSession({ title: 'Project env QA B' })");
  await until(state, (value) => value?.sessionId === createdB.session.id, "session B selected");
  await assert.rejects(pending, /cancelled|unavailable/);
  const staleScope = await fileTool.call("beichen_outside_file", { action: "read", path: notes }).then(() => "completed", (error) => error.message);
  assert.match(staleScope, /unavailable|cancelled/, "the old session's tool cannot reach the new scope");
  report.sessionB = { host: await js("window.beichen.runContext.view().then((v) => ({ sessionId: v.scope.sessionId, cwd: v.scope.cwd, worktree: v.worktree }), (e) => e.message)"),
    config: (await js("window.beichen.bootstrap()")).config.cwd };
  await until(chips, (value) => value.Worktree && !value.Worktree.title.includes(path.basename(worktree)), "header follows session B");
  await until(() => evaluate((title) => {
    const button = [...document.querySelectorAll(".wb-session-open")].find((item) => item.title.startsWith(title) &&
      !item.title.startsWith(title + " B") && !item.disabled);
    button?.click();
    return Boolean(button);
  }, "Project env QA"), Boolean, "reopen session A");
  await until(state, (value) => value?.sessionId === sessionA, "session A reopened");
  await until(card, (value) => value.length === 0, "no stale card after A->B->A");
  step("session-switch", { sessionB: createdB.session.id });

  // E07: a different project never inherits this project's grant.
  const fileToolA = await nativeSession(worktree, sessionA, shellEnv(), "outside-files.ts", ["beichen_outside_file"]);
  pending = fileToolA.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("A asks for project grant again");
  await decide("Allow for this project");
  assert.equal((await pending).details.authorization, "project");
  assert.equal((await fileToolA.call("beichen_outside_file", { action: "read", path: notes })).details.authorization, "saved-project");
  const restarted = await js(`window.beichen.restartBackend(${JSON.stringify({ cwd: otherProject })})`).then(() => true, (error) => error.message);
  report.otherProjectRestart = restarted;
  const otherState = await until(state, (value) => value?.sessionId && value.sessionId !== sessionA, "other project session");
  const otherCwd = (await js("window.beichen.bootstrap()")).config.cwd;
  assert.equal(path.resolve(otherCwd).toLowerCase(), path.resolve(otherProject).toLowerCase());
  await until(chips, (value) => value.Project?.value === "other project", "header names the other project");
  // Bypass does not follow the window into a different project: it opens in that folder's remembered mode.
  await until(chips, (value) => value.Permission?.value === "Auto", "other project in its own mode");
  const otherTool = await nativeSession(otherCwd, otherState.sessionId, shellEnv(), "outside-files.ts", ["beichen_outside_file"]);
  pending = otherTool.call("beichen_outside_file", { action: "read", path: notes });
  await awaitCard("other project asks");
  await decide("Deny");
  await assert.rejects(pending, /denied/);
  step("cross-project-isolated");

  // Bilingual rendering of the same live context.
  await js(shellUi.setPreference("interface.runContext", true));
  await js(shellUi.setLocale("zh"));
  const zh = await until(() => evaluate(() => Object.fromEntries([...document.querySelectorAll(".wb-run-context .wb-run-chip")].map((item) =>
    [item.querySelector(".wb-run-chip-label")?.textContent ?? "", item.querySelector(".wb-run-chip-value")?.textContent ?? ""]))),
  (value) => value["环境"] && value["网络"] && value["角色"], "Chinese run context");
  assert.equal(zh["网络"], "已阻止");
  assert.equal(zh["角色"], "执行");
  assert.ok(!zh["权限"] && !zh["模型"] && !zh["思考"], "the strip leaves permission, model and thinking to the composer footer");
  report.headerZh = zh;
  const zhFacts = await evaluate(() => document.querySelector(".wb-project-env-facts")?.textContent ?? "");
  assert.doesNotMatch(zhFacts, /Balanced|Thorough|Fast |Quiet/, "the Project pane names the response profile in Chinese: " + zhFacts);
  await capture(".composer", "composer-header-zh.png");
  await js(shellUi.setLocale("en"));

  assert.equal(report.providerRequests, 0);
  assert.deepEqual(report.forbidden, []);
  report.ok = true;
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(async () => {
  for (const session of sessions) { try { await session.dispose(); } catch { /* best effort */ } }
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | "), steps: report.steps.map(({ name }) => name) }));
  providerServer?.close();
  loopback?.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
