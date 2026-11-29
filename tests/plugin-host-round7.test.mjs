import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { createRequire } from "node:module";
import { chordOf } from "../src/plugins/pluginCommands.ts";
import { chordMatches } from "../src/keyboard/workbenchKeymap.ts";

const require = createRequire(import.meta.url);
const { installPluginHost } = require("../electron/plugins/desktop.cjs");

function host(overrides) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-plugin-r7-"));
  const record = { config: { cwd: root }, backend: { pluginKey: "stale" }, window: { isDestroyed: () => false } };
  const calls = { idle: 0, restart: 0 };
  const api = installPluginHost({
    ipcMain: { handle() {}, removeHandler() {} }, dialog: {}, shell: {}, userData: root, builtinRoot: path.join(root, "builtin"),
    appVersion: "1.0.0", windows: () => [record], recordForEvent: () => record, trusted: () => true, usesPlugins: () => true,
    idle: () => { calls.idle += 1; return overrides.idle(); },
    restart: () => { calls.restart += 1; return overrides.restart(); },
    syncMcpServers: undefined, safeStorage: undefined,
  });
  return { api, record, calls, root };
}

test("a busy run is polled slowly, not once a second, and settled() restarts at once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let busy = true;
  const { api, record, calls, root } = host({ idle: () => !busy, restart: async () => { record.backend.pluginKey = "now"; } });
  try {
    api.refresh();
    mock.timers.tick(30_000);
    assert.equal(calls.restart, 0);
    assert.ok(calls.idle <= 7, `idle polled ${calls.idle} times in 30 s`);
    busy = false;
    api.settled(record);
    mock.timers.tick(1);
    assert.equal(calls.restart, 1);
  } finally { api.dispose(); mock.timers.reset(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("a restart that keeps failing backs off and gives up", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const { api, calls, root } = host({ idle: () => true, restart: () => Promise.reject(new Error("no pi")) });
  try {
    api.refresh();
    for (let i = 0; i < 200; i += 1) { mock.timers.tick(1000); await Promise.resolve(); await Promise.resolve(); }
    assert.ok(calls.restart >= 2 && calls.restart <= 5, `restart tried ${calls.restart} times`);
  } finally { api.dispose(); mock.timers.reset(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("a plugin chord with Shift and a digit or punctuation fires on the shifted event", () => {
  const event = (key, code) => ({ type: "keydown", key, code, ctrlKey: true, metaKey: false, shiftKey: true, altKey: false });
  assert.ok(chordMatches(chordOf("ctrl+shift+1"), event("!", "Digit1")));
  assert.ok(chordMatches(chordOf("ctrl+shift+/"), event("?", "Slash")));
  assert.ok(chordMatches(chordOf("ctrl+shift+;"), event(":", "Semicolon")));
  assert.ok(chordMatches(chordOf("ctrl+shift+r"), event("R", "KeyR")));
});

test("the preload bridge forwards the options of install-folder and uninstall", () => {
  const Module = require("node:module");
  const invoked = [];
  const stub = { contextBridge: { exposeInMainWorld: (_name, api) => { stub.api = api; } },
    ipcRenderer: { invoke: (...args) => { invoked.push(args); return Promise.resolve(); }, on() {}, removeListener() {}, send() {} } };
  const original = Module._load;
  Module._load = function load(request, ...rest) { return request === "electron" ? stub : original.call(this, request, ...rest); };
  try { delete require.cache[require.resolve("../electron/preload.cjs")]; require("../electron/preload.cjs"); }
  finally { Module._load = original; }
  const plugins = Object.values(stub.api).find((value) => value && typeof value === "object" && typeof value.installFromFolder === "function");
  assert.ok(plugins, "plugins bridge exposed");
  plugins.installFromFolder({ confirmDowngrade: "TOKEN" });
  plugins.uninstall("kit", { keepData: true });
  assert.deepEqual(invoked.at(-2), ["plugins:install-folder", { confirmDowngrade: "TOKEN" }]);
  assert.deepEqual(invoked.at(-1), ["plugins:uninstall", "kit", { keepData: true }]);
});
