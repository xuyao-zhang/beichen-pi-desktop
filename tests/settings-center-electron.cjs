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
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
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

// With nothing connected no provider row is ticked until the person picks one, and the sign-in button waits with a one-line reason.
const PROVIDER_STATE = `(() => { const scope = document.querySelector('.wb-first-run') || document.querySelector('.wb-settings'); const row = scope.querySelector('[data-setting="models.connection"]');
  const button = row?.querySelector('.wb-btn'); const rows = [...scope.querySelectorAll('.wb-provider')];
  return { rows: rows.length, connected: scope.querySelectorAll('.wb-provider .wb-setting-status.is-good').length, checked: scope.querySelectorAll('.wb-provider.is-checked').length,
    ariaChecked: rows.filter((item) => item.getAttribute('aria-checked') === 'true').length, disabled: Boolean(button?.disabled), reason: row?.innerText.replace(/\\s+/g, ' ').trim() ?? '' }; })()`;
async function assertNothingTicked(js, until, label, reasonPattern, capture) {
  const before = await js(PROVIDER_STATE);
  // This fixture has a connected provider, so a row is ticked from the start; the nothing-connected case (no tick, button off,
  // reason shown, en and zh) is asserted in no-model.
  if (before.connected > 0) { assert.equal(before.checked, 1, label + ": with a connected provider exactly one row is ticked " + JSON.stringify(before)); assert.equal(before.ariaChecked, 1); return before; }
  if (before.rows < 2) return before;
  assert.equal(before.checked, 0, label + ": nothing is ticked until the person picks a row " + JSON.stringify(before));
  assert.equal(before.ariaChecked, 0, label + ": no row is aria-checked " + JSON.stringify(before));
  assert.equal(before.disabled, true, label + ": the sign-in button waits for a pick " + JSON.stringify(before));
  assert.match(before.reason, reasonPattern, label + ": the button says why it is off " + JSON.stringify(before));
  if (capture) await capture();
  // Pick the fourth row (the one the old default used to tick); exactly that row is ticked, in view, and the button is on.
  await js("(() => { const scope = document.querySelector('.wb-first-run') || document.querySelector('.wb-settings'); const rows = scope.querySelectorAll('.wb-provider'); rows[Math.min(3, rows.length - 1)].click(); })()");
  await until(() => js(PROVIDER_STATE), (state) => state.checked === 1 && !state.disabled, label + ": picking a row ticks it and enables the button");
  assert.equal(await js("(() => { const scope = document.querySelector('.wb-first-run') || document.querySelector('.wb-settings'); const list = scope.querySelector('.wb-provider-list'); const row = list.querySelector('[aria-checked=true]'); const a = list.getBoundingClientRect(); const b = row.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()"), true, label + ": the picked row is in view");
  return before;
}


// The font sample wraps instead of clipping: every sample sits inside its field and its row, shows all its text and stays within three lines.
const FONT_SAMPLES = `(() => { const samples = [...document.querySelectorAll('.wb-font-sample')]; samples[0]?.scrollIntoView({ block: 'center' });
  return samples.map((node) => { const field = node.closest('.wb-font-field').getBoundingClientRect(); const row = node.closest('.wb-setting-row, .wb-setting-block').getBoundingClientRect(); const box = node.getBoundingClientRect();
    const line = parseFloat(getComputedStyle(node).lineHeight); return { text: node.textContent, width: Math.round(box.width), field: Math.round(field.width), inside: box.left >= field.left - 1 && box.right <= field.right + 1 && box.bottom <= row.bottom + 1,
      clipped: node.scrollWidth > node.clientWidth + 1, lines: Math.round(box.height / line), overflowX: getComputedStyle(node).overflowX, wordBreak: getComputedStyle(node).wordBreak }; }); })()`;
async function assertFontSamples(js, label) {
  const samples = await js(FONT_SAMPLES);
  assert.ok(samples.length >= 2, label + ": the UI and code font samples are shown " + JSON.stringify(samples));
  for (const sample of samples) {
    assert.equal(sample.clipped, false, label + ": the font sample is not clipped " + JSON.stringify(sample));
    assert.equal(sample.inside, true, label + ": the font sample stays inside its field and row " + JSON.stringify(sample));
    assert.ok(sample.lines >= 1 && sample.lines <= 3, label + ": the font sample wraps to at most three lines " + JSON.stringify(sample));
    assert.notEqual(sample.overflowX, "hidden", label + ': the sample wraps rather than hiding its end');
    assert.equal(sample.wordBreak, "keep-all", label + ": a word is never split across lines, so the product name stays whole " + JSON.stringify(sample));
  }
  return samples;
}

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
  const edges = await js(`(() => { const nav = document.querySelector('.wb-settings-nav').getBoundingClientRect(); const brand = document.querySelector('.shell-titlebar-brand')?.getBoundingClientRect();
    const dialog = document.querySelector('.wb-settings'); const style = getComputedStyle(dialog);
    return { navRight: nav.right, brandRight: brand ? brand.right : null, open: document.querySelector('.app-shell')?.dataset.navigation, outline: style.outlineStyle, outlineWidth: style.outlineWidth }; })()`);
  if (edges.open === "open" && edges.brandRight !== null) assert(Math.abs(edges.navRight - edges.brandRight) <= 1, "the settings navigation divider continues the title-bar brand divider " + JSON.stringify(edges));
  assert(layer.nav >= 220, "the navigation column is at least 220 px");
  assert(edges.outline === "none" || edges.outlineWidth === "0px", "the settings dialog draws no focus outline under the title bar " + JSON.stringify(edges));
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
      // A selected segment must stand out from its track and from the card behind it (it was 1.08:1 in the dark theme).
      const segments = await js(`(() => {
        const rgb = (value) => (value.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
        const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
        return [...document.querySelectorAll('.wb-settings .wb-segmented')].filter((track) => track.getBoundingClientRect().width > 0).map((track) => {
          const on = track.querySelector('[aria-checked="true"], [aria-pressed="true"]');
          if (!on) return null;
          return { track: ratio(rgb(getComputedStyle(on).backgroundColor), rgb(getComputedStyle(track).backgroundColor)), border: getComputedStyle(on).boxShadow !== 'none' };
        }).filter(Boolean);
      })()`);
      if (theme === "codex" && id === "general") assert(segments.length > 0, "General has segmented controls"); if (theme === "codex" && segments.length) assert(segments.every((segment) => segment.track >= 1.3 && segment.border), `${name} selected segments stand out from the track ${JSON.stringify(segments)}`);
    }
  }
  step("pages in both themes", Object.keys(report.screens).length);

  // 5c. The round-4 designs, in English: gallery, notifications, Permissions & safety, Models, About and Keyboard.
  await goPage("appearance");
  report.fontSamples = await assertFontSamples(js, "appearance (en)");
  await delay(150);
  report.screens["paper-appearance-fonts"] = path.basename(await shot("paper-appearance-fonts"));
  await js("document.querySelector('.wb-settings-column')?.scrollTo?.(0, 0); document.querySelector('.wb-settings-content, .wb-settings-main')?.scrollTo?.(0, 0)");
  await until(() => js("document.querySelectorAll('.wb-theme-preview[data-art]').length"), (count) => count >= 4, "art themes show their artwork", 20_000);
  const gallery = await js(`(() => [...document.querySelectorAll('.wb-theme-tile')].map((tile) => {
    const title = tile.querySelector('.wb-theme-title'); const caption = tile.querySelector('.wb-theme-name small'); const frame = tile.querySelector('.wb-theme-preview-frame');
    const style = getComputedStyle(title);
    return { id: tile.dataset.themeId, name: title.textContent, caption: caption.textContent, weight: style.fontWeight, size: style.fontSize,
      visible: title.getBoundingClientRect().width > 0, indent: Math.round(title.getBoundingClientRect().left - frame.getBoundingClientRect().left),
      art: Boolean(tile.querySelector('.wb-theme-preview[data-art]')) };
  }))()`);
  report.gallery = gallery;
  for (const tile of gallery) {
    assert(tile.name && tile.visible, `${tile.id} shows its name`);
    assert.equal(tile.weight, "600", `${tile.id} name is 600`);
    assert.equal(tile.size, "13px", `${tile.id} name is 13 px`);
    assert(Math.abs(tile.indent) <= 1, `${tile.id} caption is aligned with the tile (${tile.indent}px)`);
  }
  assert.deepEqual(gallery.filter((tile) => /plugin|Classic/.test(tile.caption)).map((tile) => tile.name).sort(), ["Linen", "Midnight Contrast"], "plugin themes show their own name");
  assert.deepEqual(gallery.filter((tile) => tile.art).map((tile) => tile.id).sort(), ["cream", "ink", "midnight", "nekomimi", "wuxia"], "art themes show artwork");
  assert.deepEqual(["Obsidian", "Paper", "Creamy Cozy", "Ink Wash", "Wuxia", "Gentle Nekomimi", "Midnight Glass", "Cyber Tech"].filter((name) => !gallery.some((tile) => tile.name === name)), [], "one name per theme");
  assert.equal(await js("getComputedStyle(document.querySelector('.wb-theme-preview[data-art]'), '::before').opacity"), "0.38", "artwork at 0.38 opacity");
  // The gallery has no orphan row: the built-in themes fill rows of four, and plugin themes sit under their own label.
  const groups = await js(`(() => [...document.querySelectorAll('.wb-theme-gallery > div')].map((group) => ({ title: group.querySelector('.wb-theme-group-title')?.textContent ?? null, tiles: group.querySelectorAll('.wb-theme-tile').length,
    columns: getComputedStyle(group.querySelector('.wb-theme-grid')).gridTemplateColumns.split(' ').length })))()`);
  report.galleryGroups = groups;
  assert.deepEqual(groups.map((group) => group.title), ["Built in", "Plugins and custom"], "themes are grouped by where they come from");
  assert.equal(groups[0].tiles % groups[0].columns, 0, "the built-in themes fill their rows (" + groups[0].tiles + " in " + groups[0].columns + " columns)");
  await shot("paper-gallery");

  await goPage("general");
  const notes = await js(`(() => [...document.querySelectorAll('[data-setting^="general.notifications"]')].map((row) => ({ label: row.querySelector('.wb-setting-label').textContent,
    weight: getComputedStyle(row.querySelector('.wb-setting-label')).fontWeight, size: getComputedStyle(row.querySelector('.wb-setting-label')).fontSize,
    switch: row.querySelector('[role=switch]')?.getAttribute('aria-checked'), checkbox: Boolean(row.querySelector('input[type=checkbox]')) })))()`);
  report.notifications = notes;
  assert.deepEqual(notes.map((row) => row.label), ["When a session finishes", "When a session needs you", "When a session fails"]);
  assert(notes.every((row) => row.weight === "600" && row.size === "13px" && row.switch !== undefined && !row.checkbox), "notifications are 13/600 switch rows");
  await shot("paper-notifications");

  await goPage("agent");
  const agent = await js(`(() => ({ title: document.querySelector('.wb-settings-header h2').textContent, nav: document.querySelector('.wb-settings-nav-row[data-page=agent]').textContent.trim(),
    statement: [...document.querySelectorAll('.wb-safety-statement p')].map((node) => node.textContent), icons: document.querySelectorAll('.wb-safety-card > header svg').length,
    modes: [...document.querySelectorAll('[data-setting="agent.permissionMode"] [role=radio]')].map((node) => node.textContent), text: document.querySelector('.wb-settings-column').innerText }))()`);
  report.agent = { title: agent.title, nav: agent.nav, modes: agent.modes };
  assert.equal(agent.title, "Permissions & safety");
  assert.equal(agent.nav, "Permissions & safety");
  assert.equal(agent.statement.length, 3, "the three-sentence safety statement");
  assert.match(agent.statement[0], /^Commands \(the PowerShell the agent runs and the integrated terminal\) run in a Windows sandbox/);
  assert.equal(agent.icons, 0, "no shield icon on the safety cards");
  assert.deepEqual(agent.modes, ["Manual", "Accept edits", "Auto"]);
  assert(!/Worktree|Accept Edits|Bypass Permissions/.test(agent.text), "sentence case, lowercase worktree");
  // Next-step suggestions are a real switch on the same preference as the composer + menu, not a pointer to it.
  const suggestions = await js("(() => { const row = document.querySelector('[data-setting=\"agent.suggestions\"]'); return row ? { switches: row.querySelectorAll('[role=switch]').length, buttons: row.querySelectorAll('button:not([role=switch])').length } : null; })()");
  if (suggestions) assert.deepEqual(suggestions, { switches: 1, buttons: 0 }, "next-step suggestions are one switch");
  // Settings integrates instead of explaining: every row description is one meta line, and the long safety statement sits under a disclosure.
  const prose = await js("[...document.querySelectorAll('.wb-settings-column .wb-setting-description')].map((node) => ({ text: node.textContent.slice(0, 50), lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)), size: getComputedStyle(node).fontSize, weight: getComputedStyle(node).fontWeight }))");
  report.agentProse = prose;
  assert(prose.every((row) => row.lines <= 1 && row.size === '12px' && row.weight === '400'), "one 12/400 meta line per row: " + JSON.stringify(prose.filter((row) => row.lines > 1)));
  const disclosure = await js("(() => { const node = document.querySelector('.wb-safety-disclosure'); return { open: node?.open, summary: node?.querySelector('summary')?.textContent }; })()");
  assert.deepEqual(disclosure, { open: true, summary: "How protection works" }, "the safety statement is open on first view");
  await js("(() => { const node = document.querySelector('.wb-safety-disclosure'); node.open = false; node.dispatchEvent(new Event('toggle')); })()");
  await delay(100);
  await goPage("general");
  await goPage("agent");
  assert.equal(await js("document.querySelector('.wb-safety-disclosure').open"), false, "the disclosure remembers that it was closed");
  await js("(() => { const node = document.querySelector('.wb-safety-disclosure'); node.open = true; node.dispatchEvent(new Event('toggle')); })()");
  // N-P2-2: the state label sits at the same right edge as every other control in the group, with no dead margin.
  const safetyEdges = await js("(() => { const state = document.querySelector('.wb-safety-settings .wb-safety-state'); const block = state.closest('.wb-setting-block'); const mode = document.querySelector('.wb-settings-column .wb-segmented'); return { state: Math.round(state.getBoundingClientRect().right), block: Math.round(block.getBoundingClientRect().right - parseFloat(getComputedStyle(block).paddingRight)), mode: Math.round(mode.getBoundingClientRect().right) }; })()");
  assert.ok(Math.abs(safetyEdges.state - safetyEdges.block) <= 2, "safety state label reaches the block edge: " + JSON.stringify(safetyEdges));
  await shot("paper-permissions-safety");

  await goPage("models");
  const headings = await js("[...document.querySelectorAll('.wb-settings-column h3, .wb-settings-column .wb-setting-label')].map((node) => node.textContent.trim())");
  assert.equal(headings.filter((text) => text === "Model access").length, 1, "Model access appears once");
  const marks = await js("[...document.querySelectorAll('.wb-provider')].map((row) => ({ mark: row.querySelector('.wb-provider-mark')?.textContent, name: row.querySelector('strong').textContent, cloud: Boolean(row.querySelector('svg.lucide-cloud')) }))");
  assert(marks.length > 1 && marks.every((row) => row.mark && [...row.mark].length === 1 && !row.cloud), "provider marks are one initial each, not a shared cloud");
  const markFit = await js("[...document.querySelectorAll('.wb-provider')].every((row) => { const mark = row.querySelector('.wb-provider-mark'); return mark.scrollWidth <= mark.clientWidth && mark.getBoundingClientRect().width === 40; })");
  assert.equal(markFit, true, "every provider mark fits its 40 px tile");
  report.providerPick = await assertNothingTicked(js, until, "models (en)", /Pick a provider above to continue/, async () => { report.screens["paper-models-nothing-picked"] = path.basename(await shot("paper-models-nothing-picked")); });
  assert.equal(await js("(() => { const checked = document.querySelectorAll('.wb-provider.is-checked'); return checked.length === 1 && checked[0].getBoundingClientRect().height > 0 && Boolean(checked[0].querySelector('.wb-provider-selected svg')); })()"), true, "exactly one visible provider row is selected, with a check");
  assert.equal(await js("(() => { const list = document.querySelector('.wb-provider-list'); const row = list?.querySelector('[aria-checked=true]'); if (!list || !row) return false; const a = list.getBoundingClientRect(); const b = row.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()"), true, "the ticked provider row is inside the list's own viewport");
  assert.equal(await js("document.querySelectorAll('.wb-profile-text strong').length > 0 && [...document.querySelectorAll('.wb-profile-text strong')].every((node) => !/[A-Z]{4,}/.test(node.textContent))"), true, "response profiles have plain names");
  await shot("paper-models");

  await goPage("about");
  const about = await js(`(() => { const rows = [...document.querySelectorAll('.wb-settings-column [data-setting]')].map((row) => row.dataset.setting); return { rows,
    version: document.querySelector('[data-setting="about.version"] .wb-setting-value').textContent, text: document.querySelector('.wb-settings-column').innerText }; })()`);
  const packageVersion = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
  assert.equal(about.version, "v" + packageVersion, "About shows the package.json version, not Electron's");
  assert(about.rows.indexOf("about.diagnostics") > -1 && about.rows.indexOf("about.diagnostics") < about.rows.indexOf("about.guide"), "Copy diagnostics and Open logs come before the guide");
  assert.match(about.text, /Copy diagnostics/);
  assert.match(about.text, /Open logs/);
  assert.match(about.text, /Updates are manual\. Download new versions from the release page\./);
  assert.doesNotMatch(about.text, /update feed|Licence|telemetry|AppContainer/i);
  // The Author row promotes the owner's own channel: it stays, as plain text with no invented link.
  assert.match(about.text, /Author\s+Follow 北辰捡垃圾 on Bilibili\./);
  assert.equal(await js(`document.querySelector('[data-setting="about.author"]').querySelectorAll('a,button').length`), 0, "the Author row has no link");
  assert.doesNotMatch(about.text, /Check for updates|Beichen Pi/);
  report.about = { version: about.version, rows: about.rows };
  await shot("paper-about");

  await goPage("keyboard");
  const keys = await js(`(() => {
    const tails = [...document.querySelectorAll('.wb-shortcut-recorder-main')].map((main) => Math.round(main.querySelector('.wb-shortcut-chord').getBoundingClientRect().right));
    const row = (id) => [...document.querySelectorAll('[data-setting="shortcut.' + id + '"] .wb-keycap-sequence')].map((node) => node.textContent);
    return { tails: [...new Set(tails)], zoomOut: row('zoom-out'), sessions: row('go-to-session'), locked: document.querySelectorAll('.wb-shortcut-lock').length };
  })()`);
  report.keyboard = keys;
  assert.equal(keys.tails.length, 1, "one keycap column: every row's keys end at the same x " + JSON.stringify(keys.tails));
  assert.deepEqual(keys.zoomOut, ["Ctrl-"], "Zoom out shows Ctrl − once");
  assert.deepEqual(keys.sessions, ["Ctrl1–9"], "Open session 1–9 shows as Ctrl 1–9");
  assert(keys.locked > 0, "locked rows keep their lock in the shared slot");
  await shot("paper-keyboard-column");

  // 5b. Window colours: the main process saves the theme's canvas as the window colour and keeps the open window on it
  // (a new window opens in it: tests/window-chrome-electron.cjs checks that from a saved profile, Paper included).
  const paperCanvas = await shellVar("--wb-canvas");
  assert.match(paperCanvas, /^#[0-9a-f]{6}$/i, "Paper canvas is a hex colour");
  const savedChrome = await until(() => JSON.parse(fs.readFileSync(path.join(harness.dirs.profile, "beichen-settings.json"), "utf8")).windowChrome,
    (chrome) => chrome?.color?.toLowerCase() === paperCanvas.toLowerCase(), "the main process saved Paper's canvas as the window colour");
  assert.equal(BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(), paperCanvas.toLowerCase(), "the open window follows the theme");
  report.windowChrome = { saved: savedChrome, open: BrowserWindow.getAllWindows()[0].getBackgroundColor() };
  step("window colours", report.windowChrome);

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
    // One primary button per step; no bordered box inside the dialog; a true model status; the one safety statement for the folder.
    assert.equal(await js("document.querySelectorAll('.wb-first-run .wb-btn--primary').length"), 1, `step ${stepNumber} has one primary button`);
    assert.equal(await js("[...document.querySelectorAll('.wb-first-run .wb-setting-group, .wb-first-run .wb-setting-block')].every((node) => getComputedStyle(node).borderTopWidth === '0px')"), true, "no bordered box inside the dialog");
    if (stepNumber === 2) {
      const status = await js("document.querySelector('.wb-first-run-status')?.innerText ?? ''");
      assert.doesNotMatch(status, /A model is ready/, "never claims a model is ready from the fixture alone");
      // The status line and the provider rows never contradict: a connected model is a row with a tick (and no status line),
      // otherwise the status says that nothing is connected.
      const ticks = await js("document.querySelectorAll('.wb-first-run .wb-provider .wb-setting-status.is-good').length");
      if (ticks > 0) assert.equal(status, "", "a connected row carries the tick, so there is no status line");
      else assert.match(status, /^(No model connected yet|A custom API is saved)/);
      assert.doesNotMatch(await js("document.querySelector('.wb-first-run').innerText"), /Not connected|Local credential|Codex/, "no repeated 'Not connected', no engineering or product words");
      assert.doesNotMatch(await js("document.querySelector('.wb-first-run').innerText"), /Connect a model provider with|Sign in with your subscription or add an API key/, "the sub-line under Connect with does not repeat the subtitle");
      report.firstRunTicks = ticks;
      assert.equal(await js("[...document.querySelectorAll('.wb-first-run .wb-provider-mark')].length > 1"), true, "provider marks");
      assert.equal(await js("document.querySelector('.wb-first-run [data-setting=\"models.connection\"] .wb-btn')?.classList.contains('wb-btn--primary')"), false, "Sign in is secondary");
      report.firstRunStatus = status;
    }
    if (stepNumber === 3) assert.match(await js("document.querySelector('.wb-first-run-head p').textContent"), /^北辰 Pi works inside this folder and asks before touching anything else./);
    if (stepNumber < 3) await js("document.querySelector('.wb-first-run-actions .wb-btn--primary').click()");
  }
  assert.match(await js("document.querySelector('.wb-first-run-folder .wb-setting-path')?.textContent || ''"), /project$/, "the current folder is shown");
  assert.equal(await js("(() => { const path = document.querySelector('.wb-first-run-folder .wb-setting-path'); const head = path?.querySelector('.wb-setting-path-head'); return Boolean(head) && path.title.length > 0 && path.title.startsWith(head.textContent.slice(0, 3)) && getComputedStyle(path).direction === 'ltr'; })()"), true, "the folder path is cut in the middle: the drive stays first, the full path is the tooltip");
  await js("document.querySelector('.wb-first-run-actions .wb-btn--ghost').click()");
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

  // 8. Chinese, written natively: every page, the notifications, Permissions & safety, About and the three first-run steps.
  for (const id of PAGES) {
    await goPage(id);
    await delay(250);
    const name = "paper-settings-" + id + "-zh";
    report.screens[name] = path.basename(await shot(name));
    if (id === "appearance") {
      report.fontSamplesZh = await assertFontSamples(js, "appearance (zh)");
      await delay(150);
      report.screens["paper-appearance-fonts-zh"] = path.basename(await shot("paper-appearance-fonts-zh"));
    }
    if (id === "models") report.providerPickZh = await assertNothingTicked(js, until, "models (zh)", /请先在上方选择一个服务商/, async () => { report.screens["paper-models-nothing-picked-zh"] = path.basename(await shot("paper-models-nothing-picked-zh")); });
    const audit = await page(contrastAudit, ".wb-settings");
    assert.deepEqual(audit.failures, [], name + " contrast");
  }
  await goPage("general");
  assert.deepEqual(await js("[...document.querySelectorAll('[data-setting^=\"general.notifications\"] .wb-setting-label')].map((node) => node.textContent)"), ["会话完成时", "会话需要你时", "会话失败时"]);
  await goPage("agent");
  const zhAgent = await js("({ title: document.querySelector('.wb-settings-header h2').textContent, statement: [...document.querySelectorAll('.wb-safety-statement p')].map((node) => node.textContent) })");
  assert.equal(zhAgent.title, "权限与安全");
  assert.match(zhAgent.statement[0], /^命令（智能体运行的 PowerShell 和集成终端）在 Windows 沙箱中运行/);
  assert.doesNotMatch(zhAgent.statement.join(""), /sandbox|worktree|Worktree/);
  await goPage("about");
  assert.match(await js("document.querySelector('.wb-settings-column').innerText"), /复制诊断信息[\s\S]*打开日志[\s\S]*更新需要手动进行/);
  await goPage("general");
  assert(await js("(() => { const button = document.querySelector('[data-setting=\"general.setup\"] button'); button?.click(); return Boolean(button); })()"), "Run setup again (zh)");
  for (const stepNumber of [1, 2, 3]) {
    await until(() => js("document.querySelector('.wb-first-run')?.dataset.step"), (value) => value === String(stepNumber), "zh first-run step " + stepNumber);
    await delay(200);
    const name = "paper-first-run-" + stepNumber + "-zh";
    report.screens[name] = path.basename(await shot(name));
    assert.equal(await js("document.querySelectorAll('.wb-first-run .wb-btn--primary').length"), 1, `zh step ${stepNumber} has one primary button`);
    if (stepNumber === 2) assert.match(await js("document.querySelector('.wb-first-run-status')?.innerText ?? ''"), /^(尚未连接模型|已保存自定义 API|$)/);
    if (stepNumber === 3) assert.match(await js("document.querySelector('.wb-first-run-head p').textContent"), /^北辰 Pi 只在这个文件夹里工作，改动其他位置前会先询问/);
    if (stepNumber < 3) await js("document.querySelector('.wb-first-run-actions .wb-btn--primary').click()");
  }
  await js("document.querySelector('.wb-first-run-actions .wb-btn--ghost').click()");
  await until(() => js("!document.querySelector('.wb-first-run')"), Boolean, "Set up later closes the setup (zh)");
  step("chinese pages and first run", Object.keys(report.screens).filter((name) => name.endsWith("-zh")).length);
  s.key(",", ["control"]);
  await until(settingsOpen, Boolean, "Settings after the Chinese setup");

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
