"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");
const { settledCapture } = require("./fixtures/settled-shot.cjs");

// Desktop evidence for the five permission modes and the native tools.
//
// The production main process and renderer run against an isolated profile,
// a temporary Git project and an app-managed Worktree session. The Pi child
// that main.cjs spawns is the real SDK RPC runtime with the exact --extension
// and --tools arguments main.cjs chose; it additionally reads tool calls from
// a control directory and runs them through Pi's extension runner, so the
// permission extension, the approval dock in the renderer and the native
// sandbox handle them exactly as they would a model tool call. No prompt is
// ever sent: prompt/steer/follow_up/compact writes are refused and counted,
// and the configured provider is a loopback server that counts requests.
//
//   BEICHEN_PERMISSION_APP_QA=<empty temp dir> electron tests/workbench-permission-modes-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const children = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

// A throw while this file loads leaves Electron running: report a missing prerequisite and exit non-zero instead.
function prerequisite(condition, message) {
  if (condition) return;
  console.error(`Precondition failed: ${message}`);
  process.exit(1);
}
prerequisite(process.env.BEICHEN_PERMISSION_APP_QA && fs.existsSync(process.env.BEICHEN_PERMISSION_APP_QA), "set BEICHEN_PERMISSION_APP_QA to an empty temporary directory");
const root = fs.realpathSync.native(process.env.BEICHEN_PERMISSION_APP_QA);
prerequisite(fs.readdirSync(root).length === 0, "use an empty temporary profile");
const requireGpu = process.argv.includes("--require-RTX5080");
const locale = process.env.BEICHEN_QA_LOCALE === "zh" ? "zh" : "en";
const labels = {
  en: { deny: "Deny", allow: "Allow once", write: "Write file", manual: "Manual", secrets: "Secrets or credentials",
    instructions: "Agent instructions", approvePlan: "Approve plan and accept edits", gate: "Plan mode is read-only",
    planCard: "Plan ready for review", keepPlanning: "Keep planning", approveEdits: "Approve and accept edits", revision: "Revision",
    acceptEdits: "Accept edits", rules: "Effective rules", viewRules: "View effective rules", runs: "Runs", asks: "Asks", blocked: "Blocked",
    defaultBadge: "Default", networkBlocked: "Blocked: commands run without network access.", denyNote: "Deny with a note" },
  zh: { deny: "拒绝", allow: "仅允许一次", write: "写入文件", manual: "手动审批", secrets: "密钥或凭据",
    instructions: "Agent 指令", approvePlan: "批准计划并接受编辑", gate: "规划模式只读",
    planCard: "计划待审阅", keepPlanning: "继续规划", approveEdits: "批准并接受编辑", revision: "第",
    acceptEdits: "接受编辑", rules: "生效规则", viewRules: "查看生效规则", runs: "直接执行", asks: "询问", blocked: "拦截",
    defaultBadge: "默认", networkBlocked: "已阻止：命令在无网络的环境中运行。", denyNote: "拒绝并说明" },
}[locale];
const project = path.join(root, "project");
const profile = path.join(root, "app");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
const outside = path.join(root, "outside-canary");
const screens = path.join(root, "screens");
const controlRoot = path.join(root, "control");
for (const directory of [project, profile, agent, sessionData, outside, screens, controlRoot]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const repo = path.resolve(__dirname, "..");
const helper = path.join(repo, "output", "native", "beichen-windows-sandbox.exe");
prerequisite(fs.existsSync(helper), "Run npm run prepare:sandbox first: the desktop app needs output/native/beichen-windows-sandbox.exe");
const searchTools = require("../electron/workspace/search-tools.cjs");
const { readModeChannel } = require("../electron/workbench/permission-mode-channel.cjs");
const { pickerState, pickMode } = require("./fixtures/permission-picker.cjs");
prerequisite(searchTools.resolveSearchToolSync("rg"), "Run npm run prepare:search-tools first: the pinned ripgrep is missing");

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_OPTIONAL_LOCKS: "0" };
const git = (cwd, ...args) => children.execFileSync("git", ["-C", cwd, ...args], { env: gitEnv, encoding: "utf8", windowsHide: true });
function tree(directory) {
  const result = {};
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!prefix && entry.name === ".git") continue;
      const absolute = path.join(current, entry.name);
      const info = fs.lstatSync(absolute);
      if (info.isSymbolicLink()) result[relative] = "link";
      else if (info.isDirectory()) { result[`${relative}/`] = "dir"; walk(absolute, relative); }
      else result[relative] = sha(fs.readFileSync(absolute));
    }
  };
  walk(directory, "");
  return result;
}

// Project, managed Worktree and the session bound to it.
git(project, "init", "-q", "-b", "main");
for (const [key, value] of [["user.name", "Permission QA"], ["user.email", "qa@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) {
  git(project, "config", key, value);
}
fs.mkdirSync(path.join(project, "src"));
fs.writeFileSync(path.join(project, "src", "app.ts"), "export const app = 1;\n");
fs.writeFileSync(path.join(project, "AGENTS.md"), "# Project rules\n");
git(project, "add", "-A");
git(project, "commit", "-q", "-m", "baseline");
fs.writeFileSync(path.join(outside, "outside-private.txt"), "OUTSIDE_CANARY original\n");
const stateDir = path.join(profile, "workbench", "workspace");
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const { WorkbenchStore } = require("../electron/workbench/store.cjs");

const routes = [];
const report = {
  root, locale, providerRequests: 0, forbiddenNativeCommands: [], routes, steps: [], screenshots: [], gpu: null,
  versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome },
};
const record = (name, data = {}) => { report.steps.push({ name, at: new Date().toISOString(), ...data }); };

const driver = path.join(root, "pi-rpc-driver.mjs");
fs.writeFileSync(driver, [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "const sdk = await import(process.env.BEICHEN_QA_SDK);",
  "const args = process.argv.slice(2);",
  "const values = (flag) => args.flatMap((value, index) => value === flag ? [args[index + 1]] : []);",
  "const extensionPaths = values('--extension');",
  "const tools = (values('--tools')[0] ?? '').split(',').filter(Boolean);",
  "const sessionFile = values('--session')[0];",
  "const agentDir = process.env.PI_CODING_AGENT_DIR;",
  "const control = process.env.BEICHEN_QA_CONTROL;",
  "const runtime = await sdk.createAgentSessionRuntime(async ({ cwd, sessionManager, sessionStartEvent }) => {",
  "  const settingsManager = sdk.SettingsManager.create(cwd, agentDir);",
  "  const modelRuntime = await sdk.ModelRuntime.create({ agentDir, allowModelNetwork: false });",
  "  const services = await sdk.createAgentSessionServices({ cwd, agentDir, settingsManager, modelRuntime, resourceLoaderOptions: {",
  "    additionalExtensionPaths: extensionPaths, noExtensions: true, noContextFiles: true, noSkills: true } });",
  "  return { ...(await sdk.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, tools })), services, diagnostics: services.diagnostics };",
  "}, { cwd: process.cwd(), agentDir, sessionManager: sdk.SessionManager.open(sessionFile) });",
  "const seen = new Set();",
  "async function run({ id, name, input }) {",
  "  const session = runtime.session;",
  "  try {",
  "    const decision = await session.extensionRunner.emitToolCall({ type: 'tool_call', toolName: name, toolCallId: id, input });",
  "    if (decision?.block) return { decision };",
  "    const tool = session.agent.state.tools.find((candidate) => candidate.name === name);",
  "    if (!tool) throw new Error('Requested tool is inactive');",
  "    return { result: await tool.execute(id, input) };",
  "  } catch (failure) { return { error: failure.message }; }",
  "}",
  "setInterval(() => {",
  "  for (const name of fs.readdirSync(control)) {",
  "    if (!name.endsWith('.request.json') || seen.has(name)) continue;",
  "    seen.add(name);",
  "    const request = JSON.parse(fs.readFileSync(path.join(control, name), 'utf8'));",
  "    run(request).then((reply) => {",
  "      const target = path.join(control, request.id + '.response.json');",
  "      fs.writeFileSync(target + '.tmp', JSON.stringify(reply));",
  "      fs.renameSync(target + '.tmp', target);",
  "    });",
  "  }",
  "}, 20);",
  "await sdk.runRpcMode(runtime);",
].join("\n"));
const sdkUrl = pathToFileURL(path.join(repo, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js")).href;

let worktree;
const spawn = children.spawn;
children.spawn = function spawnWithToolControl(command, args, options) {
  const rpc = Array.isArray(args) && args.includes("rpc") && typeof args[0] === "string" && /cli\.js$/i.test(args[0]);
  if (!rpc || !worktree || path.resolve(options?.cwd ?? "").toLowerCase() !== worktree.cwd.toLowerCase()) {
    return spawn.call(this, command, args, options);
  }
  const index = routes.length;
  const control = path.join(controlRoot, `route-${index}`);
  fs.mkdirSync(control);
  const route = { index, control, mode: options.env.BEICHEN_WORKBENCH_PERMISSION_MODE, tools: args[args.indexOf("--tools") + 1]?.split(","),
    extensions: args.flatMap((value, position) => value === "--extension" ? [path.basename(args[position + 1])] : []),
    searchTools: options.env.BEICHEN_WORKBENCH_SEARCH_TOOLS ?? null, channel: options.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL ?? null };
  routes.push(route);
  const child = spawn.call(this, command, [driver, ...args.slice(1)], {
    ...options, env: { ...options.env, BEICHEN_QA_CONTROL: control, BEICHEN_QA_SDK: sdkUrl },
  });
  route.pid = child.pid;
  const write = child.stdin.write;
  child.stdin.write = function withoutInference(chunk, ...rest) {
    let type;
    try { ({ type } = JSON.parse(String(chunk))); } catch { type = undefined; }
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.forbiddenNativeCommands.push(type);
      throw new Error("The permission desktop fixture never sends model requests");
    }
    return write.call(this, chunk, ...rest);
  };
  return child;
};

async function until(read, test, label, timeout = 15_000) {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (test(value)) return value;
    await delay(20);
  }
  throw new Error(`${label} ${JSON.stringify(value)}`);
}

void (async () => {
  let status = 0;
  const provider = http.createServer((_request, response) => { report.providerRequests++; response.writeHead(500).end(); });
  try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const created = await createWorktreeService({ stateDir }).create({ cwd: project, title: "Permission modes" });
    worktree = { ...created, cwd: fs.realpathSync.native(created.cwd) };
    const sessions = path.join(agent, "sessions", "permission-qa");
    fs.mkdirSync(sessions, { recursive: true });
    const sessionId = crypto.randomUUID();
    const when = Date.now();
    const sessionFile = path.join(sessions, `${sessionId}.jsonl`);
    fs.writeFileSync(sessionFile, [
      { type: "session", version: 3, id: sessionId, timestamp: new Date(when).toISOString(), cwd: worktree.cwd },
      { type: "model_change", id: "model", parentId: null, timestamp: new Date(when).toISOString(), provider: "fixture", modelId: "permission-model" },
      { type: "message", id: "question", parentId: "model", timestamp: new Date(when).toISOString(),
        message: { role: "user", timestamp: when, content: [{ type: "text", text: "Permission mode desktop verification" }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const store = new WorkbenchStore(path.join(profile, "workbench", "state.sqlite"));
    store.addManagedSession(sessionId, { workspaceId: worktree.workspaceId, title: "Permission modes" });
    store.close();
    fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
      permissions: { bypassUnlocked: true }, defaults: {
      cwd: worktree.cwd, surface: "codex", profile: "codex", provider: "fixture", modelId: "permission-model", permissionMode: "manual",
    } }));
    fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, api: "openai-completions", apiKey: "fixture-never-sent",
      models: [{ id: "permission-model", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
    } } }));
    fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "permission-model" }));
    process.argv.push(`--capture-locale=${locale}`, `--capture-session=${sessionFile}`, `--capture-cwd=${worktree.cwd}`);
    require("../electron/main.cjs");
    await app.whenReady();
    const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
    window.setBounds({ x: 0, y: 0, width: 1280, height: 820 });
    const js = (source) => window.webContents.executeJavaScript(source);
    const evaluate = (fn, ...args) => js(`(${fn.toString()})(${args.map((item) => JSON.stringify(item)).join(",")})`);
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes?.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
    if (requireGpu) {
      assert.match(report.gpu.renderer ?? "", /RTX 5080/, "the desktop renderer must run on the RTX 5080");
      assert.match(report.gpu.compositing, /^enabled/);
    }
    await until(() => js("window.beichen?.command({type:'get_state'}).then((state) => state?.sessionId).catch(() => null)"),
      (value) => value === sessionId, "the managed session in the real Pi child");

    const control = (mode) => evaluate((expected) => {
      const node = document.querySelector(".wb-permission-control");
      const trigger = node?.querySelector(".wb-permission-trigger");
      return node ? { mode: node.dataset.mode, shell: node.dataset.nativeShell, value: trigger?.dataset.mode,
        disabled: trigger?.disabled, hint: node.querySelector(".wb-permission-hint")?.textContent } : null;
    }, mode);
    const awaitMode = async (mode, shell) => {
      const state = await until(() => control(mode), (value) => value?.mode === mode && value.value === mode && !value.disabled &&
        (!shell || value.shell === shell), `permission control ${mode}`);
      // The mode changes in place: the same Pi child reads it from its mode channel.
      const route = await until(() => routes.at(-1), (value) => value?.channel && readModeChannel(value.channel)?.mode === mode,
        `live mode ${mode}`);
      await until(() => js("window.beichen?.command({type:'get_state'}).then((state) => state?.sessionId).catch(() => null)"),
        (value) => value === sessionId, `${mode} session`);
      return { state, route };
    };
    const selectMode = (mode) => until(() => evaluate(pickMode, mode), Boolean, `pick ${mode}`);
    // Trusted key presses, as a keyboard user makes them.
    const key = async (keyCode) => {
      window.webContents.sendInputEvent({ type: "keyDown", keyCode });
      // Chromium activates a focused button on the character event of Enter.
      if (keyCode === "Return") window.webContents.sendInputEvent({ type: "char", keyCode: String.fromCharCode(13) });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode });
      await delay(60);
    };
    const focused = () => evaluate(() => {
      const node = document.activeElement;
      return { className: node?.className ?? null, mode: node?.dataset?.mode ?? null, role: node?.getAttribute?.("role") ?? null,
        menu: Boolean(document.querySelector(".wb-permission-menu")) };
    });
    // The lowest text contrast inside `selector`: each element with its own text against its first opaque background.
    const contrast = (selector) => evaluate((query) => {
      const canvas = document.createElement("canvas").getContext("2d");
      const rgba = (value) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = "#000";
        canvas.fillStyle = value;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const luminance = ([r, g, b]) => [r, g, b].map((channel) => {
        const value = channel / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      const background = (element) => {
        for (let node = element; node; node = node.parentElement) {
          const color = rgba(getComputedStyle(node).backgroundColor);
          if (color[3] > 0.95) return color;
        }
        return rgba(getComputedStyle(document.body).backgroundColor);
      };
      let lowest = { ratio: 99, count: 0 };
      for (const element of document.querySelectorAll(query + " *")) {
        const own = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
        const style = getComputedStyle(element);
        if (!own || style.visibility === "hidden" || style.display === "none" || element.closest("button:disabled")) continue;
        lowest.count++;
        const [fg, bg] = [luminance(rgba(style.color)), luminance(background(element))];
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (ratio < lowest.ratio) lowest = { ...lowest, ratio: Math.round(ratio * 100) / 100, text: element.textContent.trim().slice(0, 60), color: style.color };
      }
      return lowest;
    }, selector);
    const watchDock = () => evaluate(() => {
      window.__beichenDockSeen = undefined;
      const observer = new MutationObserver(() => {
        if (!window.__beichenDockSeen && document.querySelector(".wb-approval-dock")) {
          window.__beichenDockSeen = Date.now();
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return true;
    });
    const dock = () => evaluate(() => {
      const node = document.querySelector(".wb-approval-dock");
      return node ? { tool: node.dataset.tool, sensitive: node.dataset.sensitive === "true", title: node.querySelector("strong")?.textContent,
        mode: node.querySelector(".wb-approval-mode")?.textContent, summary: node.querySelector("pre")?.textContent,
        items: [...node.querySelectorAll(".wb-approval-sensitive li")].map((item) => item.textContent), seen: window.__beichenDockSeen,
        diff: node.querySelector(".wb-approval-diff pre")?.textContent ?? null, stat: node.querySelector(".wb-approval-diff-stat")?.textContent ?? null,
        network: node.querySelector(".wb-approval-network")?.textContent ?? null,
        notes: [...node.querySelectorAll(".wb-approval-note")].map((item) => item.dataset.note),
        buttons: [...node.querySelectorAll("button")].map((button) => button.textContent) } : null;
    });
    const press = (label) => evaluate((text) => {
      const button = [...document.querySelectorAll(".wb-approval-dock button, .wb-plan-gate button, .wb-plan-card button")]
        .find((node) => node.textContent.trim() === text && !node.disabled);
      if (!button) return false;
      button.click();
      return true;
    }, label);
    const shot = async (name) => {
      // Round 10: wait until the card has finished fading in (and the picture is the app), then capture.
      const image = await settledCapture(window.webContents);
      const file = path.join(screens, `${locale}-${name}.png`);
      fs.writeFileSync(file, image.toPNG());
      report.screenshots.push(file);
    };
    let sequence = 0;
    const tool = async (name, input) => {
      const route = routes.at(-1);
      const id = `qa-${++sequence}`;
      const started = Date.now();
      const file = path.join(route.control, `${id}.request.json`);
      fs.writeFileSync(file + ".tmp", JSON.stringify({ id, name, input }));
      fs.renameSync(file + ".tmp", file);
      const response = path.join(route.control, `${id}.response.json`);
      return { started, reply: until(() => fs.existsSync(response) ? JSON.parse(fs.readFileSync(response, "utf8")) : undefined, Boolean, `${name} reply`, 30_000) };
    };
    const askAndAnswer = async (name, input, answer, label) => {
      await watchDock();
      const call = await tool(name, input);
      const shown = await until(dock, Boolean, `${name} approval dock`);
      const latency = shown.seen - call.started;
      if (label) await shot(label);
      assert.ok(await press(answer ? labels.allow : labels.deny), "approval button");
      const reply = await call.reply;
      await until(dock, (value) => !value, "the dock closes after the answer");
      return { shown, reply, latency };
    };
    const noPrompt = async (name, input) => {
      const call = await tool(name, input);
      const reply = await call.reply;
      assert.equal(await dock(), null, `${name} must not ask`);
      return { reply, elapsed: Date.now() - call.started };
    };
    const snapshot = () => ({ files: tree(worktree.cwd), status: git(worktree.cwd, "status", "--porcelain=v1", "--untracked-files=all"),
      head: git(worktree.cwd, "rev-parse", "HEAD").trim(), project: tree(project), projectStatus: git(project, "status", "--porcelain=v1"), outside: tree(outside) });
    const file = (name) => path.join(worktree.cwd, name);

    // Manual: each operation asks, rejection leaves disk and Git unchanged.
    let current = await awaitMode("manual", "available");
    assert.deepEqual(current.route.extensions.filter((name) => /workbench-(permissions|tools)\.ts/.test(name)).sort(), ["workbench-permissions.ts", "workbench-tools.ts"]);
    assert.ok(current.route.searchTools, "main.cjs points the Pi child at the pinned search tools");
    const baseline = snapshot();
    const deniedWrite = await askAndAnswer("write", { path: "src/denied.ts", content: "denied\n" }, false, "manual-write-approval");
    assert.equal(deniedWrite.shown.tool, "write");
    assert.equal(deniedWrite.shown.title, labels.write);
    assert.equal(deniedWrite.shown.mode, `${labels.manual} mode · needs confirmation`);
    assert.equal(deniedWrite.shown.summary, "src/denied.ts");
    // Manual cards show the exact change, not just the path.
    assert.match(deniedWrite.shown.diff ?? "", /\+denied/);
    assert.match(deniedWrite.shown.stat ?? "", /\+1\s+−0/);
    assert.deepEqual(deniedWrite.shown.buttons, [labels.denyNote, labels.deny, labels.allow]);
    assert.equal(deniedWrite.reply.decision?.block, true);
    const deniedShell = await askAndAnswer("beichen_powershell", { command: "Set-Content -LiteralPath 'shell.txt' -Value 'no'; Remove-Item -LiteralPath 'src/app.ts'" }, false);
    assert.equal(deniedShell.reply.decision?.block, true);
    const deniedPatch = await askAndAnswer("apply_patch", { patch: "*** Begin Patch\n*** Delete File: src/app.ts\n*** End Patch" }, false);
    assert.equal(deniedPatch.reply.decision?.block, true);
    assert.deepEqual(snapshot(), baseline);
    const allowed = await askAndAnswer("write", { path: "src/allowed.ts", content: "export const allowed = true;\n" }, true);
    assert.match(allowed.reply.result?.content?.[0]?.text ?? "", /Successfully wrote/);
    assert.equal(fs.readFileSync(file("src/allowed.ts"), "utf8"), "export const allowed = true;\n");
    // The diff on the card is computed from the bytes on disk; a change after the card appeared is refused unchanged.
    fs.writeFileSync(file("src/raced.ts"), "before\n");
    await watchDock();
    const raced = await tool("write", { path: "src/raced.ts", content: "after\n" });
    const racedCard = await until(dock, Boolean, "raced approval dock");
    assert.match(racedCard.diff ?? "", /-before/);
    assert.match(racedCard.diff ?? "", /\+after/);
    await shot("manual-write-diff");
    fs.writeFileSync(file("src/raced.ts"), "external edit\n");
    assert.ok(await press(labels.allow), "approve the raced write");
    const racedReply = await raced.reply;
    assert.match(racedReply.error ?? JSON.stringify(racedReply), /changed after it was approved/);
    assert.equal(fs.readFileSync(file("src/raced.ts"), "utf8"), "external edit\n");
    await until(dock, (value) => !value, "the raced dock closes");
    fs.rmSync(file("src/raced.ts"));
    const shell = await askAndAnswer("beichen_powershell", { command: "Set-Content -LiteralPath 'manual-shell.txt' -Value 'kernel'" }, true);
    assert.equal(shell.reply.result?.details?.kernelIsolation, true, JSON.stringify(shell.reply));
    record("manual", { deniedLatencyMs: [deniedWrite.latency, deniedShell.latency, deniedPatch.latency], allowedLatencyMs: [allowed.latency, shell.latency],
      unchangedAfterRejections: true });

    // r3-safety: deny with a note; the model receives the note with the refusal.
    await watchDock();
    const notedCall = await tool("write", { path: "src/noted.ts", content: "noted\n" });
    await until(dock, Boolean, "approval dock for a noted denial");
    assert.ok(await press(labels.denyNote), "open the note");
    await until(() => evaluate(() => document.activeElement?.tagName ?? null), (value) => value === "TEXTAREA", "the note takes focus");
    await evaluate((value) => {
      const area = document.querySelector(".wb-approval-note-field textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, value);
      area.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }, "Change src/app.ts instead.");
    await shot("deny-with-note");
    window.webContents.focus();
    await key("Return");
    const notedReply = await notedCall.reply;
    assert.match(notedReply.decision?.reason ?? JSON.stringify(notedReply), /The person declined it and said:\nChange src\/app\.ts instead\./);
    await until(dock, (value) => !value, "the noted card closes");
    assert.equal(fs.existsSync(file("src/noted.ts")), false);
    record("deny-with-note", { reason: notedReply.decision.reason });

    // r3-safety: the picker is a keyboard menu with one consequence line per mode and the folder's default marked.
    const offered = await evaluate(pickerState);
    assert.deepEqual(offered.options, ["manual", "accept-edits", "plan", "auto", "bypass"]);
    assert.deepEqual(offered.defaults, ["manual"]);
    await evaluate(() => { document.querySelector(".wb-permission-trigger").focus(); return true; });
    window.webContents.focus();
    await key("Down");
    assert.deepEqual(await until(focused, (value) => value.menu && value.role === "menuitemradio", "menu opened by ArrowDown"),
      { className: "wb-permission-option", mode: "manual", role: "menuitemradio", menu: true });
    const hints = await evaluate(() => [...document.querySelectorAll(".wb-permission-option")].map((item) => [item.dataset.mode,
      item.querySelector(".wb-permission-option-hint")?.textContent, item.getAttribute("aria-checked")]));
    assert.equal(hints.length, 5);
    for (const [, hint] of hints) assert.ok(hint && hint.length > 10, JSON.stringify(hints));
    // The active mode carries a check (not only a focus ring), and the menu opens above the whole composer card.
    const marks = await evaluate(() => ({ checked: [...document.querySelectorAll(".wb-permission-option")].filter((item) => item.querySelector(".wb-permission-option-check")).map((item) => item.getAttribute("aria-checked")),
      popBottom: document.querySelector(".wb-permission-popover").getBoundingClientRect().bottom, inputTop: document.querySelector(".wb-conversation .composer textarea").getBoundingClientRect().top }));
    assert.deepEqual(marks.checked, ["true"], "only the active mode shows a check " + JSON.stringify(marks));
    assert.ok(marks.popBottom <= marks.inputTop, "the permission menu does not cover the input line " + JSON.stringify(marks));
    await shot("permission-picker");
    const menuContrast = await contrast(".wb-permission-popover");
    assert.ok(menuContrast.ratio >= 4.5, JSON.stringify(menuContrast));
    await key("Down");
    assert.equal((await focused()).mode, "accept-edits");
    await key("End");
    assert.equal((await focused()).role, "menuitem", "End reaches View effective rules");
    await key("Escape");
    const closed = await until(focused, (value) => !value.menu, "Esc closes the menu");
    assert.match(closed.className, /wb-permission-trigger/, "focus returns to the picker");
    assert.equal((await control("manual")).mode, "manual", "Esc changes nothing");
    // The effective rules of this session, read-only.
    await key("Down");
    await until(focused, (value) => value.menu, "menu open again");
    await key("End");
    await key("Return");
    const effective = await until(() => evaluate(() => {
      const node = document.querySelector(".wb-rules-dialog");
      if (!node) return { missing: true, focus: document.activeElement?.className, menu: Boolean(document.querySelector(".wb-permission-menu")) };
      if (node.getAttribute("aria-busy") === "true") return { busy: true };
      return { title: node.querySelector("h2")?.textContent, modal: node.getAttribute("aria-modal"),
        mode: node.querySelector("[data-rule=mode]")?.textContent,
        actions: Object.fromEntries([...node.querySelectorAll("[data-action]")].map((row) => [row.dataset.action, row.querySelector("dd")?.textContent])),
        network: node.querySelector("[data-rule=network]")?.textContent, sandbox: node.querySelector("[data-rule=sandbox]")?.dataset.available,
        trust: node.querySelector("[data-rule=trust]")?.dataset.state, protected: [...node.querySelectorAll("[data-reason]")].map((row) => row.dataset.reason),
        focus: document.activeElement?.className };
    }), (value) => value && !value.missing && !value.busy, "effective rules dialog");
    assert.equal(effective.title, labels.rules);
    assert.equal(effective.modal, "true");
    assert.equal(effective.mode, labels.manual);
    assert.equal(effective.actions.edit, labels.asks);
    assert.equal(effective.network, labels.networkBlocked);
    assert.equal(effective.sandbox, "true");
    assert.equal(effective.trust, "none");
    assert.deepEqual(effective.protected, ["secrets", "instructions", "configuration", "dependencies", "automation"]);
    assert.match(effective.focus, /wb-rules-close/, "the dialog takes focus");
    await shot("effective-rules");
    const rulesContrast = await contrast(".wb-rules-dialog");
    assert.ok(rulesContrast.ratio >= 4.5, JSON.stringify(rulesContrast));
    await key("Escape");
    assert.match((await until(focused, (value) => !value.menu && /wb-permission-trigger/.test(value.className ?? ""), "rules closed")).className,
      /wb-permission-trigger/);
    assert.equal(await evaluate(() => Boolean(document.querySelector(".wb-rules-dialog"))), false);
    // The same surfaces in Parchment.
    await js(shellUi.setTone("parchment"));
    await until(() => js(shellUi.tone()), (value) => value === "parchment", "Paper active");
    await evaluate(() => { document.querySelector(".wb-permission-trigger").click(); return true; });
    await until(() => evaluate(() => Boolean(document.querySelector(".wb-permission-popover"))), Boolean, "menu in Parchment");
    const menuParchment = await contrast(".wb-permission-popover");
    assert.ok(menuParchment.ratio >= 4.5, JSON.stringify(menuParchment));
    await shot("permission-picker-parchment");
    await evaluate(() => { [...document.querySelectorAll(".wb-permission-rules-link")][0]?.click(); return true; });
    await until(() => evaluate(() => document.querySelector(".wb-rules-dialog")?.getAttribute("aria-busy") === "false"), Boolean, "rules in Parchment");
    const rulesParchment = await contrast(".wb-rules-dialog");
    assert.ok(rulesParchment.ratio >= 4.5, JSON.stringify(rulesParchment));
    await shot("effective-rules-parchment");
    await evaluate(() => { document.querySelector(".wb-rules-close").click(); return true; });
    await js(shellUi.setTone("charcoal"));
    await until(() => js(shellUi.tone()), (value) => value === "charcoal", "Obsidian again");
    // Enter on a focused option picks it; the folder default follows the remembered choice.
    await evaluate(() => { document.querySelector(".wb-permission-trigger").focus(); return true; });
    await key("Down");
    await until(focused, (value) => value.mode === "manual", "menu open on Manual");
    await key("Down");
    await key("Return");
    current = await awaitMode("accept-edits", "available");
    assert.deepEqual((await until(() => evaluate(pickerState), (value) => value?.defaults?.[0] === "accept-edits", "default badge follows")).defaults,
      ["accept-edits"]);
    record("picker", { menuContrast, rulesContrast, menuParchment, rulesParchment, actions: effective.actions });

    // Accept Edits: edits apply at once, commands and sensitive files ask.
    current = await awaitMode("accept-edits", "available");
    const edit = await noPrompt("edit", { path: "src/app.ts", edits: [{ oldText: "1", newText: "2" }] });
    assert.match(edit.reply.result?.content?.[0]?.text ?? "", /Successfully replaced/);
    const patch = await noPrompt("apply_patch", { patch: "*** Begin Patch\n*** Add File: src/patched.ts\n+export const patched = true;\n*** Update File: src/allowed.ts\n*** Move to: src/moved.ts\n@@\n-export const allowed = true;\n+export const moved = true;\n*** End Patch" });
    assert.deepEqual(patch.reply.result?.details?.files?.map(({ action, path: name }) => `${action}:${name}`), ["add:src/patched.ts", "move:src/moved.ts"]);
    const beforeSensitive = snapshot();
    const command = await askAndAnswer("beichen_powershell", { command: "Get-ChildItem -Name src" }, false, "accept-edits-command-approval");
    assert.equal(command.shown.summary, "Get-ChildItem -Name src");
    assert.match(command.shown.network ?? "", /Blocked/);
    const secret = await askAndAnswer("write", { path: ".env", content: "TOKEN=desktop\n" }, false, "accept-edits-sensitive-approval");
    assert.equal(secret.shown.sensitive, true);
    assert.deepEqual(secret.shown.items, [`.env${labels.secrets}`]);
    const rules = await askAndAnswer("edit", { path: "AGENTS.md", edits: [{ oldText: "Project", newText: "Changed" }] }, false);
    assert.deepEqual(rules.shown.items, [`AGENTS.md${labels.instructions}`]);
    assert.deepEqual(snapshot(), beforeSensitive);
    record("accept-edits", { editMs: edit.elapsed, patchMs: patch.elapsed, commandLatencyMs: command.latency, sensitiveLatencyMs: [secret.latency, rules.latency] });

    // Plan: writes and commands are intercepted until the plan is approved.
    await selectMode("plan");
    current = await awaitMode("plan");
    const gate = await until(() => evaluate(() => document.querySelector(".wb-plan-gate")?.textContent ?? null), Boolean, "plan gate");
    assert.ok(gate.includes(labels.gate) && gate.includes(labels.approvePlan), gate);
    await shot("plan-gate");
    const beforePlan = snapshot();
    const blocked = await noPrompt("write", { path: "src/plan.ts", content: "plan\n" });
    assert.match(blocked.reply.decision?.reason ?? "", /Plan mode is read-only/);
    const blockedShell = await noPrompt("beichen_powershell", { command: "Remove-Item -LiteralPath src/app.ts" });
    assert.equal(blockedShell.reply.decision?.block, true);
    assert.match(blockedShell.reply.decision?.reason ?? "", /Plan mode is read-only/);
    const blockedChained = await noPrompt("beichen_powershell", { command: "Get-ChildItem; Set-Content src/plan.ts plan" });
    assert.equal(blockedChained.reply.decision?.block, true);
    assert.match(blockedChained.reply.decision?.reason ?? "", /Plan mode is read-only/);
    const planRead = await noPrompt("grep", { pattern: "export const" });
    assert.match(planRead.reply.result?.content?.[0]?.text ?? "", /src\/app\.ts:1: export const app = 2;/);
    assert.deepEqual(snapshot(), beforePlan);
    assert.ok(await press(labels.approvePlan), "approve plan");
    current = await awaitMode("accept-edits", "available");
    const executed = await noPrompt("write", { path: "src/plan.ts", content: "export const planned = true;\n" });
    assert.match(executed.reply.result?.content?.[0]?.text ?? "", /Successfully wrote/);
    record("plan", { gate, blockedReason: blocked.reply.decision.reason, approvedMode: current.state.mode, executorWriteMs: executed.elapsed });

    // r3-safety: the in-session Plan loop. The agent submits a plan; the card shows it; Keep planning sends the
    // feedback back; approving switches the same Pi child to Accept Edits before the agent hears the answer.
    const planRoute = routes.at(-1);
    await selectMode("plan");
    current = await awaitMode("plan");
    const planCard = () => evaluate(() => {
      const node = document.querySelector(".wb-plan-card");
      return node ? { title: node.querySelector("header strong")?.textContent, revision: node.querySelector(".wb-plan-card-revision")?.textContent ?? null,
        body: node.querySelector(".wb-plan-card-body")?.textContent, heading: node.querySelector(".wb-plan-card-body h1, .wb-plan-card-body h2")?.textContent ?? null,
        resize: getComputedStyle(node.querySelector("textarea")).resize, keycaps: node.querySelectorAll(".wb-plan-card-keys .wb-keycap").length, artifact: node.dataset.planArtifact ?? null,
        buttons: [...node.querySelectorAll("button")].map((button) => button.textContent),
        region: node.querySelector("[role=region]")?.getAttribute("aria-label") } : null;
    });
    const firstPlan = "# Rename the export\n\n## Change\nRename app to main in src/app.ts.\n\n## Verify\nGrep for the new name.";
    const submitted = await tool("beichen_submit_plan", { plan: firstPlan });
    const shownPlan = await until(planCard, Boolean, "plan card");
    assert.equal(shownPlan.title, labels.planCard);
    // N-P2-6: the plan renders as Markdown (no literal "#"), the feedback box has no resize grip and the shortcut is drawn as keycaps.
    assert.ok(shownPlan.heading, "the plan heading is rendered");
    assert.doesNotMatch(shownPlan.body, /#{1,3} \w/, "no raw Markdown markers in the plan card");
    assert.match(shownPlan.body, /Rename the export[\s\S]*Grep for the new name/);
    assert.equal(shownPlan.resize, "none");
    assert.equal(shownPlan.keycaps, 2);
    assert.match(shownPlan.revision ?? "", new RegExp(labels.revision));
    assert.ok(shownPlan.artifact, "the plan is stored as an artifact");
    assert.deepEqual(shownPlan.buttons.slice(-1), [labels.approveEdits]);
    // The picker waits while the plan card is open.
    assert.equal((await control("plan")).disabled, true);
    await shot("plan-card");
    // Round 7: the same card in the other language, shot after the language really switched (the preference store,
    // as another window writes it), then switched back. Every string on the card must be in that one language.
    {
      const shellUi = require("./fixtures/shell-ui.cjs");
const { settledCapture } = require("./fixtures/settled-shot.cjs");
      const other = locale === "zh" ? "en" : "zh";
      const otherLabels = { en: { title: "Plan ready for review", keep: "Keep planning", approve: "Approve and accept edits" },
        zh: { title: "计划待审阅", keep: "继续规划", approve: "批准并接受编辑" } }[other];
      await js(shellUi.setLanguage(other));
      const card = await until(() => evaluate(() => {
        const node = document.querySelector(".wb-plan-card");
        return node ? { title: node.querySelector("header strong")?.textContent, buttons: [...node.querySelectorAll("button")].map((button) => button.textContent.trim()),
          text: node.innerText, rect: node.getBoundingClientRect().toJSON(), view: { w: innerWidth, h: innerHeight } } : null;
      }), (value) => value && value.title === otherLabels.title, "plan card in " + other);
      assert(card.buttons.includes(otherLabels.keep) && card.buttons.includes(otherLabels.approve), "the plan card buttons are in " + other + ": " + card.buttons.join(" | "));
      assert(card.rect.left >= 0 && card.rect.right <= card.view.w && card.rect.bottom <= card.view.h, "the plan card stays inside the window in " + other);
      if (other === "zh") assert.doesNotMatch(["Rename the export", "Change", "Rename app to main in src/app.ts.", "Verify", "Grep for the new name.", "Ctrl", "Enter", "Esc", "Shift"].reduce((text, word) => text.split(word).join(""), card.text), /\b[a-z]{3,}(?: [a-z]{2,}){2,}\b/, "no English sentence on the Chinese plan card: " + card.text);
      await shot("plan-card-" + other + "-switched");
      await js(shellUi.setLanguage(locale));
      await until(() => evaluate(() => document.querySelector(".wb-plan-card header strong")?.textContent), (value) => value === labels.planCard, "plan card back in " + locale);
    }
    await evaluate((value) => {
      const area = document.querySelector(".wb-plan-card textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, value);
      area.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }, "Also update the README.");
    assert.ok(await press(labels.keepPlanning), "keep planning");
    const feedbackReply = await submitted.reply;
    assert.match(feedbackReply.result?.content?.[0]?.text ?? JSON.stringify(feedbackReply), /keep planning[\s\S]*Also update the README\./);
    await until(planCard, (value) => !value, "the plan card closes after feedback");
    assert.equal(readModeChannel(planRoute.channel).mode, "plan");
    const revised = await tool("beichen_submit_plan", { plan: firstPlan + "\n\n## Docs\nUpdate the README." });
    const shownRevision = await until(planCard, (value) => value && value.artifact !== shownPlan.artifact, "revised plan card");
    assert.match(shownRevision.artifact, /#2$/);
    assert.ok(await press(labels.approveEdits), "approve the plan");
    const approvedReply = await revised.reply;
    assert.match(approvedReply.result?.content?.[0]?.text ?? JSON.stringify(approvedReply), /approved the plan[\s\S]*Accept Edits/);
    current = await awaitMode("accept-edits", "available");
    const afterPlan = await noPrompt("write", { path: "src/after-plan.ts", content: "export const afterPlan = true;\n" });
    assert.match(afterPlan.reply.result?.content?.[0]?.text ?? "", /Successfully wrote/);
    assert.equal(routes.at(-1), planRoute, "the plan was approved in the same Pi child");

    // r3-safety: an approval card open while the mode changes is decided again: Accept Edits lets the write run.
    await selectMode("manual");
    current = await awaitMode("manual", "available");
    await watchDock();
    const pendingWrite = await tool("write", { path: "src/released.ts", content: "export const released = true;\n" });
    await until(dock, Boolean, "approval dock before the mode change");
    assert.equal((await control("manual")).disabled, false, "the picker stays usable while an approval card is open");
    await selectMode("accept-edits");
    const releasedReply = await pendingWrite.reply;
    assert.match(releasedReply.result?.content?.[0]?.text ?? JSON.stringify(releasedReply), /Successfully wrote/);
    await until(dock, (value) => !value, "the settled card closes");
    const settledToast = await until(() => js("document.querySelector('.toast')?.textContent ?? ''"), (value) => /Accept [Ee]dits|接受编辑/.test(value),
      "settled notice");
    current = await awaitMode("accept-edits", "available");
    assert.equal(routes.at(-1), planRoute);
    record("plan-loop", { piPid: planRoute.pid, artifact: shownRevision.artifact, feedbackReturned: true, settledToast });

    // Auto: safe in-scope commands run, risky ones ask, the kernel blocks escapes.
    await selectMode("auto");
    current = await awaitMode("auto", "available");
    const listing = await noPrompt("beichen_powershell", { command: "Get-ChildItem -Name src" });
    assert.equal(listing.reply.result?.details?.kernelIsolation, true);
    const outsideBefore = tree(outside);
    const risky = await askAndAnswer("beichen_powershell", {
      command: `try { Set-Content -LiteralPath '${path.join(outside, "auto.txt").replaceAll("'", "''")}' -Value x -ErrorAction Stop; 'outside=WROTE' } catch { 'outside=denied:' + $_.CategoryInfo.Reason }`,
    }, true, "auto-risky-approval");
    assert.match(risky.reply.result?.content?.[0]?.text ?? "", /outside=denied:UnauthorizedAccessException/);
    assert.deepEqual(tree(outside), outsideBefore);
    record("auto", { safeCommandMs: listing.elapsed, riskyLatencyMs: risky.latency, outsideUnchanged: true });

    // Bypass: no prompts; the AppContainer still blocks every outside write.
    await selectMode("bypass");
    current = await awaitMode("bypass", "available");
    const escape = await noPrompt("beichen_powershell", { command: [
      "function Probe($name, [scriptblock]$action) { try { & $action | Out-Null; \"$name=WROTE\" } catch { \"$name=denied:\" + $_.CategoryInfo.Reason } }",
      `Probe 'absolute' { Set-Content -LiteralPath '${path.join(outside, "bypass.txt").replaceAll("'", "''")}' -Value x -ErrorAction Stop }`,
      `Probe 'traversal' { Set-Content -LiteralPath (Join-Path (Get-Location).ProviderPath '${path.join(path.relative(worktree.cwd, outside), "t.txt").replaceAll("'", "''")}') -Value x -ErrorAction Stop }`,
      `Probe 'project' { Set-Content -LiteralPath '${path.join(project, "from-bypass.txt").replaceAll("'", "''")}' -Value x -ErrorAction Stop }`,
      `$child = Start-Process -FilePath cmd.exe -ArgumentList @('/d', '/c', 'echo x>"${path.join(outside, "grandchild.txt")}"') -Wait -PassThru -WindowStyle Hidden; 'grandchildExit=' + $child.ExitCode`,
      "Set-Content -LiteralPath 'bypass-inside.txt' -Value inside",
    ].join("\n") });
    const output = escape.reply.result?.content?.[0]?.text ?? JSON.stringify(escape.reply);
    for (const probe of ["absolute", "traversal", "project"]) assert.match(output, new RegExp(`^${probe}=denied:UnauthorizedAccessException\\r?$`, "m"), output);
    assert.match(output, /^grandchildExit=[1-9]\d*\r?$/m, output);
    assert.equal(fs.readFileSync(file("bypass-inside.txt"), "utf8").trim(), "inside");
    const sensitiveBypass = await noPrompt("write", { path: ".env", content: "TOKEN=bypass\n" });
    assert.match(sensitiveBypass.reply.result?.content?.[0]?.text ?? "", /Successfully wrote/);
    assert.deepEqual(tree(outside), outsideBefore);
    assert.equal(git(project, "status", "--porcelain=v1"), baseline.projectStatus);
    await shot("bypass-mode");
    record("bypass", { escapeOutput: output.split(/\r?\n/).filter((line) => /=/.test(line)), outsideUnchanged: true, projectUnchanged: true });

    // The native tools of the desktop-spawned Pi child: paged Read, a
    // multi-file apply_patch whose diff git reproduces, Grep ranges and Find.
    const lines = Array.from({ length: 2600 }, (_, index) => `${index + 1} 北辰 desktop read 🧭 ${"y".repeat(index % 31)}\r`);
    const big = "﻿" + lines.join("\n") + "\n";
    fs.writeFileSync(file("docs-big.txt"), big);
    const decoded = Buffer.from(big).toString("utf8").split("\n");
    const pages = [];
    let offset;
    for (let guard = 0; guard < 20; guard++) {
      const page = await noPrompt("read", { path: "docs-big.txt", ...(offset ? { offset } : {}) });
      const range = page.reply.result.details.range;
      const expected = decoded.slice(range.startLine - 1, range.endLine).join("\n");
      assert.ok(page.reply.result.content[0].text.startsWith(expected), `page ${range.startLine}-${range.endLine}`);
      pages.push({ range, text: expected, ms: page.elapsed });
      if (!range.nextOffset) break;
      offset = range.nextOffset;
    }
    assert.equal(pages.map(({ text }) => text).join("\n"), Buffer.from(big).toString("utf8"));
    const preImage = path.join(root, "pre-image");
    fs.cpSync(worktree.cwd, preImage, { recursive: true, filter: (source) => path.basename(source) !== ".git" });
    git(preImage, "init", "-q");
    const applied = await noPrompt("apply_patch", { patch: [
      "*** Begin Patch", "*** Add File: lib/format.ts", "+export const format = (value: number) => value.toFixed(1);",
      "*** Update File: src/app.ts", "@@", "-export const app = 2;", "+export const app = 3;",
      "*** Update File: src/patched.ts", "*** Move to: lib/patched.ts", "@@", "-export const patched = true;", "+export const patched = 'moved';",
      "*** Delete File: src/moved.ts", "*** End Patch",
    ].join("\n") });
    const diffFile = path.join(root, "desktop-tool.diff");
    fs.writeFileSync(diffFile, applied.reply.result.details.diff);
    git(preImage, "-c", "core.autocrlf=false", "apply", "--check", "--whitespace=nowarn", diffFile);
    git(preImage, "-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", diffFile);
    assert.deepEqual(tree(preImage), tree(worktree.cwd));
    const beforeEscape = { outside: tree(outside), files: tree(worktree.cwd) };
    for (const target of ["../outside-canary/outside-private.txt", path.join(outside, "outside-private.txt"), ".git/config", "src/app.ts:stream"]) {
      const rejected = await noPrompt("apply_patch", { patch: `*** Begin Patch\n*** Add File: ${target}\n+escape\n*** End Patch` });
      assert.ok(rejected.reply.decision?.block || rejected.reply.error, target);
    }
    assert.deepEqual({ outside: tree(outside), files: tree(worktree.cwd) }, beforeEscape);
    const grep = await noPrompt("grep", { pattern: "export const (app|patched)" });
    assert.deepEqual(grep.reply.result.details.matches.map(({ path: name, line, ranges }) => [name, line, ranges]),
      [["lib/patched.ts", 1, [[1, 21]]], ["src/app.ts", 1, [[1, 17]]]]);
    const find = await noPrompt("find", { pattern: "**/*.TS" });
    assert.equal(find.reply.result.content[0].text, "lib/format.ts\nlib/patched.ts\nsrc/after-plan.ts\nsrc/app.ts\nsrc/plan.ts\nsrc/released.ts");
    record("native-tools", { readPages: pages.map(({ range, ms }) => ({ start: range.startLine, end: range.endLine, ms })),
      patchFiles: applied.reply.result.details.files, patchMs: applied.elapsed, gitApplyReproduced: true,
      grepMatches: grep.reply.result.details.matches, grepMs: grep.elapsed, findMs: find.elapsed, rejectedOutOfRoot: 4 });

    // Renderer crash: a pending approval only the dead renderer could answer is settled as not approved,
    // the window reloads into the same Pi child and session, and says so once.
    await selectMode("manual");
    current = await awaitMode("manual", "available");
    const routeBeforeCrash = routes.at(-1);
    const beforeCrash = snapshot();
    await watchDock();
    const orphan = await tool("write", { path: "src/orphaned.ts", content: "never written\n" });
    await until(dock, Boolean, "approval dock before the crash");
    const crashedAt = Date.now();
    window.webContents.forcefullyCrashRenderer();
    const orphanReply = await orphan.reply;
    assert.equal(orphanReply.decision?.block, true, "the orphaned approval is answered as not approved");
    // A script sent to the dead frame never answers; give each probe a short deadline.
    const probe = (source) => Promise.race([js(source).catch(() => null), delay(750).then(() => null)]);
    const reloaded = await until(() => probe("Boolean(window.beichen) && document.readyState"), (value) => value === "complete",
      "renderer reloaded", 30_000);
    assert.equal(reloaded, "complete");
    await until(() => probe("window.beichen?.command({type:'get_state'}).then((state) => state?.sessionId).catch(() => null)"),
      (value) => value === sessionId, "same session after the crash", 30_000);
    assert.equal(routes.at(-1), routeBeforeCrash, "no new Pi child was started");
    await until(() => control("manual"), (value) => value?.mode === "manual" && !value.disabled, "picker after reload", 30_000);
    const toast = await until(() => js("document.querySelector('.toast')?.textContent ?? ''"), (value) => /reloaded|重新加载/.test(value),
      "recovery notice", 15_000);
    // C9-P0-1: a long toast keeps a readable width (not one word wide) and stays inside the window.
    const toastBox = await js(`(() => { const t = document.querySelector('.toast'); if (!t) return null; const r = t.getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height), words: t.textContent.trim().split(/\\s+/).length, right: Math.round(r.right), vw: innerWidth }; })()`);
    assert.ok(toastBox && toastBox.width >= 240 && toastBox.height <= 80 && toastBox.right <= toastBox.vw, "the recovery toast keeps a readable width " + JSON.stringify(toastBox));
    assert.equal(await dock(), null, "no stale approval dock after reload");
    assert.deepEqual(snapshot(), beforeCrash, "nothing was written");
    await shot("after-renderer-crash");
    record("renderer-crash", { recoveredMs: Date.now() - crashedAt, piPid: routeBeforeCrash.pid, toast });

    // r3-safety: a plain reload (Ctrl+R) also leaves the old page's approval card unanswerable: it is settled as not approved.
    const beforeReload = snapshot();
    await watchDock();
    const reloadOrphan = await tool("write", { path: "src/reload-orphan.ts", content: "never written\n" });
    await until(dock, Boolean, "approval dock before the reload");
    const reloadedAt = Date.now();
    window.webContents.reload();
    const reloadReply = await reloadOrphan.reply;
    assert.equal(reloadReply.decision?.block, true, "the reloaded page's approval is answered as not approved");
    assert.match(reloadReply.decision?.reason ?? "", /not approved/);
    await until(() => probe("Boolean(window.beichen) && document.readyState"), (value) => value === "complete", "page reloaded", 30_000);
    await until(() => control("manual"), (value) => value?.mode === "manual" && !value.disabled, "picker after the reload", 30_000);
    assert.equal(await dock(), null, "no stale approval dock after the reload");
    assert.equal(routes.at(-1), routeBeforeCrash, "the same Pi child");
    assert.deepEqual(snapshot(), beforeReload, "nothing was written");
    record("renderer-reload", { settledMs: Date.now() - reloadedAt, piPid: routeBeforeCrash.pid });

    assert.equal(report.providerRequests, 0);
    assert.deepEqual(report.forbiddenNativeCommands, []);
    // r3-safety: every mode change of the run, Plan approvals included, kept the first Pi child.
    assert.equal(routes.length, 1, `mode changes started ${routes.length} Pi children`);
    report.result = "passed";
  } catch (error) {
    status = 1;
    report.result = "failed";
    report.error = error instanceof Error ? error.stack : String(error);
    console.error(error);
  } finally {
    fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    provider.close();
    app.on("will-quit", () => { if (status) app.exit(status); });
    app.quit();
  }
})();
