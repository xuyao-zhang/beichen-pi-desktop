"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const http = require("node:http");
const { app, BrowserWindow, ipcMain } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");
const { createDevServerDiscovery } = require("../electron/browser-discovery/service.cjs");
const { registerDevServerDiscoveryIpc } = require("../electron/browser-discovery/ipc.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_DEV_DISCOVERY_QA);
assert.equal(fs.readdirSync(root).length, 0, "use an empty QA directory");
const profile = path.join(root, "app");
const sessionData = path.join(root, "graphics");
const project = path.join(root, "project");
for (const folder of [profile, sessionData, project]) fs.mkdirSync(folder);
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
const fixture = path.join(__dirname, "fixtures", "browser-discovery");
const output = path.join(root, "renderer");
const report = { ownedProbes: 0, otherPortRequests: 0 };
let win;
let discoveryIpc;
const owned = http.createServer((request, response) => {
  assert.equal(request.method, "HEAD");
  assert.equal(request.url, "/");
  assert.equal(request.headers.cookie, undefined);
  report.ownedProbes++;
  response.writeHead(204).end();
});
const other = http.createServer((_request, response) => { report.otherPortRequests++; response.end(); });

async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

async function until(read, match, label) {
  const deadline = Date.now() + 8000;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (match(last)) return last;
    await delay(25);
  }
  throw new Error(label + " " + JSON.stringify(last));
}

void (async () => {
  const { build } = await import("vite");
  await build({ root: fixture, configFile: false, base: "./", logLevel: "warn",
    esbuild: { jsx: "automatic" }, build: { outDir: output, emptyOutDir: false } });
  const [origin, foreignOrigin] = await Promise.all([listen(owned), listen(other)]);
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({
    scripts: { preview: "vite preview --host 127.0.0.1 --port " + new URL(foreignOrigin).port },
  }));
  await app.whenReady();
  win = new BrowserWindow({ show: false, width: 640, height: 450, webPreferences: {
    preload: path.join(fixture, "preload.cjs"), sandbox: true, contextIsolation: true, backgroundThrottling: false,
    offscreen: { useSharedTexture: true },
  } });
  const scope = { root: project, sessionId: "preview-picker-native-fixture" };
  const ownedRecord = { ...scope, origin, pid: process.pid, startedAt: Date.now() };
  const record = { config: { cwd: project, surface: "codex", routeTier: "full" }, window: win, backend: {} };
  discoveryIpc = registerDevServerDiscoveryIpc({
    ipcMain, recordForEvent: (event) => event.sender === win.webContents ? record : undefined,
    scopeForRecord: () => scope, scopeGenerationForRecord: () => 1,
    service: createDevServerDiscovery({
      listOwnedListeners: () => [ownedRecord],
      assertOwnedListener: (target) => owned.listening && target.pid === process.pid && target.startedAt === ownedRecord.startedAt,
    }),
  });
  let texture;
  win.webContents.on("paint", (event) => {
    const shared = event.texture;
    if (!shared) return;
    try { if (shared.textureInfo.widgetType === "frame") texture = shared.textureInfo.pixelFormat; }
    finally { shared.release(); }
  });
  await win.loadFile(path.join(output, "index.html"));
  const js = (source) => win.webContents.executeJavaScript(source);
  await until(() => texture, Boolean, "actual GPU compositor output");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, texture };
  await until(() => js("document.querySelector('.wb-dev-server-picker button')?.textContent"), (value) => value === "Find local servers",
    "real candidate controls loaded");
  assert.equal(report.ownedProbes, 0);
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  win.webContents.focus();
  const enter = async () => {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
    await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  };
  assert.equal(await js("document.querySelector('.wb-dev-server-picker button').focus(); document.activeElement.tagName"), "BUTTON");
  await enter();
  const { states } = await until(() => js("({states: Array.from(document.querySelectorAll('.wb-dev-server-picker li')).map((li)=>li.textContent), pane:document.querySelector('.wb-dev-server-picker').textContent})"),
    (value) => value.states.length === 2, "verified and declared candidates");
  assert(states[0].includes(origin) && states[0].includes("HTTP 204"));
  assert(states[1].includes(foreignOrigin) && states[1].includes("Declared in package.json"));
  await js("document.querySelector('.wb-dev-server-picker li button').focus()");
  await enter();
  await until(() => js("document.querySelector('input[type=url]').value"), (value) => value === origin + "/", "address transferred without opening preview");
  assert.equal(report.ownedProbes, 1);
  assert.equal(report.otherPortRequests, 0);
  assert.equal(win.webContents.getURL(), pathToFileURL(path.join(output, "index.html")).href);
  win.webContents.debugger.detach();
  report.addressTransferred = true;
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(() => {
  discoveryIpc?.dispose();
  if (win && !win.isDestroyed()) {
    win.webContents.stopPainting();
    win.destroy();
  }
  for (const server of [owned, other]) server.close();
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
