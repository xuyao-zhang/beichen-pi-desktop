"use strict";

// Settings center desktop acceptance (round 4, spec §5).
//
// Boots the production main process with an isolated profile (BEICHEN_SETTINGS_CENTER_QA, prefix
// beichen-settings-center-qa-, read as process.env.BEICHEN_SETTINGS_CENTER_QA by the fixture), a temporary Pi agent directory and a seeded session. No inference command reaches
// Pi; a loopback canary counts provider requests (expected 0). It checks, through the keyboard and the UI:
//   - Ctrl+, opens Settings; Esc closes it;
//   - searching "font" lists the interface font and Enter jumps to and highlights its row;
//   - interface size and accent reach .app-shell (--wb-font-size-ui, --wb-accent);
//   - remapping the command center to Ctrl+Shift+J: the new chord opens it and Ctrl+K no longer does;
//   - switching the language;
//   - every page renders in Obsidian and Paper with text contrast >= 4.5:1, with a screenshot of each.
//
//   node_modules/electron/dist/electron.exe tests/settings-center-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay } = require("./fixtures/visual-workbench.cjs");
const { contrastAudit } = require("./fixtures/visual-audit.cjs");

const harness = launchVisualWorkbench({ prefix: "beichen-settings-center-qa-", envName: "BEICHEN_SETTINGS_CENTER_QA", locale: "en" });
const { report } = harness;
report.steps = [];
report.screens = {};
report.contrast = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const PAGES = ["general", "appearance", "layout", "models", "agent", "keyboard", "about"];

void (async () => {
  const s = await harness.boot();
  const { js, page, shot, web } = s;
  const step = (name, detail) => report.steps.push(detail === undefined ? name : { name, detail });
  const typeText = async (text) => { for (const character of text) web.sendInputEvent({ type: "char", keyCode: character }); await s.settle(); };
  const settingsOpen = () => js("Boolean(document.querySelector('.wb-settings[role=dialog]'))");
  const shellVar = (name) => js(`getComputedStyle(document.querySelector('.app-shell')).getPropertyValue(${JSON.stringify(name)}).trim()`);
  const goPage = async (id) => {
    assert(await js(`(() => { const row = document.querySelector('.wb-settings-nav-row[data-page=${id}]'); if (!row) return false; row.click(); return true; })()`), "nav " + id);
    await until(() => js(`document.querySelector('.wb-settings')?.dataset.page === ${JSON.stringify(id)} && !document.querySelector('.wb-settings-column [role=status].wb-settings-empty')`), Boolean, "page " + id);
    await s.settle();
  };
  const commandCenterOpen = () => js("Boolean(document.querySelector('dialog[open].wb-command-center'))");

  // 1. Ctrl+, opens Settings with focus inside it.
  await s.settle();
  s.key(",", ["control"]);
  await until(settingsOpen, Boolean, "Ctrl+, opens Settings");
  await until(() => js("document.activeElement?.closest('.wb-settings') !== null"), Boolean, "focus moves into Settings");
  const layer = await js(`(() => { const layer = document.querySelector('.wb-settings-layer').getBoundingClientRect();
    const bar = document.querySelector('.shell-titlebar, .titlebar')?.getBoundingClientRect(); return { top: layer.top, bar: bar?.bottom ?? 0, width: layer.width, nav: document.querySelector('.wb-settings-nav').getBoundingClientRect().width }; })()`);
  report.layer = layer;
  assert(layer.bar > 20 && Math.abs(layer.top - layer.bar) <= 1, "the overlay starts under the title bar");
  assert.equal(Math.round(layer.nav), 220, "220 px navigation column");
  step("open with Ctrl+,", layer);

  // 2. Search "font", Enter jumps to the interface font row and highlights it.
  await js("document.querySelector('.wb-settings-search input').focus()");
  await typeText("font");
  const results = await until(() => js("[...document.querySelectorAll('.wb-settings-result')].map((node) => node.dataset.result)"),
    (ids) => ids.includes("appearance.uiFont"), "search lists the interface font");
  report.searchResults = results;
  s.key("Return");
  await until(() => js("document.querySelector('.wb-settings')?.dataset.page"), (value) => value === "appearance", "Enter opens Appearance");
  await until(() => js("Boolean(document.querySelector('[data-setting=\"appearance.uiFont\"].is-highlighted'))"), Boolean, "the row is highlighted");
  const inView = await js(`(() => { const row = document.querySelector('[data-setting="appearance.uiFont"]').getBoundingClientRect(); return row.top >= 0 && row.bottom <= innerHeight; })()`);
  assert(inView, "the row is scrolled into view");
  await shot("search-jump");
  step("search and jump", results);

  // 3. Interface size and accent reach the shell.
  assert.equal(await shellVar("--wb-font-size-ui"), "13px");
  await js("document.querySelector('[data-setting=\"appearance.uiFontSize\"] input[type=range]').focus()");
  s.key("Right");
  s.key("Right");
  await until(() => shellVar("--wb-font-size-ui"), (value) => value === "15px", "interface size 15 px on .app-shell");
  assert.equal(await shellVar("--wb-font-size-body"), "16px");
  assert(await js("(() => { const node = [...document.querySelectorAll('[data-setting=\"appearance.accent\"] [role=radio]')].find((item) => item.getAttribute('aria-label') === 'Teal'); node?.click(); return Boolean(node); })()"), "Teal swatch");
  await until(() => shellVar("--wb-accent"), (value) => value.toLowerCase() === "#2b8a7e", "accent on .app-shell");
  report.appearance = { size: await shellVar("--wb-font-size-ui"), accent: await shellVar("--wb-accent"), accentText: await shellVar("--wb-accent-text") };
  await shot("appearance-changed");
  step("interface size and accent", report.appearance);
  // Back to the defaults for the contrast pass.
  await js("[...document.querySelectorAll('[data-setting=\"appearance.accent\"] [role=radio]')][0].click()");
  await js("document.querySelector('[data-setting=\"appearance.uiFontSize\"] input[type=range]').focus()");
  s.key("Left");
  s.key("Left");
  await until(() => shellVar("--wb-font-size-ui"), (value) => value === "13px", "interface size back to 13 px");

  // 4. Remap the command center to Ctrl+Shift+J.
  await goPage("keyboard");
  await js("document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] button.wb-shortcut-chord').click()");
  await until(() => js("Boolean(document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] .wb-shortcut-chord.is-recording'))"), Boolean, "recording");
  // A protected key is refused and recording continues.
  s.key("C", ["control"]);
  await until(() => js("document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] [role=alert]')?.textContent || ''"), (text) => /protected/.test(text), "Ctrl+C refused");
  s.key("J", ["control", "shift"]);
  await until(() => js("Boolean(document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] .wb-shortcut-capture'))"), Boolean, "chord captured");
  await shot("keyboard-captured");
  await js("document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] .wb-shortcut-capture-actions button').click()");
  const stored = await until(() => js("JSON.parse(localStorage.getItem('beichen-preferences-v2') || '{}')['keyboard.overrides']"),
    (value) => value?.["command-center"]?.code === "KeyJ", "override stored as a chord");
  report.override = stored;
  assert.deepEqual(stored["command-center"], { key: "j", code: "KeyJ", mod: true, shift: true });
  // Esc inside the recorder would cancel; outside it closes Settings.
  s.key("Escape");
  await until(async () => !(await settingsOpen()), Boolean, "Esc closes Settings");
  await s.settle();
  s.key("K", ["control"]);
  await delay(500);
  assert.equal(await commandCenterOpen(), false, "Ctrl+K no longer opens the command center");
  s.key("J", ["control", "shift"]);
  await until(commandCenterOpen, Boolean, "Ctrl+Shift+J opens the command center");
  const hint = await js("[...document.querySelectorAll('.wb-command-option')].map((node) => node.textContent).join('|')");
  report.commandHints = hint.slice(0, 400);
  s.key("Escape");
  await until(async () => !(await commandCenterOpen()), Boolean, "command center closed");
  step("remap command center", stored);
  // Reset it from Settings.
  s.key(",", ["control"]);
  await until(settingsOpen, Boolean, "Settings again");
  await goPage("keyboard");
  await js("document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] button[aria-label^=\"Reset to default\"]').click()");
  await until(() => js("JSON.parse(localStorage.getItem('beichen-preferences-v2') || '{}')['keyboard.overrides']"), (value) => !value?.["command-center"], "override reset");

  // 5. Every page in both default themes, with contrast >= 4.5:1.
  for (const theme of ["codex", "paper"]) {
    await goPage("appearance");
    await js(`document.querySelector('.wb-theme-tile[data-theme-id="${theme}"]').click()`);
    await until(() => js("document.querySelector('.app-shell').className"), (value) => value.includes("theme-" + theme), "theme " + theme);
    await delay(150);
    for (const id of PAGES) {
      await goPage(id);
      await delay(250);
      const name = `${theme === "codex" ? "obsidian" : "paper"}-settings-${id}`;
      const file = await shot(name);
      report.screens[name] = path.basename(file);
      const audit = await page(contrastAudit, ".wb-settings");
      report.contrast[name] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures.slice(0, 8) };
      assert(audit.measured >= 5, `${name} text measured (${audit.measured})`);
      assert.deepEqual(audit.failures, [], `${name} contrast`);
    }
  }
  step("pages in both themes", Object.keys(report.screens).length);

  // 6. First-run setup again from Settings › General: three steps, readable, and "Set up later" closes it.
  await goPage("general");
  assert(await js("(() => { const button = document.querySelector('[data-setting=\"general.setup\"] button'); button?.click(); return Boolean(button); })()"), "Run setup again");
  await until(() => js("document.querySelector('.wb-first-run')?.dataset.step"), (value) => value === "1", "first-run step 1");
  for (const stepNumber of [1, 2, 3]) {
    await until(() => js("document.querySelector('.wb-first-run')?.dataset.step"), (value) => value === String(stepNumber), "first-run step " + stepNumber);
    await delay(200);
    const name = "paper-first-run-" + stepNumber;
    report.screens[name] = path.basename(await shot(name));
    const audit = await page(contrastAudit, ".wb-first-run");
    report.contrast[name] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures.slice(0, 8) };
    assert.deepEqual(audit.failures, [], name + " contrast");
    if (stepNumber < 3) await js("document.querySelector('.wb-first-run-actions .wb-button.is-primary').click()");
  }
  assert.match(await js("document.querySelector('.wb-first-run-folder .wb-setting-path')?.textContent || ''"), /project$/, "the current folder is shown");
  await js("document.querySelector('.wb-first-run-actions .wb-button.is-ghost').click()");
  await until(() => js("!document.querySelector('.wb-first-run')"), Boolean, "Set up later closes the setup");
  step("first run", 3);
  s.key(",", ["control"]);
  await until(settingsOpen, Boolean, "Settings after the setup");

  // 7. Language.
  await goPage("general");
  assert(await js("(() => { const node = [...document.querySelectorAll('[data-setting=\"general.locale\"] [role=radio]')].find((item) => item.textContent === '中文'); node?.click(); return Boolean(node); })()"), "中文");
  await until(() => js("document.querySelector('.wb-settings-nav-row[data-page=general]')?.textContent.trim()"), (value) => value === "通用", "navigation in Chinese");
  await until(() => js("document.querySelector('.app-shell').className"), (value) => value.includes("locale-zh"), "shell locale zh");
  await shot("paper-settings-general-zh");
  step("language", "zh");

  s.key("Escape");
  await until(async () => !(await settingsOpen()), Boolean, "Esc closes Settings at the end");
  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  report.providerRequestsExpected = 0;
  if (report.providerRequests || report.forbiddenNativeWrites.length) {
    failed = failed || new Error("provider or inference requests were made");
    report.passed = false;
  }
  console.log(JSON.stringify({ passed: report.passed, root: report.root, error: report.error?.split("\n")[0] }));
}));
