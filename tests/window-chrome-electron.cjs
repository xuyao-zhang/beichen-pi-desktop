"use strict";

// Window colours on a second launch (round 4, N-P1-15): the window is created in the colours the renderer reported
// last time, so Paper never opens dark. The profile is seeded as a launch after Paper was chosen: the settings file
// carries the window colour the main process saved (tests/settings-center-electron.cjs checks the saving). The colour
// the window has when its page starts to load, before any script has run, is the one it was created with.
//
// Isolated profile (BEICHEN_WINDOW_CHROME_QA, prefix beichen-window-chrome-qa-); no provider is contacted.
//
//   node_modules/electron/dist/electron.exe tests/window-chrome-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { launchVisualWorkbench, seedSession, until } = require("./fixtures/visual-workbench.cjs");

const PAPER_CANVAS = "#faf9f7";
const PAPER_CAPTION = "#5f5c56";

let profile;
const harness = launchVisualWorkbench({
  prefix: "beichen-window-chrome-qa-", envName: "BEICHEN_WINDOW_CHROME_QA", locale: "en", theme: "paper",
  // Runs after the fixture wrote its settings and before the production main process is loaded.
  seed: async (context) => {
    const seeded = await seedSession(context);
    profile = context.dirs.profile;
    const file = path.join(profile, "beichen-settings.json");
    const settings = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...settings, windowChrome: { color: PAPER_CANVAS, symbolColor: PAPER_CAPTION, height: 44 } }));
    return seeded;
  },
});
const { report } = harness;
const created = [];
// did-start-loading fires before the page runs any script, so the colour is still the one the window was created with.
app.on("browser-window-created", (_event, win) => win.webContents.once("did-start-loading", () => created.push(win.getBackgroundColor().toLowerCase())));
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

void (async () => {
  const s = await harness.boot();
  const { js, shot } = s;
  assert.equal(created[0], PAPER_CANVAS, `the window was created in Paper's canvas, not the dark default (${created.join(", ")})`);
  const canvas = await js("getComputedStyle(document.querySelector('.app-shell')).getPropertyValue('--wb-canvas').trim().toLowerCase()");
  assert.equal(canvas, PAPER_CANVAS, "the shell is in Paper");
  // The renderer reports the same colour again, so the saved value and the open window stay in step.
  const saved = await until(() => JSON.parse(fs.readFileSync(path.join(profile, "beichen-settings.json"), "utf8")).windowChrome,
    (chrome) => chrome?.color?.toLowerCase() === PAPER_CANVAS, "the saved window colour is Paper's canvas");
  assert.equal(BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(), PAPER_CANVAS, "the loaded window is still Paper's canvas");
  report.windowChrome = { createdWith: created[0], saved };
  report.screen = path.basename(await shot("paper-second-launch"));
  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  if (report.providerRequests) { failed = failed || new Error("provider requests were made"); report.passed = false; }
  console.log(JSON.stringify({ passed: report.passed, root: report.root, error: report.error?.split("\n")[0] }));
}));
