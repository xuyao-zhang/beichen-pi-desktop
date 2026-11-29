import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { matchShortcuts as match } from "../src/keyboard/workbenchKeymap.ts";
import { effectiveShortcuts, WORKBENCH_SHORTCUTS } from "../src/keyboard/keymapTable.ts";
import { appearanceAttributes } from "../src/settings/preferences.ts";
import { DEFAULT_PREFERENCES } from "../src/settings/preferences.ts";

const require = createRequire(import.meta.url);
const { trackWindowState } = require("../electron/app/window-state.cjs");
const ev = (key, code, extra = {}) => ({ type: "keydown", key, code, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...extra });

test("B-05: Ctrl and + (Ctrl+Shift+=) zooms in, Ctrl+= and the numpad still do", () => {
  assert.deepEqual(match(ev("+", "Equal", { shiftKey: true }), WORKBENCH_SHORTCUTS), ["zoom-in"]);
  assert.deepEqual(match(ev("=", "Equal"), WORKBENCH_SHORTCUTS), ["zoom-in"]);
  assert.deepEqual(match(ev("+", "NumpadAdd"), WORKBENCH_SHORTCUTS), ["zoom-in"]);
});

test("B-09: an override recorded with only a code can never take Esc, Enter or Ctrl+C", () => {
  const keymap = effectiveShortcuts({ find: { code: "Escape" }, "side-chat": { code: "Enter" }, settings: { code: "KeyC", mod: true } });
  assert.deepEqual(match({ type: "keydown", key: "Escape", code: "Escape", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }, keymap).sort(), ["restore-layout", "stop"].sort());
  assert.deepEqual(match(ev("c", "KeyC"), keymap), []);
  assert.ok(!match(ev("Enter", "Enter", { ctrlKey: false }), keymap).includes("side-chat"));
});

test("B-02: a dark builder theme resolves to the dark tone", () => {
  const custom = { id: "custom:night", label: "Night", mode: "dark", tokens: { "--wb-canvas": "#1c1c1b" } };
  const prefs = { ...DEFAULT_PREFERENCES, "appearance.theme": "custom:night", "appearance.customThemes": [custom] };
  assert.equal(appearanceAttributes(prefs, false, false)["data-theme-dark"], "true");
  const light = { ...custom, mode: "light" };
  assert.equal(appearanceAttributes({ ...prefs, "appearance.customThemes": [light] }, false, false)["data-theme-dark"], "false");
});

test("B-04: a failing window-state save never throws, and is not retried on every resize tick", async () => {
  const handlers = new Map();
  const win = { isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false, getNormalBounds: () => ({ x: 1, y: 2, width: 3, height: 4 }),
    isMaximized: () => false, on: (name, fn) => handlers.set(name, fn) };
  let calls = 0, clock = 1000;
  trackWindowState(win, () => { calls++; throw Object.assign(new Error("rename"), { code: "EPERM" }); }, { now: () => clock, backoffMs: 30_000 });
  handlers.get("resize")();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(calls, 1);
  handlers.get("resize")();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(calls, 1, "inside the backoff the save is skipped");
  assert.doesNotThrow(() => handlers.get("close")(), "the close handler swallows a failed save");
  assert.equal(calls, 2, "closing still tries once");
  clock += 31_000;
  handlers.get("resize")();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(calls, 3);
});
