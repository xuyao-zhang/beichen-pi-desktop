"use strict";

// Round 9a: Settings and the inspector at wide windows, the Layout page's preset screens, the forced-colors Settings
// search, in English and Chinese. Each screen is shot and audited (no clipped text, nothing outside the window).
//   - Settings General and Layout at 1240 and 2200 px: the reading column stays readable and the preset cards stay whole;
//   - Layout with each preset chosen (Focus, Standard, Pro): the chosen card is marked and the preview follows it;
//   - the inspector at 2200 px: it sits inside the window and no tab is clipped;
//   - forced colors: the focused Settings search keeps system colors.
//
//   BEICHEN_SETTINGS_WIDE_QA=<new empty temp folder named beichen-settings-wide-qa-*> electron tests/settings-wide-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay } = require("./fixtures/visual-workbench.cjs");
const shellUi = require("./fixtures/shell-ui.cjs");
const { screenAudit, clickText } = require("./fixtures/coverage.cjs");

const harness = launchVisualWorkbench({ prefix: "beichen-settings-wide-qa-", envName: "BEICHEN_SETTINGS_WIDE_QA", locale: "en", git: true });
const { report } = harness;
report.screens = {};
report.audits = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

void (async () => {
  const s = await harness.boot();
  const { js, page, shot, web, win } = s;
  let locale = "en";
  const exists = (selector) => js(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  const check = async (name, scope, options = {}) => {
    await delay(450);
    report.screens[name] = path.basename(await shot(name));
    const audit = await page(screenAudit, scope || "", locale);
    report.audits[name] = audit;
    assert.deepEqual(audit.words, [], name + ": no engineering words");
    if (!options.allowLeak) assert.deepEqual(audit.leaked, [], name + ": no other-language text");
    assert.deepEqual(audit.outside, [], name + ": nothing leaves the window");
    if (!options.allowClip) assert.deepEqual(audit.clipped, [], name + ": no clipped text");
    assert.equal(audit.pageScroll, false, name + ": no horizontal page scroll");
  };
  const resize = async (width, height) => {
    win.setContentSize(width, height);
    await until(() => js("innerWidth"), (value) => Math.abs(value - width) <= 2, "window " + width);
    await delay(250);
  };
  const press = (key, modifiers) => { s.key(key, modifiers); return s.settle(); };
  const settingsOpen = () => exists(".wb-settings[role=dialog]");
  const openSettings = async (pageId) => {
    if (!await settingsOpen()) { await press(",", ["control"]); await until(settingsOpen, Boolean, "settings opens"); }
    await js(`document.querySelector('.wb-settings-nav-row[data-page=${pageId}]').click()`);
    await until(() => js(`document.querySelector('.wb-settings')?.dataset.page === ${JSON.stringify(pageId)} && !document.querySelector('.wb-settings-column [role=status].wb-settings-empty')`), Boolean, "page " + pageId);
    await s.settle();
  };
  const closeSettings = async () => { if (await settingsOpen()) { await press("Escape"); await until(async () => !(await settingsOpen()), Boolean, "settings closes"); } };
  const setLook = async (next) => {
    await js(shellUi.setLanguage(next)); locale = next;
    await js(shellUi.setTone("charcoal"));
    await s.settle();
  };

  await s.settle();
  for (const locale_ of ["en", "zh"]) {
    await setLook(locale_);
    for (const width of [1240, 2200]) {
      await resize(width, width > 1500 ? 1200 : 780);
      for (const pageId of ["general", "layout"]) {
        await openSettings(pageId);
        const box = await js(`(() => { const column = document.querySelector('.wb-settings-column').getBoundingClientRect(); const nav = document.querySelector('.wb-settings-nav').getBoundingClientRect();
          const cards = [...document.querySelectorAll('.wb-preset')].filter((n) => n.getClientRects().length);
          return { column: Math.round(column.width), navRight: Math.round(nav.right), width: innerWidth, cards: cards.map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.width)]; }) }; })()`);
        report.audits[`settings-${pageId}-${width}-${locale_}-box`] = box;
        assert(box.column <= 1200, `${pageId} ${width} ${locale_}: the reading column stays readable ` + JSON.stringify(box));
        for (const [left, right, wide] of box.cards) assert(left >= box.navRight && right <= box.width && wide >= 120, `${pageId} ${width} ${locale_}: preset cards stay whole ` + JSON.stringify(box));
        if (pageId === "layout") assert.equal(box.cards.length, 4, "four presets");
        await check(`settings-${pageId}-${width}-${locale_}`, ".wb-settings");
      }
      if (width === 1240) {
        // Each preset in turn: the chosen card is marked and the schematic follows it.
        const presetIds = ["focus", "standard", "pro", "knowledge"];
        for (const [index, id] of presetIds.entries()) {
          await js(`document.querySelectorAll('.wb-preset')[${index}].click()`);
          await delay(300);
          const state = await js(`(() => ({ checked: [...document.querySelectorAll('.wb-preset')].map((n) => n.classList.contains('is-checked') || n.getAttribute('aria-checked') === 'true'),
            sidebar: document.querySelector('.wb-layout-preview-sidebar')?.dataset.shown === 'true', inspector: document.querySelector('.wb-layout-preview-inspector')?.dataset.shown === 'true',
            drawn: [...document.querySelectorAll('.wb-layout-preview-sidebar, .wb-layout-preview-inspector')].map((n) => n.getBoundingClientRect().width > 20), hiddenDashed: [...document.querySelectorAll('.wb-layout-preview .is-hidden')].every((n) => ['borderRightStyle', 'borderLeftStyle'].some((k) => getComputedStyle(n)[k] === 'dashed')) }))()`);
          assert.deepEqual(state.checked, presetIds.map((_, i) => i === index), `${id} ${locale_}: only the chosen preset is marked ` + JSON.stringify(state));
          assert.deepEqual(state.drawn, [true, true], `${id} ${locale_}: both panes are always drawn, a hidden one as a dashed outline`);
          assert(state.hiddenDashed, `${id} ${locale_}: a hidden pane is dashed`);
          assert.equal(state.sidebar, id !== "focus", `${id} ${locale_}: the schematic shows the sidebar only outside Focus`);
          assert.equal(state.inspector, id === "pro" || id === "knowledge", `${id} ${locale_}: the schematic shows the inspector only in Pro and Knowledge work`);
          await check(`settings-layout-preset-${id}-${locale_}`, ".wb-settings");
        }
      }
      await closeSettings();
    }
    // The inspector at 2200 px: it sits inside the window and no tab is clipped.
    await resize(2200, 1200);
    await js(clickText(".wb-session-open", "Review the")).catch(() => {});
    if (!await exists("#wb-inspector:not([hidden])")) {
      await js("document.querySelector('.shell-titlebar-actions button[aria-pressed=false]:not([aria-haspopup])')?.click()");
      await until(() => exists("#wb-inspector:not([hidden])"), Boolean, "inspector opens");
    }
    await delay(400);
    const inspector = await js(`(() => { const box = document.querySelector('#wb-inspector').getBoundingClientRect(); const rail = document.querySelector('#wb-inspector .wb-inspector-tabs').getBoundingClientRect();
      const cut = [...document.querySelectorAll('#wb-inspector .wb-inspector-tabs [role=tab]')].filter((t) => { const r = t.getBoundingClientRect(); return r.left < rail.left - 1 || r.right > rail.right + 1; }).map((t) => t.textContent.trim());
      return { width: Math.round(box.width), right: Math.round(box.right), window: innerWidth, cut }; })()`);
    report.audits[`inspector-2200-${locale_}-box`] = inspector;
    assert(inspector.right <= inspector.window + 1 && inspector.width >= 300, `inspector 2200 ${locale_}: sits inside the window ` + JSON.stringify(inspector));
    assert.deepEqual(inspector.cut, [], `inspector 2200 ${locale_}: no tab is clipped ` + JSON.stringify(inspector));
    await check(`inspector-2200-${locale_}`, "#wb-inspector", { allowLeak: true }); // the seeded session content is English
    await resize(1240, 780);
  }

  // Forced colors: the focused Settings search keeps system colors.
  web.debugger.attach("1.3");
  try {
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
    await delay(400);
    for (const locale_ of ["en", "zh"]) {
      await setLook(locale_);
      await openSettings("layout");
      await js("document.querySelector('.wb-settings-search input').focus()");
      await delay(200);
      const search = await js(`(() => { const probe = (c) => { const n = document.createElement('i'); n.style.color = c; document.body.append(n); const v = getComputedStyle(n).color; n.remove(); return v; };
        const input = document.querySelector('.wb-settings-search input'); const style = getComputedStyle(input);
        return { text: probe('ButtonText'), input: style.color, focused: document.activeElement === input }; })()`);
      report.audits[`forced-search-${locale_}`] = search;
      assert(search.focused && search.input === search.text, "forced colors: the focused search keeps ButtonText " + JSON.stringify(search));
      await check(`settings-layout-forced-colors-${locale_}`, ".wb-settings");
      await closeSettings();
    }
  } finally {
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] }).catch(() => undefined);
    web.debugger.detach();
  }
  assert.equal(report.providerRequests, 0, "no provider request");
  assert.deepEqual(report.forbiddenNativeWrites, []);
})().catch((error) => { failed = error; report.failure = String(error?.stack || error); console.error(error); })
  .finally(() => harness.finish(() => console.log(JSON.stringify({ ok: !failed, root: harness.root, screens: Object.keys(report.screens).length }))));
