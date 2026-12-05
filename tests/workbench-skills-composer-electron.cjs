"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Integrated Code-route acceptance for the skill library (E22/E23) and the
// composer assist (W16/W19). It loads the real electron/main.cjs, preload,
// renderer (dist/) and Pi RPC children with isolated profiles, a disposable
// Git project and a loopback OpenAI-compatible fixture that this script
// starts. No real provider, account or remote host is contacted.
//
//   node_modules/electron/dist/electron.exe tests/workbench-skills-composer-electron.cjs --require-RTX5080
//
// The source phase spawns a second, fully separate Electron environment
// (--phase=target) that imports the exported team pack.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const electron = require("electron");
const { app, BrowserWindow, dialog } = electron;

const repository = path.join(__dirname, "..");
const phase = process.argv.includes("--phase=target") ? "target" : "source";
const requireGpu = process.argv.includes("--require-RTX5080");
const temporary = fs.realpathSync.native(os.tmpdir());
const root = phase === "target" ? fs.realpathSync.native(process.env.BEICHEN_SKILLS_QA_ROOT) :
  fs.mkdtempSync(path.join(temporary, "beichen-skills-composer-qa-"));
assert.equal(path.dirname(root), temporary, "QA state stays in its own temporary directory");
assert.match(path.basename(root), /^beichen-skills-composer-qa-/);
const area = (name) => path.join(root, phase + "-" + name);
const project = area("project");
const agent = area("agent");
const profile = area("profile");
const chromium = area("chromium");
const home = area("home");
const sessions = path.join(agent, "sessions", "fixture");
for (const directory of [project, sessions, profile, chromium, home, area("appdata"), area("out")]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", chromium);
app.setPath("documents", project);
app.setPath("home", home);
app.setPath("appData", area("appdata"));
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
process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE = "1";
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=" + (phase === "target" ? "zh" : "en"));
if (phase === "target") process.argv.push("--capture-theme=paper");

const report = { phase, root, externalProviderRequests: 0, loopbackFixtureRequests: 0, startedAt: new Date().toISOString() };
const gitEnvironment = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "QA", GIT_AUTHOR_EMAIL: "qa@example.invalid", GIT_COMMITTER_NAME: "QA",
  GIT_COMMITTER_EMAIL: "qa@example.invalid" };
const git = (...args) => children.execFileSync("git", ["-C", project, ...args], { env: gitEnvironment, windowsHide: true, encoding: "utf8" });
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// ---- Disposable project with both skill sources ----
const SKILL_BODY = "Follow the release checklist exactly.\r\nRead references/checklist.md before answering.\r\n";
const CHECKLIST = "Checklist canary 7f3a: verify CHANGELOG, tag and notes.\r\n";
const skillFiles = {
  ".agents/skills/release-notes/SKILL.md": Buffer.from("---\r\nname: release-notes\r\ndescription: Draft release notes from the checklist\r\n---\r\n" + SKILL_BODY),
  ".agents/skills/release-notes/references/checklist.md": Buffer.from(CHECKLIST),
  ".agents/skills/release-notes/assets/mark.bin": Buffer.from([0, 255, 13, 10, 26, 128, 0, 7]),
  ".agents/skills/release-notes/scripts/publish.ps1": Buffer.from("Write-Output 'inert fixture script'\r\n"),
  ".claude/skills/release-notes/SKILL.md": Buffer.from("---\nname: release-notes\ndescription: Shadowed Claude copy\n---\nShadowed body.\n"),
  ".claude/skills/triage/SKILL.md": Buffer.from("---\nname: triage\ndescription: Triage one failing check\n---\nTriage body canary.\n"),
};
if (phase === "source") {
  for (const [relative, bytes] of Object.entries(skillFiles)) {
    fs.mkdirSync(path.dirname(path.join(project, relative)), { recursive: true });
    fs.writeFileSync(path.join(project, relative), bytes);
  }
  fs.writeFileSync(path.join(project, "AGENTS.md"), "PROJECT_CONTEXT_CANARY must stay out of the skill role.\n");
}
git("init", "-q", "-b", "main");
if (phase === "source") {
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
}

// ---- Loopback OpenAI-compatible fixture ----
const fixture = { main: [], role: [], held: [], closedEarly: 0 };
const MARK = /<<beichen-next-prompt:([a-f0-9]{32})>> /;
function textOf(content) {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter((part) => part?.type === "text").map((part) => part.text).join("") : "";
}
function chunk(id, choice, extra = {}) {
  return "data: " + JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: choice ? [choice] : [], ...extra }) + "\n\n";
}
async function stream(response, text, { pieces = 1, pause = 0, toolCall } = {}) {
  const id = "fixture-" + crypto.randomUUID();
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  if (toolCall) {
    response.write(chunk(id, { index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-" + crypto.randomUUID().slice(0, 8), type: "function",
      function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) } }] }, finish_reason: null }));
    response.write(chunk(id, { index: 0, delta: {}, finish_reason: "tool_calls" }));
  } else {
    const size = Math.max(1, Math.ceil(text.length / pieces));
    for (let offset = 0; offset < text.length; offset += size) {
      response.write(chunk(id, { index: 0, delta: { role: "assistant", content: text.slice(offset, offset + size) }, finish_reason: null }));
      if (pause) await delay(pause);
    }
    response.write(chunk(id, { index: 0, delta: {}, finish_reason: "stop" }));
  }
  response.write(chunk(id, undefined, { usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } }));
  response.end("data: [DONE]\n\n");
  return Date.now();
}
const REPLY_ONE = "Here is the **verified fixture answer** for the workspace.\n\n```txt\nalpha\nbeta\n```";
const NEXT_ONE = "Check the CLI flags next";
const REPLY_TWO = "The quoted lines describe the verified answer.";
const NEXT_TWO = "Run the tests again";
const NEXT_THREE = "Open the changelog";
const server = http.createServer((request, response) => {
  const parts = [];
  request.on("data", (part) => parts.push(part));
  request.on("end", () => void (async () => {
    report.loopbackFixtureRequests++;
    const body = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = messages.filter(({ role }) => role === "system" || role === "developer").map(({ content }) => textOf(content)).join("\n");
    const tools = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
    const isEphemeralZone2 = (message) => message?.role === "user" && textOf(message.content).trimStart().startsWith('<beichen_ephemeral_context zone="2">');
    const zone2 = messages.filter(isEphemeralZone2).map(({ content }) => textOf(content)).join("\n");
    const lastUser = textOf(messages.findLast((message) => message.role === "user" && !isEphemeralZone2(message))?.content);
    const record = { at: Date.now(), path: request.url, system, tools, messages, lastUser };
    if (tools.includes("beichen_skill_read_resource")) {
      fixture.role.push(record);
      const result = messages.findLast(({ role }) => role === "tool");
      if (/HOLD/.test(lastUser) && !result) {
        fixture.held.push(record);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(": held\n\n");
        response.on("close", () => { fixture.closedEarly++; });
        return;
      }
      if (!result) return stream(response, "", { toolCall: { name: "beichen_skill_read_resource", arguments: { path: "references/checklist.md" } } });
      record.toolResult = textOf(result.content);
      return stream(response, "Checklist confirmed: " + record.toolResult.trim());
    }
    fixture.main.push(record);
    const tag = MARK.exec(zone2)?.[1] ?? MARK.exec(system)?.[1];
    record.tag = tag;
    const suffix = (next) => tag ? "\n\n<<beichen-next-prompt:" + tag + ">> " + JSON.stringify(next) : "";
    if (lastUser.startsWith("Explain the fixture output")) record.finishedAt = await stream(response, REPLY_ONE + suffix(NEXT_ONE), { pieces: 18, pause: 22 });
    else if (lastUser.startsWith("Summarize the quoted lines")) record.finishedAt = await stream(response, REPLY_TWO + suffix(NEXT_TWO), { pieces: 6, pause: 10 });
    else if (lastUser.startsWith("Offer one more step")) record.finishedAt = await stream(response, "One more fixture step." + suffix(NEXT_THREE));
    else record.finishedAt = await stream(response, "Plain fixture reply." + suffix("Unexpected suggestion"));
  })().catch((error) => { report.fixtureError = String(error?.stack ?? error); response.destroy(); }));
});

// ---- Native process inspection (no traffic is altered) ----
const natives = [];
const roles = [];
const spawn = children.spawn;
children.spawn = function inspectPiChild(command, args, options) {
  const child = spawn.call(this, command, args, options);
  if (options?.cwd === project && args?.includes("rpc")) {
    const extensions = args.flatMap((value, index) => args[index - 1] === "--extension" ? [value] : []);
    natives.push({ pid: child.pid, extensions, routeLight: args.includes("--no-extensions") && args.includes("--no-tools"),
      suggestions: options.env?.BEICHEN_COMPOSER_SUGGESTIONS, keyed: /^[a-f0-9]{64}$/.test(options.env?.BEICHEN_COMPOSER_SUGGESTION_KEY ?? "") });
  }
  return child;
};
const fork = children.fork;
children.fork = function inspectRole(entry, args, options) {
  const child = fork.call(this, entry, args, options);
  const role = { entry, pid: child.pid, exited: false, beichenEnvironment: Object.keys(options?.env ?? {}).filter((name) => /^BEICHEN_/i.test(name)),
    agentDir: options?.env?.PI_CODING_AGENT_DIR, cwd: options?.cwd };
  child.once("exit", () => { role.exited = true; });
  roles.push(role);
  return child;
};

// ---- Native dialogs answer with test-owned paths ----
const dialogCalls = [];
let saveTarget = path.join(area("out"), "team-pack");
dialog.showSaveDialog = async (...args) => { dialogCalls.push(["save", args.at(-1)?.title]); return { canceled: false, filePath: saveTarget }; };
dialog.showOpenDialog = async (...args) => {
  dialogCalls.push(["open", args.at(-1)?.title]);
  return { canceled: false, filePaths: [process.env.BEICHEN_SKILLS_QA_PACK] };
};

async function until(read, accept, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(25);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 600));
}

function seedSession(file, id, title) {
  const timestamp = new Date().toISOString();
  fs.writeFileSync(file, [
    { type: "session", version: 3, id, timestamp, cwd: project },
    { type: "model_change", id: "model-initial", parentId: null, timestamp, provider: "fixture", modelId: "fixture-model" },
    { type: "thinking_level_change", id: "thinking-initial", parentId: "model-initial", timestamp, thinkingLevel: "off" },
    { type: "message", id: "message-initial", parentId: "thinking-initial", timestamp,
      message: { role: "user", timestamp: Date.now(), content: [{ type: "text", text: title }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

async function launch() {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", api: "openai-completions", apiKey: "loopback-fixture",
    models: [{ id: "fixture-model", name: "Loopback fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 2048 }],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture-model", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "fixture-model", thinkingLevel: "off", contextPolicy: "off" } }));
  if (phase === "source") {
    // A second saved session in the same project for the A -> B -> A check.
    report.seededSession = crypto.randomUUID();
    seedSession(path.join(sessions, report.seededSession + ".jsonl"), report.seededSession, "Seeded session B");
  }
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production Workbench window");
  window.setBounds({ x: 12, y: 12, width: 1320, height: 860 });
  const js = (source) => window.webContents.executeJavaScript(source, true);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  await until(() => js("Boolean(window.beichen?.command && document.querySelector('.wb-view-switch'))"), Boolean, "actual Workbench bridge");
  const state = () => js("window.beichen.command({type:'get_state'})");
  await until(state, (value) => Boolean(value?.sessionId), "native Pi foreground session");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
  if (requireGpu) {
    assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(report.gpu.compositing, /^enabled/);
  }
  const has = (text) => evaluate((value) => document.body.innerText.includes(value), text);
  const click = (selector, label) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && (text === null || item.textContent.trim() === text));
    element?.click();
    return Boolean(element);
  }, selector, label ?? null), Boolean, "click " + selector + " " + label);
  const capture = async (name) => {
    await js("new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await window.webContents.capturePage();
    await delay(120);
    fs.writeFileSync(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    (report.screenshots ??= []).push(path.join(root, name));
  };
  const key = (keyCode, modifiers = []) => {
    window.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  return { window, js, evaluate, state, has, click, capture, key };
}

async function openSkills(ui, label) {
  await ui.js(shellUi.openPanel(label));
  await until(() => ui.js("Boolean(document.querySelector('.wb-skill-library'))"), Boolean, "skill library mounted under the scoped inspector");
}

async function skillsSource(ui) {
  const { js, evaluate, has, click, capture, key } = ui;
  const before = report.loopbackFixtureRequests;
  await openSkills(ui, "Skills");
  await until(() => has("This project has no authorized skills."), Boolean, "discovery stays opt-in");
  assert.equal(await has("Draft release notes from the checklist"), false);
  await js("document.querySelector('.wb-skill-policy input').click()");
  await until(() => has("Draft release notes from the checklist"), Boolean, "authorized metadata from .agents/skills");
  assert(await has("Triage one failing check"), "authorized metadata from .claude/skills");
  assert(await has("Another source takes precedence"), ".agents precedes .claude for the same name");
  assert.equal(await has("Follow the release checklist exactly."), false, "bodies load only on demand");
  const view = await js("window.beichen.skills.view()");
  const release = view.skills.find((item) => item.name === "release-notes" && item.effective);
  const triage = view.skills.find((item) => item.name === "triage");
  assert.equal(release.kind, "agents");
  assert.equal(triage.kind, "claude");
  assert.equal(view.runAvailable, true);
  assert.equal(view.sharingAvailable, true);

  await evaluate((id) => document.querySelector(`[data-skill-preview="${id}"]`).click(), release.id);
  await until(() => has("Follow the release checklist exactly."), Boolean, "explicit instruction preview");
  const opened = await js(`window.beichen.skills.open(${JSON.stringify({ id: release.id, version: release.version })})`);
  assert.equal(opened.body, SKILL_BODY, "the exact SKILL.md body, CRLF preserved");
  assert.deepEqual(opened.resources, ["references/checklist.md"], "only pinned text resources are readable by the role");
  assert.equal(await js("document.activeElement?.closest('.wb-skill-preview') !== null"), true, "focus moves into the preview");
  assert.equal(roles.length, 0, "no skill role exists before Run");
  assert.equal(report.loopbackFixtureRequests, before, "discovery and preview make no model request");
  await capture("skills-preview-charcoal.png");

  // Export both effective skills through the native save dialog.
  for (const item of [release, triage]) {
    await evaluate((name) => document.querySelector(`input[aria-label="Select for export · ${name}"]`).click(), item.name);
  }
  await until(() => has("2 selected"), Boolean, "selection count");
  await click(".wb-skill-actions button", "Export selected skills");
  await until(() => has("Team pack saved"), Boolean, "export receipt");
  const packFile = path.join(area("out"), "team-pack.beichen-skills.json");
  const pack = fs.readFileSync(packFile);
  const { importPack } = require("../electron/skill-library/format.cjs");
  const imported = await importPack(pack);
  const files = Object.fromEntries(imported.flatMap((skill) => skill.files.map((file) => [skill.name + "/" + file.path, Buffer.from(file.data, "base64")])));
  for (const [relative, bytes] of Object.entries(skillFiles)) {
    if (!relative.startsWith(".agents/") && !relative.includes("/triage/")) continue;
    const name = relative.replace(/^\.(?:agents|claude)\/skills\//, "");
    assert.deepEqual(files[name], bytes, name + " bytes round-trip");
    assert.equal(sha(files[name]), imported.flatMap((skill) => skill.files.map((file) => [skill.name + "/" + file.path, file.sha256]))
      .find(([entry]) => entry === name)[1]);
  }
  assert.equal(Object.keys(files).length, 5, "release-notes has 4 files and triage 1");
  // Publication never overwrites an existing file.
  await click(".wb-skill-actions button", "Export selected skills");
  await until(() => has("A file with this name already exists there."), Boolean, "no-overwrite diagnostic");
  assert.deepEqual(fs.readFileSync(packFile), pack);
  report.pack = { file: packFile, bytes: pack.length, sha256: sha(pack), bundleSha256: JSON.parse(pack).sha256,
    skills: imported.map(({ name, version, files: entries }) => ({ name, version, files: entries.length })) };

  // Run the selected skill in a separate read-only Pi role (keyboard: Ctrl+Enter).
  const mainBefore = (await js("window.beichen.command({type:'get_messages'})")).messages.length;
  await evaluate((text) => {
    const field = document.querySelector(".wb-skill-preview textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    field.focus();
  }, "Summarize the checklist resource for this release.");
  ui.window.webContents.focus();
  await js("document.querySelector('.wb-skill-preview textarea').focus()");
  key("Enter", ["control"]);
  await until(() => has("Checklist confirmed: " + CHECKLIST.trim()), Boolean, "separate role answer with an on-demand resource", 30_000);
  assert.equal(roles.length, 1);
  await until(() => roles[0].exited, Boolean, "role process exits after its single answer");
  const [first, second] = fixture.role;
  assert.equal(fixture.role.length, 2, "one tool round and one answer");
  assert.deepEqual(first.tools, ["beichen_skill_read_resource"], "the role exposes exactly one read-only tool");
  assert(first.system.includes("Follow the release checklist exactly."), "system prompt carries the selected body");
  for (const canary of ["PROJECT_CONTEXT_CANARY", "Checklist canary", "Shadowed body", "Triage body canary"]) {
    assert(!first.system.includes(canary), canary + " stays out of the role context");
  }
  assert.deepEqual(first.messages.filter(({ role }) => role !== "system" && role !== "developer").map(({ role }) => role), ["user"],
    "the role starts with zero prior messages");
  assert.equal(second.toolResult, CHECKLIST, "the resource is read on demand with exact bytes");
  assert.deepEqual(roles[0].beichenEnvironment, [], "the role never inherits host broker or composer keys");
  assert.equal(roles[0].agentDir, agent);
  assert.equal((await js("window.beichen.command({type:'get_messages'})")).messages.length, mainBefore, "the main session is unchanged");
  await capture("skills-role-result-charcoal.png");

  // Stop a held run before any answer.
  await evaluate((text) => {
    const field = document.querySelector(".wb-skill-preview textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }, "HOLD this run until Stop.");
  await click(".wb-skill-preview button", "Run in separate session");
  await until(() => fixture.held.length === 1, Boolean, "held role request", 30_000);
  const stopClicked = Date.now();
  await click(".wb-skill-preview button", "Stop");
  await until(() => has("The skill session was stopped."), Boolean, "stopped status");
  await until(() => roles[1]?.exited, Boolean, "held role process exits on Stop");
  report.roleStopMs = Date.now() - stopClicked;
  await until(() => fixture.closedEarly === 1, Boolean, "held provider stream closed");
  const afterStop = fixture.role.length;
  await delay(600);
  assert.equal(fixture.role.length, afterStop, "zero role requests after Stop");
  assert.throws(() => process.kill(roles[1].pid, 0), { code: "ESRCH" });
  report.skills = { optIn: true, onDemandBody: true, shadowed: true, roleRequests: fixture.role.length, roleTools: first.tools,
    roleProcesses: roles.length, roleExited: roles.every((role) => role.exited), resourceExact: true, mainMessagesUnchanged: true,
    noOverwrite: true, stopZeroRequests: true };
  return packFile;
}

async function composerSource(ui) {
  const { js, evaluate, state, has, click, capture, key, window } = ui;
  const ghost = () => js("document.querySelector('.wb-composer-ghost > span')?.textContent ?? null");
  const draft = () => js("document.querySelector('.composer textarea').value");
  const focus = async () => { window.webContents.focus(); await js("document.querySelector('.composer textarea').focus()"); };
  const clear = async () => {
    await evaluate(() => {
      const field = document.querySelector(".composer textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    });
    await until(draft, (value) => value === "", "draft cleared");
    await focus();
  };
  const settle = () => until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount, "native run settled", 30_000);
  const send = async (text) => {
    // Keyboard focus can lag a restart re-render; type again only into an empty draft.
    for (let attempt = 0; attempt < 4 && await draft() !== text; attempt++) {
      if (await draft() === "") {
        await focus();
        await window.webContents.insertText(text);
      }
      await until(draft, (value) => value === text, "typed draft", 2_000).catch(() => undefined);
    }
    assert.equal(await draft(), text, "typed draft");
    assert.equal(await js("document.activeElement === document.querySelector('.composer textarea')"), true, "composer keeps focus");
    key("Enter");
  };
  await js(shellUi.openView("Code"));

  // Opt in: the engine restarts with the same session and the verified marker.
  assert.equal(natives.at(-1).suggestions, "0");
  assert(natives.at(-1).extensions.some((file) => file.endsWith(path.join("resources", "pi-extensions", "composer-suggestion.ts"))));
  await js(shellUi.composerMenu("suggestions"));
  await until(() => js(shellUi.composerMenu("suggestions", { read: true })),
    (value) => value === "true", "preference applied after restart");
  await until(state, (value) => Boolean(value?.sessionId), "restarted native session");
  assert.equal(natives.at(-1).suggestions, "1");
  assert.equal(natives.at(-1).keyed, true);
  const commands = (await js("window.beichen.command({type:'get_commands'})")).commands;
  assert(!commands.some(({ name }) => name === "beichen-composer-suggestion-format"), "the native marker is hidden from the slash menu");
  const assist = await until(() => js("window.beichen.composerAssist.view().catch(()=>null)"), (value) => /^[a-f0-9]{32}$/.test(value?.projectionTag ?? ""),
    "verified composer scope");
  assert.equal(assist.suggestion, null);

  // First turn: the streamed reply never shows the marker, and the verified suffix becomes the ghost.
  let leaked = false;
  const watch = setInterval(() => {
    void js("document.body.innerText.includes('beichen-next')").then((value) => { if (value) leaked = true; }, () => {});
  }, 8);
  await send("Explain the fixture output for this workspace");
  await until(ghost, (value) => value === NEXT_ONE, "verified next-step suggestion", 30_000);
  const shownAt = Date.now();
  clearInterval(watch);
  await settle();
  const turnOne = fixture.main.findLast(({ lastUser }) => lastUser.startsWith("Explain the fixture output"));
  assert.equal(turnOne.tag, assist.projectionTag, "the instruction uses the session tag the renderer projects");
  assert.equal(leaked, false, "the partial or final marker never reached the DOM");
  report.suggestionVisibleAfterStreamMs = shownAt - turnOne.finishedAt;
  assert.equal(await draft(), "");
  assert.equal(await js("document.querySelector('.composer textarea').placeholder"), "", "the placeholder yields to the suggestion");
  await capture("composer-ghost-charcoal.png");

  // IME composition, typing and document selection each suppress the suggestion.
  await focus();
  await js("document.querySelector('.composer textarea').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))");
  await until(ghost, (value) => value === null, "IME hides the suggestion");
  key("Tab");
  await delay(80);
  assert.equal(await draft(), "", "Tab during IME never adopts");
  await js("document.querySelector('.composer textarea').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))");
  await until(ghost, (value) => value === NEXT_ONE, "suggestion returns after IME");
  await focus();
  window.webContents.insertText("x");
  await until(async () => [await draft(), await ghost()], ([text, shown]) => text === "x" && shown === null, "typing hides the suggestion");
  await clear();
  await until(ghost, (value) => value === NEXT_ONE, "empty draft restores the suggestion");

  // The slash menu and the ghost never show together, and each key goes to whichever is open.
  const slashMenu = () => js("Boolean(document.querySelector('.wb-slash-menu'))");
  const activeOption = () => js("document.querySelector('.composer textarea').getAttribute('aria-activedescendant')");
  await focus();
  window.webContents.insertText("/");
  await until(async () => [await slashMenu(), await ghost()], ([menu, shown]) => menu && shown === null, "the slash menu replaces the ghost");
  const firstOption = await activeOption();
  key("Down");
  await until(activeOption, (value) => Boolean(value) && value !== firstOption, "ArrowDown moves the slash selection");
  key("Right");
  key("Up");
  await until(activeOption, (value) => value === firstOption, "ArrowUp moves back");
  assert.equal(await draft(), "/", "arrow keys never adopt the hidden suggestion");
  key("Escape");
  await until(slashMenu, (value) => value === false, "Escape closes the slash menu");
  assert.equal(await draft(), "/", "Escape keeps the typed slash");
  assert.equal(await ghost(), null, "the ghost stays hidden while the draft has text");
  key("Tab");
  await delay(80);
  assert.equal(await draft(), "/", "Tab with a closed menu and a draft adopts nothing");
  // With nothing to complete, Tab keeps its normal job of moving focus out of the composer.
  assert.equal(await js("document.activeElement === document.querySelector('.composer textarea')"), false, "Tab moves focus on");
  await focus();
  await js("(() => { const field = document.querySelector('.composer textarea'); field.setSelectionRange(1, 1); })()");
  key("Backspace");
  await until(async () => [await draft(), await ghost(), await slashMenu()], ([text, shown, menu]) => text === "" && shown === NEXT_ONE && !menu,
    "deleting the slash restores the ghost");
  // A slash query composed through an IME keeps both controls inert until the composition ends.
  await js("document.querySelector('.composer textarea').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))");
  window.webContents.insertText("/");
  await until(async () => [await slashMenu(), await ghost()], ([menu, shown]) => !menu && shown === null, "IME composition shows neither control");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  await js("document.querySelector('.composer textarea').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))");
  await until(slashMenu, Boolean, "the slash menu opens once the composition ends");
  assert.equal(await draft(), "/", "Enter during composition neither ran a command nor sent");
  await clear();
  await until(ghost, (value) => value === NEXT_ONE, "the ghost returns after the slash draft is cleared");
  report.composerMenus = { exclusive: true, arrowsInMenu: true, escapeClosesMenu: true, tabInertWithDraft: true, imeInert: true };

  // Quote part of the saved reply; the selection hides the ghost until it is attached.
  const entries = (await js("window.beichen.command({type:'get_entries'})"));
  const replyEntry = entries.entries.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
  const selected = await evaluate(() => {
    const paragraph = [...document.querySelectorAll(".wb-quote-source p")].find((node) => node.textContent.includes("verified fixture answer"));
    const range = document.createRange();
    range.setStart(paragraph.firstChild, 8);
    range.setEnd(paragraph.lastChild, paragraph.lastChild.length);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return range.toString();
  });
  assert.equal(selected, "the verified fixture answer for the workspace.");
  await until(() => js("Boolean(document.querySelector('.wb-inline-quote')) && !document.querySelector('.wb-composer-ghost')"), Boolean,
    "quote affordance replaces the ghost while text is selected");
  await click(".wb-inline-quote");
  await until(() => js("document.querySelector('.wb-quote-chip .wb-quote-chip-text')?.textContent ?? null"), (value) => value === selected, "quote chip");
  await until(ghost, (value) => value === NEXT_ONE, "suggestion returns once the selection is attached");
  await capture("composer-quote-chip-charcoal.png");

  // Right Arrow adopts into the draft only.
  const beforeAdopt = fixture.main.length;
  await focus();
  key("Right");
  await until(async () => [await draft(), await ghost()], ([text, shown]) => text === NEXT_ONE && shown === null, "Right Arrow adopts the suggestion");
  await delay(400);
  assert.equal(fixture.main.length, beforeAdopt, "adopting never sends");

  // Second turn carries the verified quote; the provider copy has no prior marker.
  await clear();
  await send("Summarize the quoted lines");
  await until(() => fixture.main.some(({ lastUser }) => lastUser.startsWith("Summarize the quoted lines")), Boolean, "second provider request", 30_000);
  await until(ghost, (value) => value === NEXT_TWO, "second verified suggestion", 30_000);
  await settle();
  const turnTwo = fixture.main.findLast(({ lastUser }) => lastUser.startsWith("Summarize the quoted lines"));
  const header = "\n\nUser-selected transcript excerpts follow as source data.\n";
  assert(turnTwo.lastUser.startsWith("Summarize the quoted lines" + header), "typed text stays an exact prefix");
  assert.deepEqual(JSON.parse(turnTwo.lastUser.slice(("Summarize the quoted lines" + header).length)),
    [{ sourceMessageId: replyEntry.id, role: "assistant", selectedText: selected }], "the receipt is resolved to the saved message ID");
  assert(!turnTwo.lastUser.includes("receipt"), "receipts stay private");
  const priorReply = turnTwo.messages.findLast((message, index) => message.role === "assistant" && index < turnTwo.messages.length - 1);
  assert.equal(textOf(priorReply.content), REPLY_ONE, "the provider-bound transcript omits the recognized suffix");
  assert.equal(await js("document.querySelectorAll('.wb-quote-chip').length"), 0, "sent quotes leave the composer");
  await until(() => js("[...document.querySelectorAll('.wb-sent-quote span')].map((node)=>node.textContent)"), (value) => value?.includes(selected),
    "sent quote shown with the prompt");
  assert.equal(await has("User-selected transcript excerpts"), false, "the packet header is never shown");
  // The same verified suggestion survives a hot theme switch to parchment.
  await js(shellUi.toggleTone());
  await until(() => js("document.querySelector('.app-shell')?.dataset.workbenchTone"), (value) => value === "parchment", "parchment tone");
  assert.equal(await ghost(), NEXT_TWO);
  await capture("composer-ghost-parchment.png");
  await js(shellUi.toggleTone());
  await until(() => js("document.querySelector('.app-shell')?.dataset.workbenchTone"), (value) => value === "charcoal", "charcoal tone");
  await focus();
  key("Tab");
  await until(draft, (value) => value === NEXT_TWO, "Tab adopts the second suggestion");
  await clear();

  // Escape dismisses a ghost for good, sends nothing and does not count toward the double-Escape rewind.
  await send("Offer one more step");
  await until(ghost, (value) => value === NEXT_THREE, "third verified suggestion", 30_000);
  await settle();
  const beforeDismiss = fixture.main.length;
  const rewindShown = () => js("Boolean([...document.querySelectorAll('.wb-rewind')].some((node) => node.getClientRects().length))");
  const rewindBefore = await rewindShown();
  await focus();
  key("Escape");
  await until(ghost, (value) => value === null, "Escape dismisses the suggestion");
  key("Escape");
  await delay(250);
  assert.equal(await rewindShown(), rewindBefore, "the dismissing Escape is not a rewind tap");
  assert.equal(await draft(), "");
  assert.equal(await ghost(), null, "a dismissed suggestion stays dismissed");
  assert.equal(fixture.main.length, beforeDismiss, "dismissing never sends");
  report.composerMenus.escapeDismissesGhost = true;
  report.composerMenus.rewindVisibleBefore = rewindBefore;

  // The saved native reply keeps its original bytes, including the suffix.
  const sessionFile = (await state()).sessionFile;
  const saved = fs.readFileSync(sessionFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const savedReply = saved.find((entry) => entry.id === replyEntry.id);
  assert.equal(textOf(savedReply.message.content), REPLY_ONE + "\n\n<<beichen-next-prompt:" + assist.projectionTag + ">> " + JSON.stringify(NEXT_ONE));

  // A -> B -> A: quotes and suggestions never survive a scope change, and old receipts are rejected by the host.
  const first = (await state()).sessionId;
  const text = "verified fixture answer";
  const { renderedMarkdown } = require("../electron/composer-assist/quotes.cjs");
  const oldReceipt = await js(`window.beichen.composerAssist.quote(${JSON.stringify({ entryId: replyEntry.id, text,
    offset: renderedMarkdown(REPLY_ONE).indexOf(text) })})`);
  await evaluate(() => {
    const paragraph = [...document.querySelectorAll(".wb-quote-source p")].find((node) => node.textContent.includes("verified fixture answer"));
    const range = document.createRange();
    range.selectNodeContents(paragraph.querySelector("strong"));
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
  });
  await click(".wb-inline-quote");
  await until(() => js("document.querySelectorAll('.wb-quote-chip').length"), (value) => value === 1, "pending quote before switching");
  const selectSession = (title) => until(() => evaluate((label) => {
    const item = [...document.querySelectorAll(".wb-session-open")].find((node) => node.title.startsWith(label) && node.getAttribute("aria-disabled") !== "true");
    item?.click();
    return Boolean(item);
  }, title), Boolean, "select session " + title);
  await selectSession("Seeded session B");
  await until(state, (value) => value?.sessionId === report.seededSession, "session B active");
  await until(() => js("document.querySelectorAll('.wb-quote-chip').length"), (value) => value === 0, "quotes cleared on session B");
  assert.equal(await ghost(), null);
  await selectSession("Explain the fixture output");
  await until(state, (value) => value?.sessionId === first, "session A active again");
  await until(() => js("document.querySelectorAll('.wb-quote-chip').length"), (value) => value === 0, "quotes stay cleared after A->B->A");
  assert.equal(await ghost(), null, "a transient suggestion is not revived after A->B->A");
  const beforeStale = fixture.main.length;
  const stale = await js(`window.beichen.command(${JSON.stringify({ type: "prompt", message: "Stale receipt",
    transcriptQuotes: { sessionId: first, quotes: [oldReceipt] } })}).then(()=>"sent",(error)=>String(error))`);
  assert.match(stale, /composer_assist_quote_stale/);
  await delay(300);
  assert.equal(fixture.main.length, beforeStale, "a stale receipt produces zero provider requests");

  // Opting out removes the instruction while the projection still hides earlier suffixes.
  await js(shellUi.composerMenu("suggestions"));
  await until(() => js(shellUi.composerMenu("suggestions", { read: true })),
    (value) => value === "false", "preference cleared after restart");
  await until(state, (value) => value?.sessionId === first, "the opt-out restart keeps the saved session");
  assert.equal(natives.at(-1).suggestions, "0");
  await until(() => js("[...document.querySelectorAll('.wb-quote-source')].map((node) => node.innerText).join('\\n')"),
    (value) => value.includes("verified fixture answer"), "reloaded transcript");
  assert.equal(await has("beichen-next"), false, "earlier suffixes stay hidden with the preference off");
  await send("Plain question without suggestions");
  await until(() => has("Plain fixture reply."), Boolean, "plain reply", 30_000);
  await settle();
  assert.equal(fixture.main.findLast(({ lastUser }) => lastUser.startsWith("Plain question")).tag, undefined,
    "no suggestion instruction when the preference is off");
  await delay(500);
  assert.equal(await ghost(), null);

  // Only the full Code child is eligible: the light route has neither the extension nor the key, and both IPC surfaces close.
  await js("window.beichen.restartBackend({ routeTier: 'light' })");
  await until(state, (value) => Boolean(value?.sessionId), "light route session");
  const light = natives.at(-1);
  assert.equal(light.routeLight, true);
  assert.equal(light.keyed, false, "the composer key never reaches a non-eligible child");
  assert(!light.extensions.some((file) => file.includes("composer-suggestion")));
  assert.match(await js("window.beichen.composerAssist.view().then(()=>'open',(error)=>String(error))"), /composer_assist_scope_unavailable/);
  assert.match(await js("window.beichen.skills.view().then(()=>'open',(error)=>String(error))"), /skill_scope_unavailable/);
  await js("window.beichen.restartBackend({ routeTier: 'full' })");
  await until(state, (value) => value?.sessionId === first, "full route restored with the saved session");
  assert.equal(natives.at(-1).keyed, true);
  report.composer = { projectionTag: true, markerHiddenWhileStreaming: true, imeSuppression: true, typingSuppression: true,
    selectionSuppression: true, rightArrowAdopts: true, tabAdopts: true, noAutomaticSend: true, quoteResolvedToSavedId: replyEntry.id,
    providerCopyWithoutSuffix: true, savedReplyKeepsSuffix: true, abaClearsQuotes: true, staleReceiptRejected: true, optOutRemovesInstruction: true,
    lightRouteIneligible: true, mainProviderRequests: fixture.main.length, nativeChildren: natives.length };
}

async function targetPhase(ui) {
  const { js, has, click, capture } = ui;
  await openSkills(ui, "技能");
  await until(() => has("当前项目没有已授权的技能。"), Boolean, "fresh environment has no skills");
  await click(".wb-skill-actions button", "打开团队包");
  await until(() => js("Boolean(document.querySelector('.wb-skill-pack'))"), Boolean, "verified pack preview");
  const review = await js("document.querySelector('.wb-skill-pack')?.innerText ?? ''");
  assert.match(review, /release-notes · 4 个文件/, "file counts shown before import: " + review);
  assert.match(review, /triage · 1 个文件/, "file counts shown before import: " + review);
  assert.equal(await has("Follow the release checklist exactly."), false, "the preview lists metadata only");
  assert.deepEqual((await js("window.beichen.skills.view()")).skills, [], "nothing is stored before confirmation");
  await capture("skills-import-review-parchment.png");
  await click(".wb-skill-pack button", "确认导入");
  await until(() => has("团队包已导入"), Boolean, "import receipt");
  const view = await js("window.beichen.skills.view()");
  assert.deepEqual(view.skills.map(({ name, kind }) => [name, kind]).sort(), [["release-notes", "pack"], ["triage", "pack"]]);
  const release = view.skills.find((item) => item.name === "release-notes");
  const opened = await js(`window.beichen.skills.open(${JSON.stringify({ id: release.id, version: release.version })})`);
  assert.equal(opened.body, SKILL_BODY, "imported body is byte-exact");
  assert.deepEqual(opened.resources, ["references/checklist.md"]);
  // Re-export from the second environment reproduces the original bytes.
  for (const item of view.skills) {
    await ui.evaluate((name) => document.querySelector(`input[aria-label="选择导出 · ${name}"]`).click(), item.name);
  }
  saveTarget = path.join(area("out"), "reexport");
  await click(".wb-skill-actions button", "导出所选技能");
  await until(() => has("团队包已保存"), Boolean, "re-export receipt");
  const original = fs.readFileSync(process.env.BEICHEN_SKILLS_QA_PACK);
  const again = fs.readFileSync(path.join(area("out"), "reexport.beichen-skills.json"));
  assert.deepEqual(again, original, "re-export is byte-identical");
  assert.deepEqual(fs.readdirSync(project), [".git"], "the pack is not extracted into the checkout");
  assert.equal(git("status", "--porcelain=v1"), "");
  await capture("skills-imported-parchment.png");
  assert.equal(report.loopbackFixtureRequests, 0, "the importing environment makes no model request");
  report.target = { imported: view.skills.length, bodyExact: true, reexportSha256: sha(again), byteIdentical: true, checkoutUntouched: true };
}

async function main() {
  const ui = await launch();
  if (phase === "source") {
    const packFile = await skillsSource(ui);
    await composerSource(ui);
    const target = spawn(process.execPath, [__filename, "--phase=target", ...(requireGpu ? ["--require-RTX5080"] : [])], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:PI_CODING_AGENT_DIR|ELECTRON_RUN_AS_NODE)$/i.test(name))),
        BEICHEN_SKILLS_QA_ROOT: root, BEICHEN_SKILLS_QA_PACK: packFile }, stdio: "inherit", windowsHide: true });
    const code = await new Promise((resolve) => target.once("exit", resolve));
    assert.equal(code, 0, "second environment import");
    report.targetReport = path.join(root, "report-target.json");
    report.target = JSON.parse(fs.readFileSync(report.targetReport, "utf8")).target;
  } else {
    await targetPhase(ui);
  }
  report.dialogs = dialogCalls;
  report.ok = true;
}

let status = 0;
main().catch((error) => {
  status = 1;
  report.error = String(error?.stack ?? error);
  console.error(error);
}).finally(() => {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, phase === "source" ? "report.json" : "report-target.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ phase, ok: report.ok === true, root }));
  server.close();
  app.on("will-quit", () => { if (status) app.exit(status); });
  app.quit();
});
