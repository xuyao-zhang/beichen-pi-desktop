"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "beichen-dock-qa-"));
app.setPath("userData", path.join(root, "profile")); fs.mkdirSync(path.join(root, "profile"));
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, label) { const end = Date.now() + 8000; let value;
  while (Date.now() < end) { value = await read(); if (accept(value)) return value; await delay(30); }
  throw new Error(label + ": " + JSON.stringify(value)); }
void (async () => {
  const { build } = await import("vite");
  const compiled = path.join(root, "renderer");
  await build({ root: path.join(__dirname, "fixtures", "workbench-dock"), configFile: false, base: "./", logLevel: "warn",
    esbuild: { jsx: "automatic" }, build: { outDir: compiled, emptyOutDir: true } });
  await app.whenReady();
  const win = new BrowserWindow({ show: true, width: 1000, height: 700, webPreferences: { backgroundThrottling: false } });
  const { webContents } = win;
  const errors = [];
  webContents.on("console-message", (event) => { if (event.level === "error") errors.push(event.message); });
  await win.loadFile(path.join(compiled, "index.html"));
  const js = (source) => webContents.executeJavaScript(source);
  await until(() => js("document.querySelectorAll('.dock-group').length"), (count) => count === 2, "supplied groups mounted");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  const bounds = await js("(() => { const e=document.querySelector('.dock-divider'); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}; })()");
  await js("window.__nativePointerMoves=0; window.addEventListener('pointermove',()=>window.__nativePointerMoves++,true)");
  win.focus(); webContents.focus();
  webContents.sendInputEvent({ type: "mouseMove", x: Math.round(bounds.x), y: Math.round(bounds.y) });
  await until(() => js("window.__nativePointerMoves"), (count) => count > 0, "native pointer input reached renderer");
  await js("document.querySelector('.dock-divider').focus()");
  for (let i = 0; i < 6; i++) { webContents.sendInputEvent({ type: "keyDown", keyCode: "RIGHT" }); webContents.sendInputEvent({ type: "keyUp", keyCode: "RIGHT" }); }
  await until(() => js("Number(document.querySelector('.dock-divider')?.getAttribute('aria-valuenow'))"), (ratio) => ratio > 55, "real pointer resized split");
  await js("Array.from(document.querySelectorAll('[role=tab]')).find((node)=>node.textContent==='Terminal').click()");
  await until(() => js("!document.querySelector('[data-dock-scroll=\"terminal-scroll\"]')?.closest('[role=tabpanel]').hidden"), Boolean, "terminal tab activated");
  const savedPaneState = await js("const pane=document.querySelector('[data-dock-scroll=\"terminal-scroll\"]'); document.querySelector('[data-dock-focus=\"terminal-focus\"]').focus(); pane.scrollTop=123; ({top:pane.scrollTop,max:pane.scrollHeight-pane.clientHeight,focus:document.activeElement.dataset.dockFocus})");
  assert.equal(savedPaneState.focus, "terminal-focus"); assert(savedPaneState.max >= 123, JSON.stringify(savedPaneState)); assert(Math.abs(savedPaneState.top - 123) < 1);
  await js("document.querySelector('[aria-label=\"Minimize Terminal\"]')?.click()");
  await until(() => js("document.querySelector('.dock-restore button')?.textContent"), (text) => text === "Reopen Terminal", "pane minimized");
  await js("document.querySelector('.dock-restore button').click()");
  await until(() => js("document.querySelector('[data-dock-scroll=\"terminal-scroll\"]')?.scrollTop"), (top) => top === savedPaneState.top, "exact pane scroll restored");
  assert.equal(await js("document.activeElement?.dataset.dockFocus"), "terminal-focus");
  await until(() => js("document.querySelector('[aria-label=\"Maximize Editor\"]')"), Boolean, "pane restored");
  await js("document.querySelector('[aria-label=\"Maximize Editor\"]').click()");
  await until(() => js("document.querySelectorAll('.dock-group').length"), (count) => count === 1, "maximize focuses actual group");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, gpu: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing,
    highPerformance: app.commandLine.hasSwitch("force-high-performance-gpu"), angle: app.commandLine.getSwitchValue("use-angle"),
    pointerLiveness: true, keyboardResize: true, minimizedAndReopened: true, maximized: true, tempProfile: root }));
})().catch((error) => { console.error(error.stack); process.exitCode = 1; }).finally(() => {
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (process.exitCode) app.exit(process.exitCode); });
  app.quit();
});
