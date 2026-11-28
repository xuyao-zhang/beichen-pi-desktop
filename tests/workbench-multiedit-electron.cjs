"use strict";

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_MULTIEDIT_APP_QA);
assert(!fs.readdirSync(root).length, "use an empty temporary profile");
const project = path.join(root, "project");
const profile = path.join(root, "app");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
for (const dir of [project, profile, agent, sessionData]) fs.mkdirSync(dir);
app.setPath("documents", project);
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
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

const probe = path.join(root, "active-tools.ts");
fs.writeFileSync(probe, [
  "import { writeFileSync } from 'node:fs';",
  "import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';",
  "export default function (pi: ExtensionAPI) {",
  "  pi.on('session_start', () => {",
  "    writeFileSync(process.env.BEICHEN_QA_ACTIVE_TOOLS!, JSON.stringify(pi.getActiveTools()));",
  "  });",
  "}",
].join("\n"));

const routes = [];
const forbidden = [];
const report = { providerRequests: 0, routes, forbidden };
const listener = http.createServer((_request, response) => {
  report.providerRequests++;
  response.writeHead(500).end();
});
const spawn = children.spawn;
children.spawn = function spawnWithNativeInspection(command, args, options) {
  if (!args?.includes("rpc") || options?.cwd !== project) return spawn.call(this, command, args, options);
  const tools = args.indexOf("--tools");
  const route = { allowed: tools >= 0 ? args[tools + 1].split(",") : [], noTools: args.includes("--no-tools"),
    nativeOutput: path.join(root, "route-" + routes.length + ".json") };
  routes.push(route);
  const child = spawn.call(this, command, [...args, "--extension", probe], {
    ...options, env: { ...options.env, BEICHEN_QA_ACTIVE_TOOLS: route.nativeOutput },
  });
  const write = child.stdin.write;
  child.stdin.write = function withoutModelCommands(chunk, ...other) {
    const { type } = JSON.parse(String(chunk));
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      forbidden.push(type);
      throw new Error("MultiEdit route fixture cannot access inference");
    }
    return write.call(this, chunk, ...other);
  };
  return child;
};

const wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration));
async function until(read, test, description) {
  const untilTime = Date.now() + 12_000;
  let last;
  while (Date.now() < untilTime) {
    last = await read();
    if (test(last)) return last;
    await wait(28);
  }
  throw new Error(description + " " + JSON.stringify(last));
}

void (async () => {
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project,
    surface: "codex", profile: "codex", provider: "fixture", modelId: "fixture-model", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + listener.address().port + "/v1", api: "openai-completions", apiKey: "fixture",
    models: [{ id: "fixture-model", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "a real production app window");
  const js = (input) => window.webContents.executeJavaScript(input);
  const state = () => js("window.beichen?.command({type:'get_state'})");
  await until(state, (value) => Boolean(value?.sessionId), "real Pi foreground RPC is ready");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;

  const native = (index) => until(() => {
    const route = routes[index];
    if (!route || !fs.existsSync(route.nativeOutput)) return undefined;
    try { return JSON.parse(fs.readFileSync(route.nativeOutput, "utf8")); }
    catch { return undefined; }
  }, Array.isArray, "actual Pi extension active tool report for route " + index);
  routes[0].surface = "Code full";
  routes[0].active = await native(0);
  assert(routes[0].allowed.includes("multi_edit"));
  assert(routes[0].active.includes("multi_edit") && routes[0].active.includes("apply_patch"));

  for (const [surface, patch] of [["Code light", { surface: "codex", routeTier: "light" }],
    ["Chat", { surface: "chatgpt", routeTier: "full" }]]) {
    const index = routes.length;
    await js("window.beichen.restartBackend(" + JSON.stringify(patch) + ")");
    await until(state, (value) => Boolean(value?.sessionId), "real backend started for " + surface);
    const active = await native(index);
    routes[index].surface = surface;
    routes[index].active = active;
    assert(routes[index].noTools && !routes[index].allowed.includes("multi_edit") && !active.includes("multi_edit"));
  }

  assert.deepEqual(forbidden, []);
  assert.equal(report.providerRequests, 0);
  report.ok = true;
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(() => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  listener.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
