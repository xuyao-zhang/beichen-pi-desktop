"use strict";

// Production desktop acceptance for the single-instance lock.
//
//   BEICHEN_SINGLE_INSTANCE_QA=%TEMP%\beichen-single-instance-qa-<id> electron tests/single-instance-electron.cjs --require-RTX5080
//
// The first process runs the real app on a private profile. It then starts
// the same Electron binary again on that profile, as a second launch would:
// with a project folder, without arguments, with the same folder again and
// with arguments that must be refused. Each second launch must exit at once
// without opening a window of its own, and the running app must react.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_SINGLE_INSTANCE_QA || "");
assert.match(path.basename(root), /^beichen-single-instance-qa-/);
const secondary = process.env.BEICHEN_SINGLE_INSTANCE_ROLE === "second";
const profile = path.join(root, "app");
const project = path.join(root, "project");
const other = path.join(root, "other project");
const agent = path.join(root, "agent");
if (!secondary) {
  assert.equal(fs.readdirSync(root).length, 0, "use an empty temporary QA directory");
  for (const directory of [profile, project, other, agent, path.join(root, "chromium")]) fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, secondary ? "chromium-second" : "chromium"));
app.setPath("documents", project);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => {
  if (secondary) fs.writeFileSync(path.join(root, "second-launch-opened-a-window"), "x");
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

if (secondary) {
  // A second launch: the app must hand over and exit before it is ready.
  require("../electron/main.cjs");
  return;
}

const report = { root, providerRequests: 0, launches: [], steps: [] };
async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    try { value = await read(); } catch (error) { value = { error: error.message }; }
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 600));
}

function launch(args, cwd = root) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = children.spawn(process.execPath, [__filename, ...args], { cwd, windowsHide: true,
      env: { ...process.env, BEICHEN_SINGLE_INSTANCE_ROLE: "second", ELECTRON_ENABLE_LOGGING: "" }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const timer = setTimeout(() => child.kill(), 20_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const result = { args, code, ms: Date.now() - started, output: output.slice(-400) };
      report.launches.push(result);
      resolve(result);
    });
  });
}

const windowsWithCwd = () => Promise.all(BrowserWindow.getAllWindows().filter((item) => !item.isDestroyed()).map(async (item) => {
  try { return { id: item.webContents.id, cwd: (await item.webContents.executeJavaScript("window.beichen?.bootstrap().then((data) => data.config.cwd)", true)) ?? null }; }
  catch { return { id: item.webContents.id, cwd: null }; }
}));
const sameFolder = (a, b) => typeof a === "string" && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

void (async () => {
  const provider = http.createServer((_request, response) => { report.providerRequests++; response.writeHead(500).end(); });
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));
  report.close = () => provider.close();
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1", api: "openai-completions", apiKey: "fixture-not-sent",
    models: [{ id: "fixture-model", name: "Fixture", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1, defaults: { cwd: project,
    surface: "codex", profile: "codex", provider: "fixture", modelId: "fixture-model", contextPolicy: "off", permissionMode: "manual" } }));

  require("../electron/main.cjs");
  await app.whenReady();
  const first = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "first window");
  await until(() => first.webContents.executeJavaScript("window.beichen.command({type:'get_state'})", true), (value) => Boolean(value?.sessionId), "Pi ready");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  // A second launch with a folder (relative to its own directory) opens that folder here.
  const withFolder = await launch(["other project"]);
  assert.equal(withFolder.code, 0, withFolder.output);
  const opened = await until(windowsWithCwd, (list) => list.length === 2 && list.some((item) => sameFolder(item.cwd, other)), "window for the folder");
  report.steps.push({ name: "folder-opened", ms: withFolder.ms, windows: opened });

  // The same folder again focuses the existing window instead of opening a duplicate.
  const again = await launch([other]);
  assert.equal(again.code, 0);
  await delay(1500);
  assert.equal((await windowsWithCwd()).length, 2, "no duplicate window for an open folder");
  report.steps.push({ name: "same-folder-focused" });

  // No arguments: the running app comes to the front; nothing new opens.
  const bare = await launch([]);
  assert.equal(bare.code, 0);
  // Arguments that are not folders are refused: a device path, a file, a missing folder and a fork without a session.
  const refused = await launch(["\\\\.\\pipe\\beichen-qa", path.join(profile, "beichen-settings.json"), path.join(root, "missing"), profile]);
  assert.equal(refused.code, 0);
  await delay(1500);
  assert.equal((await windowsWithCwd()).length, 2, "nothing opens for refused arguments or a bare launch");
  report.steps.push({ name: "refused-arguments" });

  for (const result of report.launches) assert.ok(result.ms < 15_000, `second launch exited in ${result.ms} ms`);
  assert.equal(fs.existsSync(path.join(root, "second-launch-opened-a-window")), false, "a second launch never opens its own window");
  assert.equal(report.providerRequests, 0);
  report.ok = true;
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(() => {
  report.close?.();
  const { close, ...rest } = report;
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(rest, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | "), steps: report.steps.map(({ name }) => name),
    launches: report.launches.map(({ code, ms }) => ({ code, ms })) }));
  app.exit(report.ok ? 0 : 1);
});
