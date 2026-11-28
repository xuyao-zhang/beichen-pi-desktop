import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import { diagnosticsText, errorCopy, isChunkLoadError } from "../src/errorDiagnostics.ts";
import { DRAFT_RECOVERY_KEY, readRecoveredDraft, writeRecoveredDraft } from "../src/draftRecovery.ts";

const require = createRequire(import.meta.url);
const { attachRendererRecovery, createCrashLoopBreaker } = require("../electron/window-recovery.cjs");

function fakeWindow() {
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  win.destroyed = false;
  win.reloads = 0;
  win.closed = 0;
  win.isDestroyed = () => win.destroyed;
  win.close = () => { win.closed++; };
  win.webContents.isDestroyed = () => win.destroyed;
  win.webContents.reload = () => { win.reloads++; };
  return win;
}

test("a crashed renderer reloads, a clean exit does not, and a crash loop asks the user", async () => {
  let clock = 0;
  const events = [];
  const prompts = [];
  let answer = true;
  const win = fakeWindow();
  attachRendererRecovery(win, { now: () => clock, schedule: (callback) => callback(), limit: 3, windowMs: 60_000,
    log: (event, details) => events.push([event, details.reason]),
    confirmReload: async (_win, details) => { prompts.push(details.crashes); return answer; } });
  win.webContents.emit("render-process-gone", {}, { reason: "clean-exit", exitCode: 0 });
  assert.equal(win.reloads, 0);
  for (let index = 0; index < 3; index++) {
    clock += 1_000;
    win.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: -1 });
  }
  assert.equal(win.reloads, 3, "three crashes inside a minute reload automatically");
  clock += 1_000;
  win.webContents.emit("render-process-gone", {}, { reason: "oom" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(prompts, [4], "the fourth crash asks instead of looping");
  assert.equal(win.reloads, 4, "choosing Reload reloads and starts a fresh count");
  answer = false;
  for (let index = 0; index < 4; index++) win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(win.closed, 1, "choosing Close closes the window");
  win.emit("unresponsive");
  assert(events.some(([event]) => event === "renderer-unresponsive"));
  assert(events.some(([event, reason]) => event === "renderer-gone" && reason === "oom"));
});

test("crashes older than the window no longer count and a destroyed window is left alone", () => {
  let clock = 0;
  const breaker = createCrashLoopBreaker({ limit: 2, windowMs: 10_000, now: () => clock });
  assert.equal(breaker.record(), true);
  clock = 5_000;
  assert.equal(breaker.record(), true);
  clock = 20_000;
  assert.equal(breaker.record(), true, "old crashes expired");
  assert.equal(breaker.count, 1);
  const win = fakeWindow();
  attachRendererRecovery(win, { schedule: (callback) => callback() });
  win.destroyed = true;
  win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal(win.reloads, 0);
});

test("diagnostics name the failing surface without user content and detect failed lazy chunks", () => {
  const error = new TypeError("Cannot read properties of undefined (reading 'content')");
  const text = diagnosticsText({ scope: "inspector:files", error, componentStack: "\n    at Files\n    at Dock", at: new Date(0), userAgent: "Electron/44" });
  assert.match(text, /^Beichen Pi render failure\ntime: 1970-01-01T00:00:00.000Z\nsurface: inspector:files\nerror: TypeError: Cannot read/);
  assert.match(text, /component stack:\n {2}at Files\n {2}at Dock$/);
  assert.match(diagnosticsText({ scope: "x", error: "plain" }), /error: Error: plain/);
  assert.equal(diagnosticsText({ scope: "x", error: new Error("y".repeat(5000)) }).split("\n")[3].length < 2100, true, "long messages are cut");
  assert.equal(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: file:///dist/assets/x.js")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("x is undefined")), false);
});

test("fallback copy exists in both languages", () => {
  const zh = errorCopy("zh");
  const en = errorCopy("en");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.notEqual(zh[key], en[key], key);
    assert.match(zh[key], /[㐀-鿿]/, key);
  }
});

test("a recovered draft survives in session storage until it is sent or emptied", () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) };
  assert.equal(readRecoveredDraft(storage), undefined);
  writeRecoveredDraft(storage, "keep this unsent paragraph");
  assert.equal(store.get(DRAFT_RECOVERY_KEY), "keep this unsent paragraph");
  assert.equal(readRecoveredDraft(storage), "keep this unsent paragraph");
  writeRecoveredDraft(storage, "   ");
  assert.equal(readRecoveredDraft(storage), undefined, "an emptied composer clears the copy");
  writeRecoveredDraft(storage, "x".repeat(200_001));
  assert.equal(readRecoveredDraft(storage), undefined, "oversized drafts are not kept");
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  assert.equal(readRecoveredDraft(broken), undefined);
  assert.doesNotThrow(() => writeRecoveredDraft(broken, "text"));
});
