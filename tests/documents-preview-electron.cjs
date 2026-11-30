"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createPackage } = require("@electron/asar");
const { makePdf } = require("./fixtures/pdf-document.cjs");
const { DocumentService } = require("../electron/documents/document-service.cjs");
const { registerDocumentIpc } = require("../electron/documents/ipc.cjs");
const { pickExpression } = require("./helpers/kit-select.cjs");

const repo = path.join(__dirname, "..");
const fixture = path.join(__dirname, "fixtures", "documents-preview");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-documents-electron-"));
const cwd = path.join(root, "workspace");
const userData = path.join(root, "user");
const sessionData = path.join(root, "session");
const output = path.join(root, "viewer");
for (const directory of [cwd, userData, sessionData]) fs.mkdirSync(directory);
app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");

let owner;
let dispose;
let canary;

async function until(check, label) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(35);
  }
  const status = await owner.webContents.executeJavaScript("document.body.innerText");
  throw new Error(label + "\n" + status);
}

async function run() {
  let externalRequests = 0;
  canary = http.createServer((_request, response) => { externalRequests++; response.end("unexpected"); });
  await new Promise((resolve, reject) => canary.once("error", reject).listen(0, "127.0.0.1", resolve));
  const original = makePdf("http://127.0.0.1:" + canary.address().port + "/unused-pdf-action");
  const file = path.join(cwd, "fixture.pdf");
  fs.writeFileSync(file, original);
  const { build } = await import("vite");
  const csp = fs.readFileSync(path.join(repo, "index.html"), "utf8").match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
  await build({ root: repo, configFile: path.join(repo, "vite.config.ts"), logLevel: "error",
    plugins: [{ name: "apply-app-csp", transformIndexHtml: (html) => html.replace("DOCUMENT_FIXTURE_POLICY", csp) }],
    build: { outDir: output, sourcemap: false, rollupOptions: { input: path.join(fixture, "index.html") } },
  });
  const archive = path.join(root, "viewer.asar");
  await createPackage(output, archive);
  owner = new BrowserWindow({ show: false, width: 820, height: 620, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    preload: path.join(fixture, "preload.cjs"),
  } });
  const record = { window: owner, config: { cwd, surface: "codex", routeTier: "full" } };
  const calls = new Map();
  dispose = registerDocumentIpc({
    ipcMain: {
      handle: (name, listener) => ipcMain.handle(name, (...args) => {
        calls.set(name, (calls.get(name) ?? 0) + 1);
        return listener(...args);
      }),
      removeHandler: (name) => ipcMain.removeHandler(name),
    },
    recordForEvent: (event) => event.sender === owner.webContents ? record : undefined,
    createService: () => new DocumentService(),
  });
  const workerErrors = [];
  owner.webContents.on("console-message", ({ level, message }) => { if (level === "error") workerErrors.push(message); });
  let deniedRequests = 0;
  owner.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => {
    deniedRequests++;
    callback({ cancel: true });
  });
  await owner.loadFile(path.join(archive, "tests", "fixtures", "documents-preview", "index.html"));
  const js = (code) => owner.webContents.executeJavaScript(code);
  const click = (label) => js(`Array.from(document.querySelectorAll("button")).find((item) => item.textContent.trim() === ${JSON.stringify(label)}).click()`);
  assert.equal(await js("typeof process + ',' + typeof require"), "undefined,undefined");
  await until(() => js("document.querySelector('.wb-document-evidence')?.textContent.includes('Café')"), "Native PDF text evidence");
  assert.equal(calls.get("documents:pdf-source") ?? 0, 0);

  const info = await app.getGPUInfo("complete");
  const features = app.getGPUFeatureStatus();
  const gpu = info.auxAttributes.glRenderer;
  const required = process.env.BEICHEN_EXPECT_DOCUMENT_GPU;
  if (required) {
    assert(gpu.includes(required), gpu);
    assert(info.gpuDevice.some((device) => device.active && device.vendorId === 0x10de));
    assert.match(features["2d_canvas"], /^enabled/);
    assert.match(features.gpu_compositing, /^enabled/);
  }
  const raster = (zoom) => until(() => js(`(() => {
    const canvas = document.querySelector(".wb-document-canvas canvas:not([hidden])");
    if (!canvas || canvas.width !== Math.ceil(200 * ${zoom} * devicePixelRatio)) return null;
    const context = canvas.getContext("2d");
    const color = Array.from(context.getImageData(Math.ceil(25 * ${zoom} * devicePixelRatio),
      Math.ceil(133 * ${zoom} * devicePixelRatio), 1, 1).data);
    const ink = context.getImageData(0, Math.floor(53 * ${zoom} * devicePixelRatio),
      Math.ceil(60 * ${zoom} * devicePixelRatio), Math.ceil(23 * ${zoom} * devicePixelRatio)).data;
    let glyphPixels = 0;
    for (let index = 0; index < ink.length; index += 4) {
      if (ink[index] < 80 && ink[index + 1] < 80 && ink[index + 2] < 80 && ink[index + 3] === 255) glyphPixels++;
    }
    return { width: canvas.width, height: canvas.height, color, glyphPixels };
  })()`), "Rendered PDF page at zoom " + zoom);
  await click("Page preview");
  const first = await raster(1);
  assert(first.color[2] > first.color[1] && first.color[1] > first.color[0] && first.color[3] === 255, JSON.stringify(first));
  assert(first.glyphPixels > 10, JSON.stringify(first));
  assert.equal(calls.get("documents:pdf-source"), 1);
  await until(() => js(pickExpression(".wb-document-pdf-controls .wb-select", "1.5")), "choose zoom 150%");
  const expanded = await raster(1.5);
  assert.deepEqual(expanded.color, first.color);
  assert(expanded.glyphPixels > first.glyphPixels);
  assert.equal(calls.get("documents:pdf-source"), 2);
  await click("Text and coordinates");
  await js("document.querySelector('[aria-label=\"Next page\"]').click()");
  await until(() => js("document.querySelector('.wb-document-evidence')?.textContent.includes('中文')"), "Native rotated PDF page evidence");

  const drop = (name, originalBytes) => js(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(originalBytes.toString("base64"))}), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: "application/pdf" }));
    document.querySelector(".wb-document-preview").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  })()`);
  await drop("selected.pdf", original);
  await until(() => js("document.querySelector('.wb-document-location strong')?.textContent === 'selected.pdf'"), "Dropped attachment");
  await click("Page preview");
  const attached = await raster(1);
  assert.deepEqual(attached, first);
  await drop("wide.pdf", makePdf(undefined, { firstPageWidth: 9_000 }));
  await until(() => js("document.querySelector('.wb-document-location strong')?.textContent === 'wide.pdf'"), "Wide PDF attachment preview guard");
  await click("Page preview");
  await until(() => js("document.querySelector('.wb-document-canvas [role=alert]')?.textContent.includes('rendering limit')"), "Raster refuses oversized output");
  assert.equal(await js("document.querySelector('.wb-document-canvas canvas').width"), 0);
  assert.equal(calls.get("documents:attachment"), 2);
  assert.equal(calls.get("documents:pdf-source"), 2);
  assert.equal(externalRequests, 0);
  assert.equal(deniedRequests, 0);
  assert.deepEqual(workerErrors, []);
  assert.deepEqual(fs.readFileSync(file), original);
  console.log(JSON.stringify({ gpu, canvas: features["2d_canvas"], compositing: features.gpu_compositing,
    nativeRasters: [first, expanded, attached], externalRequests, root }));
}

app.whenReady().then(run).then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  try {
    await dispose?.();
    if (owner && !owner.isDestroyed()) owner.destroy();
    if (canary) await new Promise((resolve) => canary.close(resolve));
  } finally {
    app.exit(code);
  }
});
