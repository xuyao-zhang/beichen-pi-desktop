"use strict";

// Shared isolated harness for visual-system, keyboard and composer desktop checks.
// It boots the real production main process against a disposable profile, a
// temporary Pi agent directory and a seeded Pi JSONL session. The window is an
// offscreen GPU-composited BrowserWindow so every painted frame can be read.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const electron = require("electron");
const { app, BrowserWindow } = electron;

const productionMain = path.join(__dirname, "..", "..", "electron", "main.cjs");

function createRoot(prefix, envName) {
  const requested = process.env[envName];
  const root = requested ? fs.realpathSync.native(requested) : fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
  assert(path.basename(root).startsWith(prefix), "QA root must be a dedicated " + prefix + "* directory");
  assert(path.resolve(root).toLowerCase().startsWith(fs.realpathSync.native(os.tmpdir()).toLowerCase()), "QA root must live in TEMP");
  assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
  return root;
}

function assistant(timestamp, content, usage = 0) {
  return { role: "assistant", timestamp, content, api: "openai-completions", provider: "fixture", model: "visual",
    usage: { input: usage, output: usage, cacheRead: 0, cacheWrite: 0, totalTokens: usage * 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" };
}

/** A realistic coding turn: 30 reads, 10 greps, one test command and one edit. */
function toolTurn(native, start) {
  let clock = start;
  const calls = [];
  for (let index = 0; index < 30; index++) calls.push({ name: "read", arguments: { path: `src/module-${String(index).padStart(2, "0")}.ts` },
    result: `// module ${index}\nexport const value${index} = ${index};\n` });
  for (let index = 0; index < 10; index++) calls.push({ name: "grep", arguments: { pattern: `value${index}\\b`, path: "src" },
    result: `src/module-${String(index).padStart(2, "0")}.ts:2:export const value${index} = ${index};` });
  calls.push({ name: "bash", arguments: { command: "npm test -- --runInBand" }, result: "PASS tests/module.test.ts\nTests: 42 passed, 42 total" });
  calls.push({ name: "edit", arguments: { path: "src/module-00.ts", oldText: "= 0", newText: "= 1" }, result: "Edited src/module-00.ts" });
  const content = [{ type: "text", text: "I will inspect the modules, search for references, then run the tests." }];
  calls.forEach((call, index) => content.push({ type: "toolCall", id: `call-${index}`, name: call.name, arguments: call.arguments }));
  native.appendMessage(assistant(clock++, content, 120));
  calls.forEach((call, index) => native.appendMessage({ role: "toolResult", toolCallId: `call-${index}`, toolName: call.name,
    content: [{ type: "text", text: call.result }], isError: false, timestamp: clock++ }));
  native.appendMessage(assistant(clock++, [{ type: "text", text: "All **42 tests** pass. Changed `src/module-00.ts` (1 line)." }], 60));
  return { calls, clock };
}

const MARKDOWN = [
  "Here is the plan with measured results.",
  "",
  "| Step | Duration | Tokens |",
  "| --- | ---: | ---: |",
  "| Index | 1.24 s | 12,480 |",
  "| Review | 0.38 s | 3,072 |",
  "",
  "```ts",
  "export function sum(values: number[]): number {",
  "  // keep the reducer pure",
  "  return values.reduce((total, value) => total + value, 0);",
  "}",
  "```",
  "",
  "> Contrast and numerals are checked from computed styles.",
].join("\n");

/** A small Git project with one staged-free working change so the Changes view has real syntax-highlighted rows. */
function seedGitProject(cwd) {
  const git = (...args) => children.execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true,
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(cwd, ".git-test-config"), GIT_CONFIG_NOSYSTEM: "1" } });
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  const source = [
    "// Sum module used by the visual fixture",
    "export interface Totals { count: number; label: string }",
    "",
    "export function sum(values: number[]): number {",
    "  return values.reduce((total, value) => total + value, 0);",
    "}",
    "",
    "export const LIMIT = 42;",
    "export const NAME = \"north\";",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(cwd, "src", "sum.ts"), source);
  git("init", "-q", "-b", "main");
  git("-c", "user.name=Visual Fixture", "-c", "user.email=visual@example.invalid", "add", "-A");
  git("-c", "user.name=Visual Fixture", "-c", "user.email=visual@example.invalid", "commit", "-q", "-m", "Seed visual fixture");
  fs.writeFileSync(path.join(cwd, "src", "sum.ts"), source.replace("total + value, 0);", "total + value, 0) * 1;")
    .replace("LIMIT = 42", "LIMIT = 64").replace("\"north\"", "\"polaris\"") + "export const enabled = true; // flag\n");
}

async function seedSession({ cwd, sessionDir }) {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const native = SessionManager.create(cwd, sessionDir);
  native.appendModelChange("fixture", "visual");
  native.appendThinkingLevelChange("off");
  let clock = Date.now() - 60_000;
  native.appendMessage({ role: "user", timestamp: clock++, content: [{ type: "text", text: "Review the visual system and summarize it." }] });
  native.appendMessage(assistant(clock++, [{ type: "text", text: MARKDOWN }], 240));
  native.appendMessage({ role: "user", timestamp: clock++, content: [{ type: "text", text: "Now trace every module and run the tests." }] });
  const tools = toolTurn(native, clock);
  return { file: native.getSessionFile(), id: native.getSessionId(), tools };
}

function launchVisualWorkbench(options) {
  const { prefix, envName, locale = "en", theme, offscreen = true, sharedTexture = false, frameRate = 60, seed = seedSession, git = false, noModel = false } = options;
  const root = createRoot(prefix, envName);
  const dirs = {};
  for (const name of ["profile", "project", "agent", "session", "home", "appdata", "frames"]) {
    dirs[name] = path.join(root, name);
    fs.mkdirSync(dirs[name], { recursive: true });
  }
  const sessionDir = path.join(dirs.agent, "sessions", "fixture");
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(path.join(dirs.project, "src"), { recursive: true });
  app.setPath("userData", dirs.profile);
  app.setPath("sessionData", dirs.session);
  app.setPath("documents", dirs.project);
  app.setPath("home", dirs.home);
  app.setPath("appData", dirs.appdata);
  app.commandLine.appendSwitch("force_high_performance_gpu");
  app.commandLine.appendSwitch("use-angle", "d3d11");
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  process.env.PI_OFFLINE = "1";
  process.env.PI_CODING_AGENT_DIR = dirs.agent;
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  delete process.env.VITE_DEV_SERVER_URL;

  const report = { root, providerRequests: 0, forbiddenNativeWrites: [], rendererErrors: [], nativeWrites: [] };
  const canary = http.createServer((_request, response) => { report.providerRequests++; response.writeHead(500).end(); });

  let activePi;
  const spawn = children.spawn;
  children.spawn = function spawnWithOfflineFence(command, args, spawnOptions) {
    const child = spawn.call(this, command, args, spawnOptions);
    if (args?.includes("rpc") && path.resolve(String(spawnOptions?.cwd || "")).toLowerCase() === dirs.project.toLowerCase()) {
      activePi = child;
      const write = child.stdin.write;
      child.stdin.write = function guardNativeCommand(chunk, ...rest) {
        for (const line of String(chunk).trim().split("\n")) {
          if (!line) continue;
          const command = JSON.parse(line);
          report.nativeWrites.push(command.type);
          if (["prompt", "steer", "follow_up", "compact"].includes(command.type)) {
            report.forbiddenNativeWrites.push(command.type);
            report.lastForbidden = command;
            const error = new Error("Visual fixture never sends inference commands");
            if (options.onForbidden) { options.onForbidden(command); return true; }
            throw error;
          }
        }
        return write.call(this, chunk, ...rest);
      };
    }
    return child;
  };

  const frames = { log: [], listeners: new Set() };
  let productionWindow;
  function VisualWindow(windowOptions) {
    const webPreferences = { ...windowOptions.webPreferences, backgroundThrottling: false };
    if (offscreen) webPreferences.offscreen = sharedTexture ? { useSharedTexture: true } : true;
    const win = new BrowserWindow({ ...windowOptions, width: 1240, height: 780, show: false, webPreferences });
    productionWindow = productionWindow || win;
    win.show = () => {};
    if (offscreen) {
      win.webContents.setFrameRate(frameRate);
      win.webContents.on("paint", (event, dirty, image) => {
        let compositorMs = null;
        if (sharedTexture) {
          const texture = event.texture;
          if (!texture) return;
          try {
            if (texture.textureInfo.widgetType !== "frame") return;
            compositorMs = texture.textureInfo.timestamp / 1000;
          } finally { texture.release(); }
        }
        const entry = { at: performance.now(), compositorMs, dirty };
        frames.log.push(entry);
        if (frames.log.length > 4000) frames.log.splice(0, 2000);
        for (const listener of frames.listeners) listener(sharedTexture ? null : image, dirty, entry);
      });
    }
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") report.rendererErrors.push(event.message);
    });
    return win;
  }
  Object.setPrototypeOf(VisualWindow, BrowserWindow);

  async function boot() {
    await new Promise((resolve, reject) => canary.once("error", reject).listen(0, "127.0.0.1", resolve));
    // noModel: a profile where no model provider is connected at all (the first-run and "Choose model" screens).
    fs.writeFileSync(path.join(dirs.profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
      defaults: noModel ? { cwd: dirs.project, surface: "codex", profile: "codex", contextPolicy: "off" } :
        { cwd: dirs.project, surface: "codex", profile: "codex", provider: "fixture", modelId: "visual", thinkingLevel: "off",
          contextPolicy: "off" } }));
    if (!noModel) {
      fs.writeFileSync(path.join(dirs.agent, "models.json"), JSON.stringify({ providers: { fixture: {
        baseUrl: "http://127.0.0.1:" + canary.address().port + "/v1", api: "openai-completions", apiKey: "unused-fixture-key",
        models: [{ id: "visual", name: "Visual fixture", reasoning: false, input: ["text", "image"], contextWindow: 32768, maxTokens: 4096 }],
      } } }));
      fs.writeFileSync(path.join(dirs.agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "visual",
        defaultThinkingLevel: "off" }));
    }
    if (git) seedGitProject(dirs.project);
    const seeded = await seed({ cwd: dirs.project, sessionDir, dirs });
    process.argv.push("--capture-locale=" + locale);
    if (seeded.file) process.argv.push("--capture-session=" + seeded.file);
    if (theme) process.argv.push("--capture-theme=" + theme);
    const moduleLoad = Module._load;
    Module._load = function loadVisualWindow(name, parent, ...args) {
      if (name === "electron" && parent?.filename === productionMain) {
        return Object.create(electron, { BrowserWindow: { value: VisualWindow } });
      }
      return moduleLoad.call(this, name, parent, ...args);
    };
    try { require(productionMain); } finally { Module._load = moduleLoad; }
    await app.whenReady();
    const win = await until(() => productionWindow, Boolean, "production BrowserWindow");
    const web = win.webContents;
    const js = (source) => web.executeJavaScript(source);
    const page = (fn, ...args) => js("(" + String(fn) + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
    if (seeded.id) await until(() => js("window.beichen?.command({type:'get_state'})").catch(() => null), (state) => state?.sessionId === seeded.id,
      "isolated Pi reopened the seeded session");
    await until(() => js("Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "workbench rendered");
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing,
      canvas: app.getGPUFeatureStatus()["2d_canvas"], monitorHz: electron.screen.getPrimaryDisplay().displayFrequency,
      scaleFactor: electron.screen.getPrimaryDisplay().scaleFactor, offscreen, frameRate };
    const settle = () => js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30))))");
    const shot = async (name) => {
      await settle();
      const image = await web.capturePage(undefined, { stayHidden: true });
      const file = path.join(root, name + ".png");
      fs.writeFileSync(file, image.toPNG());
      return file;
    };
    const key = (keyCode, modifiers = []) => {
      web.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      const command = modifiers.some((modifier) => modifier === "control" || modifier === "meta");
      // Chromium activates buttons and submits forms on the Enter character, as a real keyboard delivers it.
      if (!command && (keyCode === "Return" || keyCode === "Enter")) web.sendInputEvent({ type: "char", keyCode: "\r", modifiers });
      else if (keyCode.length === 1 && !command) web.sendInputEvent({ type: "char", keyCode, modifiers });
      web.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    };
    const emit = (...events) => {
      assert(activePi?.stdout && activePi.exitCode === null, "native Pi child is running");
      activePi.stdout.emit("data", events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    };
    return { win, web, js, page, settle, shot, key, emit, seeded, gpu: report.gpu, activePi: () => activePi };
  }

  function finish(writeReport) {
    try { writeReport?.(); } finally {
      fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
      canary.close();
      app.quit();
    }
  }

  return { root, dirs, report, frames, boot, finish };
}

async function until(read, accepts, label, timeout = 15_000) {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) {
    try { value = await read(); } catch (error) { value = { error: String(error?.message || error) }; }
    if (accepts(value)) return value;
    await delay(30);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 600));
}

function percentile(values, fraction) {
  const sorted = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)].toFixed(3));
}

module.exports = { launchVisualWorkbench, seedSession, seedGitProject, toolTurn, assistant, until, percentile, delay };
