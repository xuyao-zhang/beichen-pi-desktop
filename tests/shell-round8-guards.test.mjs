import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

// B8-06: no window is opened once the app started to close (it would fail to start its engine and flash away).
test("window:new refuses to open a window while the app shuts down", () => {
  const main = read("electron", "main.cjs");
  const start = main.indexOf('ipcMain.handle("window:new"');
  assert.notEqual(start, -1);
  const body = main.slice(start, main.indexOf("});", start));
  const guard = body.indexOf("if (appShutdownStarted) return undefined;");
  assert.notEqual(guard, -1, "the handler checks appShutdownStarted");
  assert(guard < body.indexOf("createWindow("), "the check comes before the window is created");
});

// B8-01: "Switch to Obsidian/Paper" reads the resolved tone, so a light plugin or custom theme goes to the dark base.
test("the command-center theme toggle follows the resolved tone, not the stored theme id", () => {
  const app = read("src", "App.tsx");
  const line = app.split("\n").find((entry) => entry.includes("const toggleWorkbenchTone"));
  assert(line, "toggleWorkbenchTone exists");
  assert.match(line, /workbenchTone === "parchment" \? "codex" : "paper"/);
  assert.doesNotMatch(line, /DARK_THEMES/);
});

// B8-05: the star answers the keyboard (Enter and Space) and never leaves a rejected settings write unhandled.
test("the star is keyboard operable and swallows a failed 'seen' write", () => {
  const star = read("src", "shell", "ShellStar.tsx");
  assert.match(star, /onKeyDown=\{[^}]*"Enter"[^}]*" "[^}]*fly\(\)/);
  assert.match(star, /markStarSeen\(\)\)\.catch\(/);
  assert.match(star, /press Enter/);
});
