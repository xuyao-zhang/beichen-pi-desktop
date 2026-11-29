import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (file) => fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("the preload sends every call through one wrapper that rejects the 'not available' marker in the renderer", () => {
  const preload = read("electron/preload.cjs");
  assert.equal((preload.match(/ipcRenderer\.invoke\(/g) ?? []).length, 1, "only the wrapper calls ipcRenderer.invoke");
  assert.match(preload, /const UNAVAILABLE = "__beichen_unavailable__"/);
  const quiet = read("electron/quiet-shutdown.cjs");
  assert.match(quiet, /const UNAVAILABLE = "__beichen_unavailable__"/, "the marker is the same on both sides");
});

test("the main process installs the quiet handler wrapper before it registers any handler", () => {
  const main = read("electron/main.cjs");
  const install = main.indexOf("installQuietShutdown(ipcMain");
  assert(install > 0);
  assert(install < main.indexOf("ipcMain.handle("), "the wrapper is installed first");
});

test("the Changes pane is offered only in the Code view, so Chat never asks for a workspace review", () => {
  const app = read("src/App.tsx");
  assert.match(app, /const reviewChangesAvailable = fullCode && /);
  assert.match(app, /const fullCode = workbench && config\?\.routeTier === "full"/);
});

test("the workbench task list answers an empty list once the app is closing", () => {
  const main = read("electron/main.cjs");
  const handler = main.slice(main.indexOf('ipcMain.handle("workbench:list-tasks"'));
  assert.match(handler.slice(0, 500), /if \(appShutdownStarted\) return \[\];/);
});

test("the task list hook stops asking once the window is closing", () => {
  assert.match(read("src/workbenchData.ts"), /addEventListener\("pagehide", stop\)/);
});
