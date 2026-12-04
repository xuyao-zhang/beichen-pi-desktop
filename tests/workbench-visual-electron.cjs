"use strict";

// Visual-system desktop verification (V01-V05, V07, V16) for the round-4 Polaris shell: title bar,
// sidebar, composer, inspector launcher, environment popover, Agents and Customize pages, in Obsidian and Paper.
//
// Boots the production main process with an isolated profile, a temporary Pi
// agent directory, a temporary Git project and a seeded Pi JSONL session. The
// window is an offscreen GPU-composited BrowserWindow so every painted frame can
// be inspected. No inference command ever reaches Pi; a loopback canary counts
// provider requests (expected 0).
//
//   node_modules/electron/dist/electron.exe tests/workbench-visual-electron.cjs --require-RTX5080 [--locale=zh]

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay } = require("./fixtures/visual-workbench.cjs");
const { tabStripAudit, assertTabStrip } = require("./fixtures/tab-strip.cjs");
const { contrastAudit, tokenAudit, chromaAudit, typographyAudit, syntaxAudit } = require("./fixtures/visual-audit.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
// BEICHEN_VISUAL_FOCUS=settings,approval narrows a local investigation run; the full run is the evidence.
const focus = (process.env.BEICHEN_VISUAL_FOCUS || "").split(",").filter(Boolean);
const run = (name) => !focus.length || focus.includes(name);
const locale = process.argv.find((arg) => arg.startsWith("--locale="))?.slice(9) === "zh" ? "zh" : "en";
const harness = launchVisualWorkbench({ prefix: "beichen-visual-qa-", envName: "BEICHEN_VISUAL_QA_ROOT", locale, git: true });
const { report } = harness;
report.locale = locale;
report.screens = {};
report.contrast = {};
report.chroma = {};
report.tokens = {};
report.syntax = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const L_BY = {
  en: { code: "Code", agents: "Agents" },
  zh: { code: "编码", agents: "智能体" },
};
const L = locale === "zh"
  ? { agents: "智能体", code: "编码", changes: "改动", files: "文件", sideChat: "侧边问答", settings: "设置", deny: "拒绝", details: "会话详情", customize: "自定义" }
  : { agents: "Agents", code: "Code", changes: "Changes", files: "Files", sideChat: "Side Chat", settings: "Settings", deny: "Deny", details: "Session details", customize: "Customize" };

function rgbOf(value) {
  const match = /rgba?\(([^)]+)\)/.exec(value || "");
  if (!match) return null;
  const [r, g, b, a = 1] = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r, g, b, a };
}
const luminance = ({ r, g, b }) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (one, two) => { const [h, l] = [luminance(one), luminance(two)].sort((a, b) => b - a); return (h + 0.05) / (l + 0.05); };
function hsl({ r, g, b }) {
  const [R, G, B] = [r, g, b].map((v) => v / 255);
  const max = Math.max(R, G, B), min = Math.min(R, G, B), light = (max + min) / 2, delta = max - min;
  let hue = 0;
  if (delta) hue = max === R ? 60 * (((G - B) / delta) % 6) : max === G ? 60 * ((B - R) / delta + 2) : 60 * ((R - G) / delta + 4);
  return { hue: Math.round((hue + 360) % 360), saturation: delta ? Number((delta / (1 - Math.abs(2 * light - 1))).toFixed(3)) : 0,
    light: Number(light.toFixed(3)), chroma: Number(delta.toFixed(3)) };
}
const hueGap = (one, two) => Math.min(Math.abs(one - two), 360 - Math.abs(one - two));

void (async () => {
  const s = await harness.boot();
  const { js, page, shot, web } = s;
  if (requireRtx) {
    assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(s.gpu.compositing, /^enabled/);
  }
  await until(() => js("Boolean(document.querySelector('.message-content table') && document.querySelector('.wb-tool-group'))"), Boolean,
    "seeded Markdown and tool turn rendered");

  const tone = () => js("document.querySelector('.app-shell')?.dataset.workbenchTone");
  // Theme lives in the preferences store (Settings writes it); the storage event is the cross-window path every window follows.
  const setPreference = (key, value) => js(`(() => {
    const k = "beichen-preferences-v2";
    const stored = JSON.parse(localStorage.getItem(k) || "{}");
    stored[${JSON.stringify(key)}] = ${JSON.stringify(value)};
    localStorage.setItem(k, JSON.stringify(stored));
    window.dispatchEvent(new StorageEvent("storage", { key: k }));
    return true;
  })()`);
  const setTone = async (target) => {
    if (await tone() !== target) {
      await setPreference("appearance.theme", target === "charcoal" ? "codex" : "paper");
      await until(tone, (value) => value === target, "theme " + target);
    }
    await s.settle();
  };
  // Pixel under a point of the window, for opaque-surface checks (P0-8).
  const pixel = async (x, y) => {
    const image = await web.capturePage({ x: Math.round(x), y: Math.round(y), width: 1, height: 1 }, { stayHidden: true });
    const scale = image.getSize().width;
    const bitmap = image.resize({ width: 1, height: 1 }).toBitmap();
    void scale;
    return { r: bitmap[2], g: bitmap[1], b: bitmap[0] };
  };
  const clickText = (selector, pattern) => js(`(() => {
    const re = new RegExp(${JSON.stringify(pattern)});
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.getClientRects().length && re.test(item.textContent.trim()));
    if (!node) return false;
    node.click();
    return true;
  })()`);
  const keyCombo = (keyCode, modifiers = []) => s.key(keyCode, modifiers);
  const typeText = async (text) => { for (const character of text) { web.sendInputEvent({ type: "char", keyCode: character }); } await s.settle(); };
  const view = async (pattern) => {
    const clicked = await until(() => clickText(".wb-view-switch button", pattern), Boolean, "view " + pattern).catch(() => false);
    if (!clicked) report.viewProbe = await js("(() => { const nav = document.querySelector('#wb-navigation'); return { hidden: nav?.hidden, html: (document.querySelector('.wb-view-switch')?.outerHTML || 'none').slice(0, 400), body: document.body.innerText.slice(0, 300) }; })()");
    assert(clicked, "view " + pattern);
    await s.settle();
  };
  // The tab strip shows only open panes; the "+" launcher opens the rest (spec §4.5).
  const inspectorTab = async (pattern) => {
    if (await clickText(".wb-inspector-tabs [role=tab]", pattern)) { await s.settle(); return; }
    if (await js("document.querySelector('#wb-inspector')?.hidden !== false")) {
      await js("document.querySelector('.shell-titlebar-actions button[aria-pressed=false]:not([aria-haspopup])')?.click()");
      await until(() => js("document.querySelector('#wb-inspector')?.hidden === false && Boolean(document.querySelector('.wb-inspector-launcher'))"), Boolean, "inspector open");
    }
    if (await clickText(".wb-inspector-tabs [role=tab]", pattern)) { await s.settle(); return; }
    await js("document.querySelector('.wb-inspector-launcher').click()");
    await until(() => clickText(".shell-launcher-menu [role^=menuitem]", pattern), Boolean, "launcher entry " + pattern);
    await until(() => js(`[...document.querySelectorAll('.wb-inspector-tabs [role=tab]')].some((tab) => new RegExp(${JSON.stringify(pattern)}).test(tab.textContent))`), Boolean, "inspector tab " + pattern);
    await s.settle();
  };
  const capture = async (toneName, name, { contrastScope = ".app-shell", chroma = false } = {}) => {
    // Contrast is measured on the settled state, never mid-transition: a colour transition that starts after a pane mounts or a tone
    // changes would be sampled half way between two palettes. Motion is switched off for the measurement and the screenshot.
    await js(`(() => { if (!document.getElementById("qa-no-motion")) { const style = document.createElement("style"); style.id = "qa-no-motion";
      style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }"; document.head.append(style); } })()`);
    await js("new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); setTimeout(resolve, 500); })");
    const file = await shot(toneName + "-" + name);
    report.screens[toneName + "-" + name] = path.basename(file);
    const audit = await page(contrastAudit, contrastScope);
    report.contrast[toneName + "-" + name] = { measured: audit.measured, minimum: audit.minimum, bodyRuns: audit.bodyRuns,
      bodyMinimum: audit.bodyMinimum, failures: audit.failures.slice(0, 12), skippedImaged: audit.skippedImaged };
    if (chroma) report.chroma[toneName + "-" + name] = await page(chromaAudit, ".app-shell");
    return audit;
  };

  // The capture language is a preference now; pin it before the first screen.
  await setPreference("general.locale", locale);
  await until(() => js("document.documentElement.lang"), (value) => value === (locale === "zh" ? "zh-CN" : "en"), "capture language at start");
  for (const toneName of ["charcoal", "parchment"]) {
    await setTone(toneName);
    await view(L.code);

    // V16 tokens: warm-grey layers, one accent, custom scrollbars, no white body behind the shell.
    const tokens = await page(tokenAudit);
    report.tokens[toneName] = tokens;
    const layers = ["canvas", "panel", "raised", "hover"].map((name) => ({ name, rgb: rgbOf(tokens.tokens[name]) }));
    // Input borders reach 3:1 against the surfaces they sit on (WCAG 1.4.11; P0-10).
    for (const surface of ["canvas", "raised"]) {
      const ratio = contrast(rgbOf(tokens.tokens["strong-border"]), rgbOf(tokens.tokens[surface]));
      assert(ratio >= 3, `${toneName} strong border on ${surface} ${ratio.toFixed(2)}`);
    }
    // Meta text reaches 4.5:1 on every surface it can appear on (P0-10).
    for (const surface of ["canvas", "panel", "raised", "hover"]) {
      const ratio = contrast(rgbOf(tokens.tokens.meta), rgbOf(tokens.tokens[surface]));
      assert(ratio >= 4.5, `${toneName} meta on ${surface} ${ratio.toFixed(2)}`);
    }
    for (const layer of layers) {
      assert(layer.rgb.r >= layer.rgb.b, `${toneName} ${layer.name} is a warm grey`);
      assert(hsl(layer.rgb).chroma <= 0.1, `${toneName} ${layer.name} chroma ${hsl(layer.rgb).chroma}`);
    }
    const accent = hsl(rgbOf(tokens.tokens.accent));
    report.tokens[toneName].accentHsl = accent;
    assert(accent.saturation <= 0.7 && accent.hue >= 5 && accent.hue <= 30, `${toneName} low-saturation clay accent ${JSON.stringify(accent)}`);
    // Round B: WebKit overlay scrollbars only; scrollbar-color would switch Chromium to classic bars with arrows.
    assert.equal(tokens.scrollbarColor, "auto", "no standard scrollbar-color override");
    assert.notEqual(tokens.bodyBackground, "rgba(0, 0, 0, 0)", "body paints the palette behind the shell");

    // Workbench, with the 30 Read / 10 Grep / test / edit turn collapsed into one line (V07).
    if (run("workbench")) {
    const summary = await js(`(() => {
      const group = document.querySelector('.wb-tool-group');
      const summary = group?.querySelector(':scope > summary');
      return { open: group?.open, label: summary?.getAttribute('aria-label') || '', text: summary?.textContent || '',
        counts: [...group.querySelectorAll('.wb-tool-counts > span')].map((node) => node.textContent.trim()) };
    })()`);
    report.toolSummary = summary;
    assert.equal(summary.open, false, "tool turn starts collapsed into one line");
    const audit = await capture(toneName, "workbench", { chroma: true });
    assert.deepEqual(audit.failures, [], toneName + " workbench contrast");
    assert(audit.bodyMinimum >= 4.5, toneName + " body text " + audit.bodyMinimum);
    // One title-bar row, no legacy header or toolbar, inspector closed by default (spec §4.1, §4.5).
    const chrome = await js(`(() => ({
      titlebars: document.querySelectorAll('.shell-titlebar').length,
      legacy: document.querySelectorAll('.titlebar, .wb-header, .workspace-toolbar, .theme-toggle, .locale-toggle, .token-dock, .composer-meta').length,
      height: document.querySelector('.shell-titlebar').getBoundingClientRect().height,
      inspectorHidden: document.querySelector('#wb-inspector')?.hidden !== false,
      composerRadius: getComputedStyle(document.querySelector('.wb-conversation .composer')).borderTopLeftRadius,
      runChips: document.querySelectorAll('.composer .wb-run-chip').length,
      smallText: [...document.querySelectorAll('.shell-titlebar *, .shell-sidebar *, .wb-conversation *, .wb-session-details *')].filter((node) => node.childNodes.length && [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim())
        && node.getClientRects().length && !node.closest('.wb-visually-hidden') && parseFloat(getComputedStyle(node).fontSize) < 12).map((node) => node.className + ':' + getComputedStyle(node).fontSize + ':' + node.textContent.trim().slice(0, 16)).slice(0, 30),
    }))()`);
    report.chrome = report.chrome || {};
    report.chrome[toneName] = chrome;
    assert.equal(chrome.titlebars, 1, "one title bar row");
    assert.equal(chrome.legacy, 0, "legacy chrome removed");
    assert.equal(chrome.runChips, 0, "run-context chips left the composer");
    assert.equal(chrome.composerRadius, "16px", "composer radius 16");
    assert.deepEqual(chrome.smallText, [], "no text below 12 px");

    // Environment popover from the breadcrumb.
    if (await js("Boolean(document.querySelector('.shell-breadcrumb'))")) {
      await js("document.querySelector('.shell-breadcrumb').click()");
      await until(() => js("Boolean(document.querySelector('.shell-environment'))"), Boolean, "environment popover");
      await delay(200);
      const environment = await capture(toneName, "environment-popover");
      assert.deepEqual(environment.failures, [], toneName + " environment popover contrast");
      // N-P2-12: all action rows carry a 16 px icon and share one text column; N-P2-7: the environment segment is never cut.
      const popover = await js(`(() => {
        const rows = [...document.querySelectorAll('.shell-environment-actions .wb-menu-item')];
        const crumb = document.querySelector('.shell-breadcrumb > span:last-child');
        return { rows: rows.length, icons: rows.filter((row) => row.querySelector('.wb-menu-icon svg')).length,
          textX: [...new Set(rows.map((row) => Math.round(row.querySelector('.wb-menu-label').getBoundingClientRect().left)))],
          crumbCut: crumb ? crumb.scrollWidth > crumb.clientWidth + 1 : false };
      })()`);
      assert(popover.rows >= 2 && popover.icons === popover.rows && popover.textX.length === 1, toneName + " environment actions share one icon column " + JSON.stringify(popover));
      assert.equal(popover.crumbCut, false, toneName + " breadcrumb environment segment is not truncated");
      keyCombo("Escape");
      await until(() => js("!document.querySelector('.shell-environment')"), Boolean, "environment popover closed");
    }
    // Composer "+" menu.
    await js("document.querySelector('.wb-composer-add').click()");
    await until(() => js("Boolean(document.querySelector('.shell-menu [role^=menuitem]'))"), Boolean, "composer add menu");
    await delay(150);
    const addMenu = await capture(toneName, "composer-menu");
    assert.deepEqual(addMenu.failures, [], toneName + " composer menu contrast");
    // N-P1-1: the menu rows keep the kit grid (a legacy composer rule once centered them): start-aligned, one icon x, one label x.
    const addRows = await js(`(() => [...document.querySelectorAll('.shell-menu .wb-menu-item')].map((row) => {
      const style = getComputedStyle(row);
      return { display: style.display, align: style.textAlign, icon: Math.round(row.querySelector('.wb-menu-icon').getBoundingClientRect().left),
        label: Math.round(row.querySelector('.wb-menu-label').getBoundingClientRect().left), color: style.color };
    }))()`);
    assert(addRows.length >= 3 && addRows.every((row) => row.display === "grid" && row.align === "start"), toneName + " composer menu rows use the kit grid " + JSON.stringify(addRows));
    assert.equal(new Set(addRows.map((row) => row.icon)).size, 1, toneName + " composer menu icons share one x " + JSON.stringify(addRows));
    assert.equal(new Set(addRows.map((row) => row.label)).size, 1, toneName + " composer menu labels share one x " + JSON.stringify(addRows));
    // C9-P2-1: the menu sits fully above the composer card, with clear canvas between them.
    const addGap = await js(`(() => { const menu = document.querySelector('.shell-menu').getBoundingClientRect(), card = document.querySelector('.wb-conversation .composer').getBoundingClientRect();
      return { menuBottom: Math.round(menu.bottom), cardTop: Math.round(card.top) }; })()`);
    assert(addGap.menuBottom <= addGap.cardTop - 4, toneName + " the + menu does not cover the composer input " + JSON.stringify(addGap));
    keyCombo("Escape");
    await until(() => js("!document.querySelector('.shell-menu')"), Boolean, "composer menu closed");

    // A disclosure the first tone opened stays open (transcript disclosure memory), so open each one only when it is closed.
    const openDetails = (selector) => js(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (node && !node.open) node.querySelector(':scope > summary').click(); })()`);
    await openDetails(".wb-tool-group");
    // Round B: three or more steps of one kind fold into one row, so 30 reads, 10 greps, a test run and an edit are four rows.
    await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-steps > .wb-tool-step').length"), (count) => count === 4, "four tool rows listed");
    await openDetails(".wb-tool-steps > .wb-tool-substeps");
    // Successful reads are flat lines (path and result), one per file; only failures carry an expandable step.
    await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-nested > .wb-tool-line').length"), (count) => count === 30, "30 reads inside the group");
    const evidence = await until(() => js(`(() => {
      const line = document.querySelector('.wb-tool-nested > .wb-tool-line');
      return line ? { input: line.querySelector('.wb-tool-detail')?.textContent || '', output: line.querySelector('.wb-tool-result')?.textContent || '' } : null;
    })()`), (value) => value?.input.includes("src/module-00.ts"), "first Read line names its file");
    report.toolEvidence = { input: evidence.input.slice(0, 120), output: evidence.output.slice(0, 120) };
    const tools = await capture(toneName, "tools");
    assert.deepEqual(tools.failures, [], toneName + " expanded tools contrast");
    await js("document.querySelector('.wb-tool-steps > .wb-tool-substeps[open] > summary')?.click(); document.querySelector('.wb-tool-group > summary').click()");

    // Diff syntax (V05).
    await inspectorTab(L.changes);
    // Inspector "+" launcher, grouped and searchable.
    await js("document.querySelector('.wb-inspector-launcher').click()");
    await until(() => js("Boolean(document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]'))"), Boolean, "inspector launcher");
    await delay(150);
    // A-P1-6: seven rows at most at the top level, the rest behind "More panels…".
    const top = await js("[...document.querySelectorAll('.shell-launcher-menu [data-menu-item]')].map((row) => row.dataset.menuItem)");
    report.launcher = { top };
    assert(top.length <= 7 && top.includes("more-panels"), toneName + " launcher lists at most seven rows " + JSON.stringify(top));
    const launcher = await capture(toneName, "inspector-launcher");
    assert.deepEqual(launcher.failures, [], toneName + " inspector launcher contrast");
    await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]').click()");
    await until(() => js("document.querySelectorAll('.shell-launcher-menu [data-menu-item]').length"), (count) => count > top.length, "more panels revealed");
    assert.equal(await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]').getAttribute('aria-expanded')"), "true", "the disclosure row reports aria-expanded");
    const moreShot = await capture(toneName, "inspector-launcher-more");
    assert.deepEqual(moreShot.failures, [], toneName + " launcher (more) contrast");
    keyCombo("Escape");
    await until(() => js("!document.querySelector('.shell-launcher-menu')"), Boolean, "launcher closed");
    // The second palette finds the list folded behind the selected file's header; open it the way a reader would.
    await js("(() => { const list = document.getElementById('wb-diff-files-worktree'); if (list?.hidden) document.querySelector('button[aria-controls=wb-diff-files-worktree]')?.click(); })()");
    await until(() => clickText(".wb-diff .wb-review-files button", "src/sum\.ts"), Boolean, "changed file listed by Git");
    await until(() => js("document.querySelectorAll('.wb-diff-scroll .wb-tok-keyword, .wb-diff-scroll .wb-syn-keyword').length"), (count) => count > 0, "syntax-highlighted Git diff rows");
    report.syntax[toneName + "-diff"] = await page(syntaxAudit, ".wb-diff-scroll");
    const changes = await capture(toneName, "changes");
    assert.deepEqual(changes.failures, [], toneName + " Changes contrast");

    // Editor selection (V05).
    await inspectorTab(L.files);
    // The file list remembers its folder, so the second palette may already be inside src/.
    await until(async () => await clickText(".wb-review-files button", "^sum\\.ts$") || (await clickText(".wb-review-files button", "^src$") && false),
      Boolean, "sum.ts entry");
    const selection = await until(() => js(`(() => {
      const editor = document.querySelector('textarea.wb-file-editor');
      if (!editor || !editor.value.includes('export function sum')) return null;
      editor.focus();
      editor.setSelectionRange(0, 40);
      const chosen = getComputedStyle(editor, '::selection');
      return { color: chosen.color, background: chosen.backgroundColor, text: getComputedStyle(editor).color,
        caret: getComputedStyle(editor).caretColor, font: getComputedStyle(editor).fontFamily };
    })()`), Boolean, "editor opened src/sum.ts");
    const selectionBackground = rgbOf(selection.background);
    const editorBase = rgbOf(await js("getComputedStyle(document.querySelector('textarea.wb-file-editor')).backgroundColor"));
    const flattened = selectionBackground.a < 1 ? { r: selectionBackground.r * selectionBackground.a + editorBase.r * (1 - selectionBackground.a),
      g: selectionBackground.g * selectionBackground.a + editorBase.g * (1 - selectionBackground.a),
      b: selectionBackground.b * selectionBackground.a + editorBase.b * (1 - selectionBackground.a) } : selectionBackground;
    const selectionText = selection.color && rgbOf(selection.color)?.a ? rgbOf(selection.color) : rgbOf(selection.text);
    report.syntax[toneName + "-editor-selection"] = { ...selection, ratio: Number(contrast(selectionText, flattened).toFixed(2)) };
    assert(report.syntax[toneName + "-editor-selection"].ratio >= 4.5, toneName + " editor selection contrast");
    await capture(toneName, "editor");

    // Markdown fence syntax inside the transcript (V05).
    await js("document.querySelector('.message-content pre')?.scrollIntoView({ block: 'center' })");
    await until(() => js("document.querySelectorAll('.message-content pre .wb-syn-keyword').length"), (count) => count > 0, "highlighted Markdown fence");
    report.syntax[toneName + "-markdown"] = await page(syntaxAudit, ".message-content pre");
    for (const [scope, kinds] of [["diff", report.syntax[toneName + "-diff"]], ["markdown", report.syntax[toneName + "-markdown"]]]) {
      for (const [kind, entry] of Object.entries(kinds)) assert(entry.minimum >= 4.5, `${toneName} ${scope} ${kind} ${entry.minimum}`);
    }

    }

    // Agents (Missions · Workflows · Automations) and Customize pages.
    if (run("mission")) {
    // Decision 4: pages carry no session chrome; the title bar shows the page name only.
    const pageChrome = () => js(`(() => ({ title: document.querySelector('.shell-session-title')?.textContent.trim(),
      titleIsButton: Boolean(document.querySelector('.shell-session-title button')), breadcrumb: Boolean(document.querySelector('.shell-breadcrumb')),
      badge: Boolean(document.querySelector('.shell-titlebar .wb-badge')), changes: Boolean(document.querySelector('.shell-changes')),
      inspectorToggle: Boolean(document.querySelector('.shell-titlebar-actions button[aria-pressed]')) }))()`);
    const expectPage = (state, title, label) => {
      assert.equal(state.title, title, label + " title bar names the page " + JSON.stringify(state));
      assert(!state.titleIsButton && !state.breadcrumb && !state.badge && !state.changes && !state.inspectorToggle, label + " title bar has no session chrome " + JSON.stringify(state));
    };
    await view(L.agents);
    await until(() => js("Boolean(document.querySelector('.wb-mission-shell .shell-agents-tabs'))"), Boolean, "Agents page");
    await delay(250);
    const mission = await capture(toneName, "mission", { chroma: true });
    assert.deepEqual(mission.failures, [], toneName + " Agents contrast");
    expectPage(await pageChrome(), L.agents, toneName + " Agents");
    // R7 (C-P2-10): the title bar names the page once; the page does not repeat it as a heading.
    assert.equal(await js("document.querySelector('.shell-agents-tabs h1')"), null, toneName + " the Agents page has no second heading");
    assert.equal(await js("[...document.querySelectorAll('h1')].filter((node) => node.getClientRects().length && node.textContent.trim() === " + JSON.stringify(L.agents) + ").length"), 1, toneName + " the page name is one heading, in the title bar");
    assert(await clickText(".shell-sidebar-footer button", "^" + L.customize + "$"), "Customize");
    await until(() => js("Boolean(document.querySelector('.cz-page [role=tab], .customize-page [role=tab]'))"), Boolean, "Customize page");
    await delay(200);
    const customize = await capture(toneName, "customize");
    assert.deepEqual(customize.failures, [], toneName + " Customize contrast");
    expectPage(await pageChrome(), L.customize, toneName + " Customize");
    await view(L.code);

    }

    // Side chat (opened through the command center, as a user would).
    if (run("side")) {
    keyCombo("K", ["control"]);
    await until(() => js("Boolean(document.querySelector('dialog[open].wb-command-center'))"), Boolean, "command center");
    await delay(320); // let the 180 ms layer and scrim fade finish before sampling
    const commandCenter = await capture(toneName, "command-center");
    assert.deepEqual(commandCenter.failures, [], toneName + " command center contrast");
    // R5-P1-4: every row has a 16 px icon, no row repeats its category, and the footer hints are keycaps.
    const rows = await js(`(() => {
      const rows = [...document.querySelectorAll('dialog[open].wb-command-center .wb-command-option')];
      return { count: rows.length, withoutIcon: rows.filter((row) => { const svg = row.querySelector('.wb-command-icon svg'); return !svg || Math.round(svg.getBoundingClientRect().width) !== 16; }).length,
        categories: document.querySelectorAll('dialog[open].wb-command-center .wb-command-category').length,
        headings: document.querySelectorAll('dialog[open].wb-command-center .wb-command-heading').length,
        hintCaps: document.querySelectorAll('dialog[open].wb-command-center .wb-command-hint .wb-keycap').length };
    })()`);
    report.tokens[toneName].commandRows = rows;
    assert(rows.count > 0 && rows.withoutIcon === 0, toneName + " every command row has a 16 px icon " + JSON.stringify(rows));
    assert.equal(rows.categories, 0, toneName + " rows do not repeat the category");
    assert(rows.headings >= 1 && rows.hintCaps >= 4, toneName + " group headers and keycap hints " + JSON.stringify(rows));
    // P0-8: the palette is opaque (the pixel under a result row is the raised surface, not transcript text).
    const rowBox = await js("(() => { const row = document.querySelector('dialog[open].wb-command-center .wb-command-results'); const r = row.getBoundingClientRect(); return { x: r.left + r.width * 0.92, y: r.top + 4 }; })()");
    const under = await pixel(rowBox.x, rowBox.y);
    const raised = rgbOf(tokens.tokens.raised);
    report.tokens[toneName].paletteSample = { under, raised };
    // The scrim covers the sidebar too: the sidebar pixel is darker or tinted relative to the sidebar token.
    const sidebarPoint = await js("(() => { const r = document.querySelector('#wb-navigation').getBoundingClientRect(); return { x: r.left + r.width - 12, y: r.bottom - 120 }; })()");
    const sidebarPixel = await pixel(sidebarPoint.x, sidebarPoint.y);
    const sidebarToken = rgbOf(await js("(() => { const p = document.createElement('i'); document.querySelector('.app-shell').append(p); p.style.color = 'var(--wb-sidebar)'; const c = getComputedStyle(p).color; p.remove(); return c; })()"));
    report.tokens[toneName].scrimSample = { sidebarPixel, sidebarToken };
    assert(Math.abs(sidebarPixel.r - sidebarToken.r) + Math.abs(sidebarPixel.g - sidebarToken.g) + Math.abs(sidebarPixel.b - sidebarToken.b) >= 6,
      toneName + " the scrim dims the sidebar " + JSON.stringify(report.tokens[toneName].scrimSample));
    // A-P1-2: the scrim dims the title bar with the same token (an undimmed bar is exactly the canvas colour).
    const barPoint = await js("(() => { const r = document.querySelector('.shell-titlebar').getBoundingClientRect(); return { x: r.left + r.width * 0.55, y: r.top + 5 }; })()");
    const barPixel = await pixel(barPoint.x, barPoint.y);
    const canvasToken = rgbOf(await js("(() => { const p = document.createElement('i'); document.querySelector('.app-shell').append(p); p.style.color = 'var(--wb-canvas)'; const c = getComputedStyle(p).color; p.remove(); return c; })()"));
    report.tokens[toneName].titleBarScrim = { barPixel, canvasToken };
    assert(Math.abs(barPixel.r - canvasToken.r) + Math.abs(barPixel.g - canvasToken.g) + Math.abs(barPixel.b - canvasToken.b) >= 6,
      toneName + " the scrim dims the title bar " + JSON.stringify(report.tokens[toneName].titleBarScrim));
    assert(Math.abs(under.r - raised.r) + Math.abs(under.g - raised.g) + Math.abs(under.b - raised.b) <= 30, toneName + " opaque command center " + JSON.stringify(under));
    report.tokens[toneName].backdrop = await js("getComputedStyle(document.querySelector('dialog[open].wb-command-center'), '::backdrop').backgroundColor");
    assert(await clickText(".wb-command-option", "/btw"), "side chat command");
    await until(() => js("Boolean(document.querySelector('.wb-sidechat'))"), Boolean, "side chat pane");
    await delay(300);
    const side = await capture(toneName, "side-chat");
    assert.deepEqual(side.failures, [], toneName + " side chat contrast");
    // R5-P2-4: the side-chat composer spans the pane with equal padding on both sides.
    const sideBox = await js(`(() => { const pane = document.querySelector('.wb-sidechat').getBoundingClientRect(), box = document.querySelector('.wb-sidechat-composer').getBoundingClientRect();
      const host = document.querySelector(".wb-sidechat").closest("[data-dock-pane]").getBoundingClientRect(); return { left: box.left - host.left, right: host.right - box.right, width: box.width, pane: host.width, section: pane.width }; })()`);
    report.tokens[toneName].sideChatBox = sideBox;
    assert(Math.abs(sideBox.left - sideBox.right) <= 1 && sideBox.left <= 24, toneName + " side-chat composer is full width " + JSON.stringify(sideBox));
    assert(Math.abs(sideBox.section - sideBox.pane) <= 1, toneName + " the side-chat section fills its dock pane " + JSON.stringify(sideBox));
    const sideEmpty = await js("document.querySelector('.wb-sidechat .wb-empty-state')?.textContent ?? ''");
    assert(/Ask about this session|就本会话提问/.test(sideEmpty) && !/last [0-9]+ messages|最近 [0-9]+ 条/.test(sideEmpty), toneName + " side chat has an empty state with no message count: " + sideEmpty);

    // Ctrl+/ cheat sheet: rows, key caps, conditions and group headings.
    keyCombo("/", ["control"]);
    await until(() => js("Boolean(document.querySelector('dialog[open].wb-shortcut-sheet .wb-shortcut-row'))"), Boolean, "shortcut sheet");
    await delay(200);
    const sheet = await capture(toneName, "shortcut-sheet", { contrastScope: "dialog[open].wb-shortcut-sheet" });
    assert(sheet.measured >= 40, toneName + " shortcut sheet text measured (" + sheet.measured + ")");
    // N-P2-11: group headings start at one height and only one element scrolls.
    const sheetLayout = await js(`(() => {
      const dialog = document.querySelector('dialog[open].wb-shortcut-sheet');
      const tops = [...dialog.querySelectorAll('.wb-shortcut-group h3')].map((node) => Math.round(node.getBoundingClientRect().top));
      const scrollers = [dialog, ...dialog.querySelectorAll('*')].filter((node) => { const o = getComputedStyle(node).overflowY; return (o === 'auto' || o === 'scroll') && node.scrollHeight > node.clientHeight + 1; }).map((node) => node.tagName + '.' + node.className);
      return { firstRowTops: tops.slice(0, 2), scrollers };
    })()`);
    assert(sheetLayout.firstRowTops.length < 2 || sheetLayout.firstRowTops[0] === sheetLayout.firstRowTops[1], toneName + " shortcut headings share a top " + JSON.stringify(sheetLayout));
    assert(sheetLayout.scrollers.length <= 1, toneName + " one scroller in the shortcut sheet " + JSON.stringify(sheetLayout));
    assert.deepEqual(sheet.failures, [], toneName + " shortcut sheet contrast");
    keyCombo("Escape");
    await until(() => js("!document.querySelector('dialog[open].wb-shortcut-sheet')"), Boolean, "shortcut sheet closed");

    // Session Details (W08) and the Undo notice a closed pane leaves.
    await inspectorTab(L.details);
    await until(() => js("Boolean(document.querySelector('.wb-session-details:not([hidden]) [data-details-section=activity]'))"), Boolean, "session details");
    await delay(150);
    const details = await capture(toneName, "session-details", { contrastScope: ".wb-session-details:not([hidden])" });
    assert(details.measured >= 12, toneName + " session details text measured (" + details.measured + ")");
    assert.deepEqual(details.failures, [], toneName + " session details contrast");
    await js("document.querySelector('[data-dock-tab=details]')?.closest('.wb-dock-tab')?.querySelector('.wb-dock-tab-close')?.click()");
    await until(() => js("Boolean(document.querySelector('.wb-undo-notice'))"), Boolean, "undo notice after closing the pane");
    const undoNotice = await capture(toneName, "undo-notice", { contrastScope: ".wb-undo-notice" });
    assert(undoNotice.measured >= 3, toneName + " undo notice text measured");
    assert.deepEqual(undoNotice.failures, [], toneName + " undo notice contrast");
    await js("document.querySelector('.wb-undo-notice button').click()");
    await until(() => js("Boolean(document.querySelector('.wb-session-details:not([hidden])')) && !document.querySelector('.wb-undo-notice')"), Boolean, "pane reopened by Undo");

    // Approval layer docked above the composer.
    s.emit({ type: "extension_ui_request", id: "visual-approval-" + toneName, method: "confirm", title: locale === "zh" ? "允许运行 PowerShell 命令？" : "Allow PowerShell command?",
      message: "npm test -- --runInBand\nWorking directory: project" });
    await until(() => js("Boolean(document.querySelector('.wb-approval-dock'))"), Boolean, "approval dock");
    await delay(250);
    const dock = await js(`(() => {
      const node = document.querySelector('.wb-approval-dock');
      const style = getComputedStyle(node);
      const allow = [...node.querySelectorAll('button')].pop();
      return { edge: style.borderInlineStartColor, edgeWidth: style.borderInlineStartWidth, shadow: style.boxShadow, background: style.backgroundColor,
        animation: style.animationName, radius: style.borderTopLeftRadius, allow: getComputedStyle(allow).backgroundColor };
    })()`);
    report.tokens[toneName].approval = dock;
    assert.equal(dock.radius, "12px", "approval card radius 12");
    assert.equal(dock.allow, tokens.tokens.accent, "the approve action uses the single accent");
    assert.notEqual(dock.shadow, "none");
    const approval = await capture(toneName, "approval");
    assert.deepEqual(approval.failures, [], toneName + " approval contrast");
    assert(await clickText(".wb-approval-dock button", "^" + L.deny + "$"), "deny the fixture approval");
    await until(() => js("!document.querySelector('.wb-approval-dock')"), Boolean, "approval answered");

    }

    // Settings center (round 4): opened from the command center, every page captured and audited.
    if (run("settings")) {
    keyCombo("K", ["control"]);
    await until(() => js("Boolean(document.querySelector('dialog[open].wb-command-center'))"), Boolean, "command center for settings");
    assert(await clickText(".wb-command-option strong", "^" + L.settings + "$"), "settings command");
    await until(() => js("document.activeElement?.closest('.wb-settings') !== null && Boolean(document.querySelector('.wb-settings[role=dialog]'))"), Boolean, "settings took focus");
    await delay(250);
    {
      const state = await js(`(() => ({ title: document.querySelector('.shell-session-title')?.textContent.trim(),
        titleIsButton: Boolean(document.querySelector('.shell-session-title button')), breadcrumb: Boolean(document.querySelector('.shell-breadcrumb')),
        badge: Boolean(document.querySelector('.shell-titlebar .wb-badge')), changes: Boolean(document.querySelector('.shell-changes')),
        inspectorToggle: Boolean(document.querySelector('.shell-titlebar-actions button[aria-pressed]')) }))()`);
      assert.equal(state.title, L.settings, toneName + " Settings title bar names the page " + JSON.stringify(state));
      assert(!state.titleIsButton && !state.breadcrumb && !state.badge && !state.changes && !state.inspectorToggle, toneName + " Settings title bar has no session chrome " + JSON.stringify(state));
    }
    const pages = await js("[...document.querySelectorAll('.wb-settings-nav-row[data-page]')].filter((node) => node.dataset.page !== 'plugins').map((node) => node.dataset.page)");
    report.settingsTabs = pages;
    for (const id of pages) {
      await js(`document.querySelector('.wb-settings-nav-row[data-page="${id}"]').click()`);
      await until(() => js(`document.querySelector('.wb-settings')?.dataset.page === "${id}" && !document.querySelector('.wb-settings-column .wb-settings-empty')`), Boolean, "settings page " + id);
      await delay(180);
      const settings = await capture(toneName, "settings-" + id, { contrastScope: ".wb-settings" });
      assert.deepEqual(settings.failures, [], `${toneName} settings page ${id} contrast`);
    }
    keyCombo("Escape");
    await until(() => js("!document.querySelector('.wb-settings')"), Boolean, "Escape closes settings");
    report.localeAfterSettings = await js("document.documentElement.lang");
    // Keep the run in its capture language whatever the Settings pages wrote.
    await setPreference("general.locale", locale);
    await until(() => js("document.documentElement.lang"), (value) => value === (locale === "zh" ? "zh-CN" : "en"), "capture language");
    await s.settle();
    }
  }

  // Round B (P0-1): at 1242, 1280 and 1440 px the inspector is a column; Deny / Allow once and Send are the
  // topmost element at their centre, and the transcript and composer never sit under the panel.
  if (run("hit")) {
    await setTone("charcoal");
    await view(L.code);
    report.hitTests = {};
    const topmost = (selector, pattern) => js(`(() => {
      const re = new RegExp(${JSON.stringify("PATTERN")}.replace("PATTERN", ${JSON.stringify(pattern || "")}));
      const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.getClientRects().length && (!${JSON.stringify(pattern || "")} || re.test(item.textContent.trim())));
      if (!node) return { found: false };
      const r = node.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      // R5-P1-12: the element under the pointer must be this very button (or a child of it); an empty answer or a stringified
      // SVG className can never pass, and a failure names what was hit instead.
      const owner = hit ? hit.closest('button') : null;
      const composer = document.querySelector('.wb-conversation .composer, .composer-zone')?.getBoundingClientRect();
      const clipped = r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
      const label = (item) => item ? (item.getAttribute('aria-label') || item.textContent.trim() || item.tagName).slice(0, 40) : '';
      return { found: true, top: owner === node, clipped, hit: label(owner) || (hit ? hit.tagName : ''), target: label(node),
        belowComposerTop: Boolean(composer && node.closest('.composer-zone') === null && r.bottom > composer.top + 0.5 && r.top < composer.bottom) };
    })()`);
    // 1242, 1280 and 1440 px in English, then 1242 px again in Chinese (the longest button labels).
    for (const [width, lang] of [[1242, "en"], [1280, "en"], [1440, "en"], [1242, "zh"], [1024, "en"], [1024, "zh"], [2200, "en"], [2200, "zh"]]) {
      await setPreference("general.locale", lang);
      await until(() => js("document.documentElement.lang"), (value) => value === (lang === "zh" ? "zh-CN" : "en"), "hit language " + lang);
      const tag = lang === "zh" ? width + "-zh" : String(width);
      s.win.setContentSize(width, 860);
      await until(() => js("innerWidth"), (value) => Math.abs(value - width) <= 2, "window width " + width);
      if (await js("document.querySelector('#wb-inspector')?.hidden !== false")) await inspectorTab(L.details);
      await delay(250);
      const layout = await js(`(() => {
        const rect = (selector) => { const node = document.querySelector(selector); if (!node || !node.getClientRects().length) return null; const r = node.getBoundingClientRect(); return { left: r.left, right: r.right }; };
        return { inspector: rect('#wb-inspector'), composer: rect('.wb-conversation .composer'), transcript: rect('.wb-conversation .transcript-inner, .wb-conversation .wb-transcript-rows') };
      })()`);
      // R5-P1-10, round 9a: the tab strip never shows a half-cut tab or runs under the ⋯ / + cluster; tabs that do not fit wait in the More tabs menu.
      const strip = await js(`(${tabStripAudit.toString()})('#wb-inspector')`);
      const closeVisible = await js("[...document.querySelectorAll('#wb-inspector .wb-dock-tabs .wb-dock-tab-close')].filter((node) => Number(getComputedStyle(node).opacity) > 0.01).length");
      report.tabStrip = report.tabStrip || {};
      report.tabStrip[tag] = strip;
      assert(strip && strip.tabs >= 1, width + " tab strip present");
      assertTabStrip(assert, strip, lang, tag + " inspector tabs");
      strip.closeVisible = closeVisible;
      assert.equal(strip.closeVisible, 0, tag + " tab close marks show on hover only " + JSON.stringify(strip));
      // Below 1100 px the inspector may overlay the page (the column checks apply from there up).
      if (width >= 1100) {
        assert(layout.inspector, width + " inspector shown");
        assert(layout.composer.right <= layout.inspector.left + 1, width + " composer clear of the inspector " + JSON.stringify(layout));
      }
      s.emit({ type: "extension_ui_request", id: "hit-approval-" + tag, method: "confirm", title: lang === "zh" ? "允许运行 PowerShell 命令？" : "Allow PowerShell command?",
        message: "npm run test:visual -- --grep settings\nWorking directory: C:\\dev\\project" });
      await until(() => js("Boolean(document.querySelector('.wb-approval-dock button'))"), Boolean, "approval dock " + tag);
      await delay(200);
      const allow = await topmost(".wb-approval-dock button", "^(Allow once|仅允许一次)$");
      const deny = await topmost(".wb-approval-dock button", "^(Deny|拒绝)$");
      const card = await js(`(() => {
        const dock = document.querySelector('.wb-approval-dock');
        const rect = dock.getBoundingClientRect();
        const zone = document.querySelector('.composer-zone').getBoundingClientRect();
        const foot = dock.querySelector('.wb-approval-foot').getBoundingClientRect();
        const head = dock.querySelector('.wb-approval-head');
        return { clipped: dock.scrollWidth > dock.clientWidth + 1, footHeight: Math.round(foot.height), insideZone: rect.left >= zone.left - 1 && rect.right <= zone.right + 1,
          buttons: [...dock.querySelectorAll('.wb-review-actions button')].map((button) => Math.round(button.getBoundingClientRect().height)),
          mode: dock.querySelector('.wb-approval-mode')?.textContent, headWraps: head.getBoundingClientRect().height > 32,
          keys: dock.querySelector('.wb-approval-keys')?.textContent };
      })()`);
      report.approvalCard = report.approvalCard || {};
      report.approvalCard[tag] = card;
      assert.equal(card.clipped, false, tag + " approval card is not clipped");
      assert.equal(card.footHeight, 30, tag + " approval footer is one 30 px row " + JSON.stringify(card));
      assert(card.buttons.every((height) => height === 30), tag + " approval buttons are 30 px");
      assert.equal(card.insideZone, true, tag + " approval card stays inside the composer column");
      assert.equal(card.headWraps, false, tag + " approval title row does not wrap");
      assert.match(card.mode, lang === "zh" ? /模式 · 需要确认$/ : / mode · needs confirmation$/, tag + " mode label");
      await shot("hit-" + tag);
      assert(allow.found && allow.top && allow.hit && !allow.clipped, tag + " Allow once is the button at its own centre " + JSON.stringify(allow));
      assert(deny.found && deny.top && deny.hit && !deny.clipped, tag + " Deny is the button at its own centre " + JSON.stringify(deny));
      assert(await clickText(".wb-approval-dock button", "^(Deny|拒绝)$"), "deny " + tag);
      await until(() => js("!document.querySelector('.wb-approval-dock')"), Boolean, "approval answered " + tag);
      const send = await topmost(".wb-conversation .send-button");
      assert(send.found && send.top && send.hit && !send.clipped && !send.belowComposerTop, tag + " Send is the button at its own centre, inside the viewport " + JSON.stringify(send));
      report.hitTests[tag] = { layout, allow, deny, send };
    }
    await setPreference("general.locale", locale);
    await until(() => js("document.documentElement.lang"), (value) => value === (locale === "zh" ? "zh-CN" : "en"), "language restored after hit tests");
  }

  // Round B evidence (N-P1-20): the states a reviewer asks for first, in English and Chinese. Each is captured with the
  // palette of the moment and audited for contrast; the Chinese pass also checks that no English interface string is left.
  if (run("evidence")) {
    await setTone("charcoal");
    report.evidence = {};
    const ENGLISH_UI = /^(Settings|Customize|Agents|New session|Search|Code|Chat|Sessions|Today|Yesterday|Retry|Restart|Deny|Allow once|Describe a task|Find|No results|Changes|Files|Side chat|Session details|Starting|Could not start|Copy diagnostics|Open logs)\b/;
    const leaks = () => js(`(() => {
      const re = ${ENGLISH_UI.toString()};
      const skip = '.message-content, .wb-session-title, pre, code, textarea, [data-session-title], .shell-session-title, .wb-session-row-title';
      const found = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue.trim();
        const parent = node.parentElement;
        if (!text || !parent || !parent.getClientRects().length || parent.closest(skip)) continue;
        if (re.test(text)) found.push(text.slice(0, 60));
      }
      return found;
    })()`);
    const useLocale = async (target) => {
      await setPreference("general.locale", target);
      await until(() => js("document.documentElement.lang"), (value) => value === (target === "zh" ? "zh-CN" : "en"), "language " + target);
      await s.settle();
    };
    const shotOf = async (name, localeName, opts = {}) => {
      const file = await shot(`${name}-${localeName}`);
      report.screens[`${name}-${localeName}`] = path.basename(file);
      const audit = await page(contrastAudit, opts.scope || ".app-shell");
      report.contrast[`${name}-${localeName}`] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures.slice(0, 8) };
      if (!opts.allowContrast) assert.deepEqual(audit.failures, [], `${name} ${localeName} contrast`);
      if (localeName === "zh" && !opts.allowEnglish) {
        const found = await leaks();
        report.evidence[`${name}-zh-english`] = found;
        assert.deepEqual(found, [], `${name} zh shows English interface text`);
      }
      return audit;
    };
    const resize = async (width, height) => {
      s.win.setContentSize(width, height);
      await until(() => js("innerWidth"), (value) => Math.abs(value - width) <= 2, `window ${width}`);
      await delay(250);
    };
    // Geometry of the recovery row (Retry) against the transcript viewport, the composer and the connection card.
    const recoveryState = () => js(`(() => {
      const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      const row = document.querySelector('.wb-failed-turn');
      const buttons = row ? [...row.querySelectorAll(':scope > button')] : [];
      const retry = buttons[0];
      const r = rect(row), v = rect(document.querySelector('.wb-conversation .transcript')), z = rect(document.querySelector('.composer-zone'));
      const card = document.querySelector('.shell-connection-card');
      const c = rect(card), b = rect(retry);
      let retryHit = false;
      if (retry) {
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        retryHit = Boolean(hit && hit.closest('button') === retry);
      }
      const actions = row ? [...buttons, ...row.querySelectorAll(':scope > details > summary')] : [];
      const tops = new Set(actions.map((node) => Math.round(node.getBoundingClientRect().top)));
      return { win: innerHeight, conv: rect(document.querySelector('.wb-conversation')), cardText: card ? card.innerText : "", buttons: buttons.length, row: r, viewport: v, zone: z, card: Boolean(card),
        insideTranscript: Boolean(r && v && r.top >= v.top - 1 && r.bottom <= v.bottom + 1),
        clearOfComposer: Boolean(r && z && r.bottom <= z.top + 1),
        retryHit, wrapped: tops.size > 1,
        cardClearOfRow: Boolean(!c || (r && r.bottom <= c.top + 1)),
        cardInsideZone: Boolean(!c || (z && c.top >= z.top - 1 && c.bottom <= z.bottom + 1)) };
    })()`);
    await resize(1280, 800);

    for (const localeName of ["en", "zh"]) {
      await useLocale(localeName);
      await view(L_BY[localeName].code);

      // A-P1-3: user bubbles, reply prose and the composer end on the same right edge (within 1 px).
      const edges = await js(`(() => {
        const right = (node) => node ? Math.round(node.getBoundingClientRect().right * 10) / 10 : null;
        return { bubble: right(document.querySelector('.wb-conversation .user-message .message-content')),
          prose: right(document.querySelector('.wb-conversation .assistant-message .message-content')),
          composer: right(document.querySelector('.wb-conversation .composer')) };
      })()`);
      report.evidence[`edges-${localeName}`] = edges;
      assert(edges.bubble && edges.prose && edges.composer, 'edges measured ' + JSON.stringify(edges));
      assert(Math.abs(edges.bubble - edges.composer) <= 1 && Math.abs(edges.prose - edges.composer) <= 1, 'bubble, prose and composer share the right edge ' + JSON.stringify(edges));

      // Owner content: the title-bar star has a name and a tooltip, and a double-click shows the channel promo in the UI language
      // (en: only the channel name is Chinese; zh: unchanged).
      await until(() => js("Boolean(document.querySelector('.shell-star'))"), Boolean, "the star chunk loads " + localeName);
      const star = await js(`(() => { const node = document.querySelector('.shell-star'); return node ? { label: node.getAttribute('aria-label'), title: node.title, hit: document.elementFromPoint(node.getBoundingClientRect().x + node.offsetWidth / 2, node.getBoundingClientRect().y + node.offsetHeight / 2)?.closest('button') === node } : null; })()`);
      assert(star && star.label && star.title && star.hit, 'the star is a named, hit-testable control ' + JSON.stringify(star));
      assert.equal(star.label, localeName === "zh" ? "北辰流星" : "Meteor");
      assert.equal(star.title, localeName === "zh" ? "双击或按 Enter 看流星" : "Double-click or press Enter for a meteor");
      await js("document.querySelector('.shell-star').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
      const promo = await until(() => js("document.querySelector('.shell-star .meteor-promo')?.textContent ?? ''"), Boolean, "meteor promo " + localeName);
      assert.equal(promo, localeName === "zh" ? "关注 B 站的北辰捡垃圾" : "Follow 北辰捡垃圾 on Bilibili");
      if (localeName !== "zh") assert.doesNotMatch(promo.replace("北辰捡垃圾", ""), /[㐀-鿿]/, "the English promo has no Chinese apart from the channel name");
      await shotOf("meteor-promo", localeName);
      const promoBox = await js("(() => { const node = document.querySelector('.shell-star .meteor-promo'); return node ? { events: getComputedStyle(node).pointerEvents, caret: getComputedStyle(node, '::before').content } : null; })()");
      assert(promoBox && promoBox.events === 'none' && promoBox.caret !== 'none', 'the promo ignores the pointer and has a caret ' + JSON.stringify(promoBox));
      // C9-P2-3 (round 9b): the bubble hangs below the title bar under the star, so it never covers the session title or the breadcrumb.
      const promoPlacement = `(() => {
        const promo = document.querySelector('.shell-star .meteor-promo'); const star = document.querySelector('.shell-star');
        const bar = document.querySelector('.shell-titlebar').getBoundingClientRect(); const box = promo.getBoundingClientRect(); const core = star.getBoundingClientRect();
        const overTitle = [...document.querySelectorAll('.shell-titlebar-main *')].filter((node) => node.children.length === 0 && node.textContent.trim()).some((node) => {
          const r = node.getBoundingClientRect(); return r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top; });
        return { belowBar: box.top >= bar.bottom - 0.5, nearStar: box.left <= core.left + 8 && box.left >= core.left - 12, overTitle, onScreen: box.right <= innerWidth, hits: [],
          bar: [bar.top, bar.bottom], box: [box.top, box.bottom, box.left, box.right] };
      })()`;
      const placed = await js(promoPlacement);
      assert(placed.belowBar && placed.nearStar && !placed.overTitle && placed.onScreen, 'the promo hangs below the title bar under the star and covers no title text (' + localeName + ') ' + JSON.stringify(placed));
      await until(() => js("!document.querySelector('.shell-star .meteor-promo')"), Boolean, "meteor promo ends " + localeName, 9000);
      // The same rule with the sidebar collapsed.
      const navToggle = ".shell-titlebar-brand .wb-icon-btn";
      if (await js(`document.querySelector('${navToggle}')?.getAttribute('aria-pressed') === 'true'`)) {
        await js(`document.querySelector('${navToggle}').click()`);
        await until(() => js(`document.querySelector('${navToggle}')?.getAttribute('aria-pressed')`), (value) => value === 'false', "sidebar collapses for the promo " + localeName);
        await js("document.querySelector('.shell-star').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
        await until(() => js("Boolean(document.querySelector('.shell-star .meteor-promo'))"), Boolean, "meteor promo, sidebar collapsed " + localeName);
        const placedCollapsed = await js(promoPlacement);
        assert(placedCollapsed.belowBar && placedCollapsed.nearStar && !placedCollapsed.overTitle && placedCollapsed.onScreen, 'the promo keeps the rule with the sidebar collapsed (' + localeName + ') ' + JSON.stringify(placedCollapsed));
        await shotOf("meteor-promo-collapsed", localeName);
        await until(() => js("!document.querySelector('.shell-star .meteor-promo')"), Boolean, "collapsed meteor promo ends " + localeName, 9000);
        await js(`document.querySelector('${navToggle}').click()`);
        await until(() => js(`document.querySelector('${navToggle}')?.getAttribute('aria-pressed')`), (value) => value === 'true', "sidebar reopens after the promo " + localeName);
      }
      // Keyboard: Enter on the focused star sends the meteor as well.
      await js("document.querySelector('.shell-star').focus(); document.querySelector('.shell-star').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
      await until(() => js("Boolean(document.querySelector('.shell-star .meteor-promo'))"), Boolean, "meteor promo from the keyboard " + localeName);
      await until(() => js("!document.querySelector('.shell-star .meteor-promo')"), Boolean, "keyboard meteor promo ends " + localeName, 9000);
      // A7-P2-3: with reduced motion the star still answers (bubble without the flight).
      const motionBefore = await js("document.querySelector('.app-shell').getAttribute('data-motion')");
      await js("document.querySelector('.app-shell').setAttribute('data-motion', 'reduce'); document.querySelector('.shell-star').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
      await until(() => js("Boolean(document.querySelector('.shell-star .meteor-promo'))"), Boolean, "meteor promo under reduced motion " + localeName);
      assert.equal(await js("document.querySelector('.shell-star').dataset.reduced"), "true", "the reduced flag is set");
      assert.equal(await js("getComputedStyle(document.querySelector('.shell-star .star-core')).animationName"), "none", "no flight animation under reduced motion");
      await js(`(() => { const app = document.querySelector('.app-shell'); const before = ${JSON.stringify(motionBefore)}; before === null ? app.removeAttribute('data-motion') : app.setAttribute('data-motion', before); })()`);
      await until(() => js("!document.querySelector('.shell-star .meteor-promo')"), Boolean, "reduced-motion promo ends " + localeName, 6000);

      // Ctrl+F over the seeded transcript.
      await js("document.querySelector('.wb-conversation textarea')?.focus()");
      keyCombo("F", ["control"]);
      await until(() => js("Boolean(document.querySelector('.wb-find-bar input'))"), Boolean, "find bar " + localeName);
      await typeText("tests");
      await until(() => js("document.querySelector('.wb-find-count')?.textContent"), (value) => localeName === "zh" ? /^\d+ \/ \d+$/.test(value) : /^\d+ of \d+$/.test(value), "find count " + localeName);
      await shotOf("find-bar", localeName);
      keyCombo("Escape");
      await until(() => js("!document.querySelector('.wb-find-bar')"), Boolean, "find bar closed");

      // One art theme inside the Polaris shell (tokens plus the background art; no glass, blur or glow).
      await setPreference("appearance.theme", "wuxia");
      await until(tone, (value) => value === "charcoal" && true, "art theme tone");
      await until(() => js("document.querySelector('.app-shell').classList.contains('theme-wuxia')"), Boolean, "wuxia theme applied");
      await s.settle();
      const art = await js(`(() => {
        const shell = document.querySelector('.app-shell');
        const composer = getComputedStyle(document.querySelector('.wb-conversation .composer'));
        const stack = [...document.querySelectorAll('.app-shell *')].filter((node) => { const c = getComputedStyle(node); return c.backdropFilter !== 'none' && c.backdropFilter !== ''; }).length;
        return { art: getComputedStyle(shell).getPropertyValue('--wb-art').trim().slice(0, 40), blurred: stack, composerBackground: composer.backgroundColor, composerShadow: composer.boxShadow.slice(0, 60) };
      })()`);
      report.evidence[`art-${localeName}`] = art;
      assert(art.art.includes("theme-wuxia"), "the art theme supplies its background art through --wb-art " + JSON.stringify(art));
      assert.equal(art.blurred, 0, "no element in the shell uses backdrop-filter");
      await shotOf("art-theme", localeName);
      await setPreference("appearance.theme", "codex");
      await until(() => js("document.querySelector('.app-shell').classList.contains('theme-codex')"), Boolean, "obsidian restored");
      await s.settle();

      // R5-P2-13: a running turn does not dim the composer, and the running mark on the session row is visible.
      s.emit({ type: "agent_start" });
      await until(() => js("Boolean(document.querySelector('.composer.streaming, .composer [aria-label*=Stop], .composer [aria-label*=停止]'))"), Boolean, "running state " + localeName);
      await delay(600);
      const running = await js(`(() => {
        const effective = (node) => { let value = 1; for (let item = node; item; item = item.parentElement) value *= Number(getComputedStyle(item).opacity); return Math.round(value * 100) / 100; };
        const pick = (selector) => { const node = document.querySelector(selector); return node ? effective(node) : null; };
        const dot = document.querySelector('.wb-session-status[data-status=running] > i');
        const r = dot ? dot.getBoundingClientRect() : null;
        return { composer: pick('.composer'), input: pick('.composer textarea'), inputDisabled: Boolean(document.querySelector('.composer textarea')?.disabled),
          newSession: pick('.wb-new-session'), dot: r ? { w: r.width, h: r.height } : null, dotColor: dot ? getComputedStyle(dot).backgroundColor : null };
      })()`);
      report.evidence[`running-${localeName}`] = running;
      assert(running.composer === 1 && running.input === 1 && !running.inputDisabled, "the composer is not dimmed while a turn runs " + JSON.stringify(running));
      // A4-P2-1: the dock ⋯ is not drawn lit when no menu is open and the pointer is elsewhere.
      const moreState = await js(`(() => {
        const more = document.querySelector('#wb-inspector .wb-dock-actions button.wb-dock-action[aria-haspopup=menu]');
        if (!more) return null;
        const style = getComputedStyle(more);
        return { expanded: more.getAttribute('aria-expanded'), hover: more.matches(':hover'), focus: more.matches(':focus'), pressed: more.getAttribute('aria-pressed'), bg: style.backgroundColor };
      })()`);
      report.evidence["dock-more-" + localeName] = moreState;
      if (moreState && moreState.expanded !== "true" && !moreState.hover) assert.match(moreState.bg, /^rgba\(0, 0, 0, 0\)|transparent$/, localeName + " dock more button is not lit " + JSON.stringify(moreState));
      assert(running.dot && running.dot.w >= 5 && running.dot.h >= 5, "the current session row shows the running dot while its turn streams " + JSON.stringify(running));
      const chatNav = await js(`(() => { const b = document.querySelector('.shell-view[data-view=chat] > button'); if (!b) return null;
        return { disabled: b.disabled, aria: b.getAttribute('aria-disabled'), title: b.title, opacity: Number(getComputedStyle(b).opacity) }; })()`);
      report.evidence[`chat-nav-${localeName}`] = chatNav;
      assert(chatNav && !chatNav.disabled && chatNav.aria === "true" && chatNav.title.length > 8 && chatNav.opacity === 1, "the Chat item stays readable during a run and says why in its tooltip " + JSON.stringify(chatNav));
      await shotOf("running-turn", localeName);
      s.emit({ type: "agent_settled" });
      await delay(400);

      // Failed turn with Retry (a provider error, its plain-language explanation and the retry actions).
      const stamp = Date.now() + (localeName === "zh" ? 5 : 0);
      const failedMessage = { role: "assistant", content: [], timestamp: stamp, stopReason: "error", errorMessage: "429 Too Many Requests: rate limit",
        api: "openai-completions", provider: "fixture", model: "visual", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } };
      // The run settles first (the composer is idle again), then the provider error lands as the last message of the turn.
      s.emit({ type: "agent_start" }, { type: "agent_settled" });
      await delay(900);
      s.emit({ type: "message_start", message: { ...failedMessage, stopReason: undefined, errorMessage: undefined } }, { type: "message_end", message: failedMessage });
      await until(() => js("Boolean(document.querySelector('.wb-failed-turn button'))"), Boolean, "failed turn actions " + localeName);
      await delay(400);
      report.evidence[`failed-${localeName}`] = await js("document.querySelector('.wb-failed-turn')?.innerText");
      assert.match(report.evidence[`failed-${localeName}`], localeName === "zh" ? /重试/ : /Retry/, "Retry is offered");
      await shotOf("failed-turn", localeName);
      // R5-P0-3 / A-P1-1: the recovery row is reachable without scrolling at every width, in this language.
      report.recovery = report.recovery || {};
      for (const width of [1024, 1242, 1440]) {
        await resize(width, 860);
        await delay(350);
        const state = await recoveryState();
        report.recovery[`${localeName}-${width}`] = state;
        assert(state.buttons >= 1, `${localeName} ${width}: failed-turn buttons exist`);
        assert(state.insideTranscript, `${localeName} ${width}: the failed-turn row is inside the transcript viewport ` + JSON.stringify(state));
        assert(state.clearOfComposer, `${localeName} ${width}: the failed-turn row ends above the composer ` + JSON.stringify(state));
        assert(state.retryHit, `${localeName} ${width}: Retry is the button at its own centre ` + JSON.stringify(state));
        assert.equal(state.wrapped, false, `${localeName} ${width}: the failed-turn actions stay on one row ` + JSON.stringify(state));
      }
      await resize(1280, 800);
      await delay(250);

      // Connection card: the agent stopped, the draft is kept, Restart.
      await js("(() => { const area = document.querySelector('.wb-conversation textarea'); area.focus(); return true; })()");
      s.web.send("backend:status", { state: "stopped", message: localeName === "zh" ? "代理进程已退出（代码 1）" : "The agent exited with code 1" });
      await until(() => js("Boolean(document.querySelector('.shell-connection-card'))"), Boolean, "connection card " + localeName);
      await delay(250);
      await shotOf("connection-card", localeName);
      for (const width of [1024, 1242, 1440]) {
        await resize(width, 860);
        await delay(350);
        const state = await recoveryState();
        report.recovery[`${localeName}-card-${width}`] = state;
        assert(state.card, `${localeName} ${width}: the connection card is shown`);
        assert(!/exited|code 1|退出|代码/.test(state.cardText), `${localeName} ${width}: the card shows no process exit text outside Details ` + JSON.stringify(state.cardText));
        assert(state.cardClearOfRow, `${localeName} ${width}: the connection card does not cover the failed-turn row ` + JSON.stringify(state));
        assert(state.insideTranscript && state.retryHit, `${localeName} ${width}: Retry stays reachable beside the card ` + JSON.stringify(state));
        assert(state.cardInsideZone, `${localeName} ${width}: the card sits in the composer zone ` + JSON.stringify(state));
      }
      await resize(1280, 800);
      await delay(250);
      s.web.send("backend:status", { state: "ready" });
      await until(() => js("!document.querySelector('.shell-connection-card')"), Boolean, "connection card cleared");
    }

    // Sizes: 1024x700 (the sidebar collapses, nothing overflows) and 2560x1440 (the reading column stays 760).
    for (const localeName of ["en", "zh"]) {
      await useLocale(localeName);
      await resize(1024, 700);
      const small = await js(`(() => ({ overflow: document.documentElement.scrollWidth - innerWidth, composer: document.querySelector('.wb-conversation .composer').getBoundingClientRect().right,
        titlebarWrap: document.querySelector('.shell-titlebar').scrollHeight > document.querySelector('.shell-titlebar').clientHeight + 1 }))()`);
      report.evidence[`size-1024-${localeName}`] = small;
      assert(small.overflow <= 0, "no horizontal overflow at 1024 " + JSON.stringify(small));
      assert(small.composer <= 1024, "composer inside the window at 1024");
      assert.equal(small.titlebarWrap, false, "title bar does not wrap at 1024");
      await shotOf("size-1024x700", localeName);
      await resize(2560, 1440);
      const large = await js(`(() => { const rect = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
        return { composer: rect('.wb-conversation .composer'), inner: rect('.transcript-inner'), main: rect('.wb-conversation') }; })()`);
      report.evidence[`size-2560-${localeName}`] = large;
      assert(large.composer.width <= 761, "the composer stays at the reading width at 2560 " + JSON.stringify(large));
      await shotOf("size-2560x1440", localeName);
      await resize(1280, 800);
    }

    // Forced colours: the system palette replaces ours; controls keep a visible boundary.
    await useLocale("en");
    s.web.debugger.attach("1.3");
    try {
      await s.web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
      await delay(400);
      const forced = await js(`(() => ({ matches: matchMedia('(forced-colors: active)').matches,
        send: getComputedStyle(document.querySelector('.wb-conversation .send-button')).borderTopWidth,
        composerBorder: getComputedStyle(document.querySelector('.wb-conversation .composer')).borderTopStyle }))()`);
      report.evidence.forcedColors = forced;
      assert.equal(forced.matches, true, "forced-colors emulation is active");
      // A8-P2-4: placeholders use ButtonText (dimmed), never the system's GrayText green.
      const placeholders = await js(`(() => { const probe = (name) => { const node = document.createElement("span"); node.style.color = name; document.body.append(node); const color = getComputedStyle(node).color; node.remove(); return color; };
        const field = document.querySelector(".wb-conversation .composer textarea");
        return { buttonText: probe("ButtonText"), grayText: probe("GrayText"), composer: field ? getComputedStyle(field, "::placeholder").color : null }; })()`);
      report.evidence.forcedPlaceholder = placeholders;
      assert.equal(placeholders.composer, placeholders.buttonText, "the composer placeholder is ButtonText in forced colors: " + JSON.stringify(placeholders));
      await shotOf("forced-colors", "en", { allowContrast: true });
      await useLocale("zh");
      await shotOf("forced-colors", "zh", { allowContrast: true });
      await useLocale("en");
    } finally {
      await s.web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] }).catch(() => undefined);
      s.web.debugger.detach();
    }

    // Boot timeout: the main process never answers the bootstrap request; after ten seconds the boot screen offers Retry.
    {
      const { ipcMain } = require("electron");
      const original = ipcMain._invokeHandlers?.get("app:bootstrap");
      assert(original, "bootstrap handler found");
      ipcMain.removeHandler("app:bootstrap");
      ipcMain.handle("app:bootstrap", () => new Promise(() => undefined));
      try {
        s.web.reload();
        await until(() => js("Boolean(document.querySelector('.shell-boot'))"), Boolean, "boot screen", 20_000);
        await until(() => js("Boolean(document.querySelector('.shell-boot-actions'))"), Boolean, "boot timeout actions", 20_000);
        await delay(250);
        report.evidence.boot = { en: await js("document.querySelector('.shell-boot').innerText") };
        // R5-P2-2: the boot message is 13 px and the window can still be dragged.
        const bootLook = await js("(() => ({ size: getComputedStyle(document.querySelector('.shell-boot p')).fontSize, drag: getComputedStyle(document.querySelector('.shell-boot-drag')).webkitAppRegion }))()");
        assert.equal(bootLook.size, '13px', 'boot text is 13 px ' + JSON.stringify(bootLook));
        assert.equal(bootLook.drag, 'drag', 'boot screen keeps a drag region ' + JSON.stringify(bootLook));
        await shotOf("boot-timeout", "en");
        await useLocale("zh");
        await delay(250);
        report.evidence.boot.zh = await js("document.querySelector('.shell-boot').innerText");
        assert.match(report.evidence.boot.zh, /重试/, "boot timeout is Chinese");
        await shotOf("boot-timeout", "zh", { allowEnglish: true });
      } finally {
        ipcMain.removeHandler("app:bootstrap");
        ipcMain.handle("app:bootstrap", original);
        s.web.reload();
      }
      await until(() => js("Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "workbench back after boot test", 30_000);
      await useLocale(locale);
    }

    // Empty session: a new session in each language.
    for (const localeName of ["en", "zh"]) {
      await useLocale(localeName);
      await js("document.querySelector('.wb-new-session')?.click()");
      await until(() => js("Boolean(document.querySelector('.empty-state'))"), Boolean, "empty session " + localeName, 30_000);
      await delay(300);
      // A-P1-4 / R5-P1-11: an empty session keeps the inspector closed, and its row is in the sidebar and current.
      const emptyShell = await js(`(() => ({ inspectorHidden: document.querySelector('#wb-inspector')?.hidden !== false,
        current: [...document.querySelectorAll('.wb-session-row.current')].map((row) => row.getAttribute('data-session-id')),
        seededCurrent: Boolean(document.querySelector('[data-session-id="${s.seeded.id}"].current')) }))()`);
      report.evidence[`empty-shell-${localeName}`] = emptyShell;
      assert(emptyShell.inspectorHidden, "the inspector stays closed on an empty session " + JSON.stringify(emptyShell));
      assert(emptyShell.current.length === 1 && !emptyShell.seededCurrent, "the new session is listed and current " + JSON.stringify(emptyShell));
      await shotOf("empty-session", localeName);
      if (localeName === "en") report.evidence.emptyState = await js("document.querySelector('.empty-state').innerText");
    }
    // Back to the seeded session for the audits that follow.
    await js(`document.querySelector('[data-session-id="${s.seeded.id}"] .wb-session-open')?.click()`);
    await until(() => js("Boolean(document.querySelector('.message-content table'))"), Boolean, "seeded session reopened", 30_000);
    // The audits that follow read the table and tool-count rows near the top of the transcript.
    await js("document.querySelector('.transcript')?.scrollTo({ top: 0 })");
    await until(() => js("Boolean(document.querySelector('.message-content td') && document.querySelector('.wb-tool-counts strong') && document.querySelector('.shell-changes'))"), Boolean, "table, tool counts and the changes counter mounted", 20_000);
    await useLocale(locale);
  }

  if (focus.length) { report.passed = true; report.focus = focus; return; }
  // V04 typography from computed styles.
  await setTone("charcoal");
  const typography = await page(typographyAudit);
  report.typography = typography;
  // Round 4 stacks (preferences.ts UI_STACK / MONO_STACK): Windows fonts first, set on .app-shell by the appearance preferences.
  for (const sample of typography.ui.filter(Boolean)) assert.match(sample.family, /^"Segoe UI Variable Text", "Microsoft YaHei UI"/, "UI stack " + sample.selector);
  for (const sample of typography.code.filter(Boolean)) assert.match(sample.family, /^"Cascadia Code"/, "code stack " + sample.selector);
  const numerals = typography.numerals.filter(Boolean);
  assert(numerals.length >= 4, "numeric samples found");
  for (const sample of numerals) assert.match(sample.numeric, /tabular-nums/, "tabular numerals " + sample.selector);

  // V16 chroma census: every chromatic colour on chrome is the accent family or a status colour.
  const families = (toneName) => {
    const t = report.tokens[toneName].tokens;
    return Object.fromEntries(["accent", "good", "wait", "fail", "info", "link"].map((name) => [name, hsl(rgbOf(t[name])).hue]));
  };
  report.chromaSummary = {};
  for (const [screen, colours] of Object.entries(report.chroma)) {
    const toneName = screen.split("-")[0];
    const family = families(toneName);
    const summary = {};
    const strays = [];
    for (const colour of colours) {
      const [r, g, b] = colour.rgb.split(",").map(Number);
      const { hue } = hsl({ r, g, b });
      const nearest = Object.entries(family).sort((one, two) => hueGap(hue, one[1]) - hueGap(hue, two[1]))[0];
      if (hueGap(hue, nearest[1]) > 16) strays.push({ ...colour, hue });
      else summary[nearest[0]] = (summary[nearest[0]] || 0) + colour.count;
    }
    report.chromaSummary[screen] = { families: summary, strays };
    assert.deepEqual(strays, [], screen + " has no stray accent hues");
  }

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
