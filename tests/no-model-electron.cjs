"use strict";

// Round 7 coverage: a profile with no model connected, in English and Chinese, Obsidian and Paper.
// Screens: the Code view's composer ("Choose model", never "unknown"), its model picker, Settings > Models, and
// first-run step 2 with the Subscription / API key choice cards (and the two paths behind them). The fixture
// connects no provider at all; the loopback canary proves no inference or provider request is made.
//
//   BEICHEN_NO_MODEL_QA=<new empty temp folder named beichen-no-model-qa-*> electron tests/no-model-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay } = require("./fixtures/visual-workbench.cjs");
const shellUi = require("./fixtures/shell-ui.cjs");
const { screenAudit, clickText, hits } = require("./fixtures/coverage.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const harness = launchVisualWorkbench({ prefix: "beichen-no-model-qa-", envName: "BEICHEN_NO_MODEL_QA", locale: "en", noModel: true, seed: async () => ({}) });
const { report } = harness;
report.screens = {};
report.audits = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const T = {
  en: { choose: "Choose model", connect: "Connect a model", none: "No available models", subscription: "Subscription", apiKey: "API key", step2: "Step 2 of 3", status: /No model connected yet/ },
  zh: { choose: "选择模型", connect: "连接模型", none: "没有可用模型", subscription: "会员订阅", apiKey: "API 密钥", step2: "第 2 步，共 3 步", status: /尚未连接模型/ },
};


// With nothing connected no provider row is ticked until the person picks one, and the sign-in button waits with a one-line reason.
const PROVIDER_STATE = `(() => { const scope = document.querySelector('.wb-first-run') || document.querySelector('.wb-settings'); const row = scope.querySelector('[data-setting="models.connection"]');
  const button = row?.querySelector('.wb-btn'); const rows = [...scope.querySelectorAll('.wb-provider')];
  return { rows: rows.length, connected: scope.querySelectorAll('.wb-provider .wb-setting-status.is-good').length, checked: scope.querySelectorAll('.wb-provider.is-checked').length,
    ariaChecked: rows.filter((item) => item.getAttribute('aria-checked') === 'true').length, disabled: Boolean(button?.disabled), reason: row?.innerText.replace(/\\s+/g, ' ').trim() ?? '' }; })()`;
async function assertNothingTicked(js, until, label, reasonPattern, capture) {
  const before = await js(PROVIDER_STATE);
  if (before.connected > 0 || before.rows < 2) return before;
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

void (async () => {
  const s = await harness.boot();
  const { js, page, shot } = s;
  if (requireRtx) { assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i); assert.match(s.gpu.compositing, /^enabled/); }
  const screen = async (name, scope, locale) => {
    await delay(450); // overlays and menus fade in; shoot the settled state
    report.screens[name] = path.basename(await shot(name));
    const audit = await page(screenAudit, scope, locale);
    report.audits[name] = audit;
    assert.deepEqual(audit.words, [], name + ": no engineering words");
    assert.deepEqual(audit.leaked, [], name + ": no other-language text");
    assert.deepEqual(audit.outside, [], name + ": nothing leaves the window");
    assert.deepEqual(audit.clipped, [], name + ": no clipped text");
    assert.equal(audit.pageScroll, false, name + ": no horizontal page scroll");
  };
  const closeOverlays = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!await js("Boolean(document.querySelector('.wb-settings-layer, .wb-first-run-layer, .model-reasoning-popover'))")) break;
      s.key("Escape");
      await s.settle();
    }
  };

  for (const locale of ["en", "zh"]) {
    const t = T[locale];
    await js(shellUi.setLanguage(locale));
    for (const tone of ["charcoal", "parchment"]) {
      await js(shellUi.setTone(tone));
      await until(() => js("document.querySelector('.app-shell')?.dataset.workbenchTone"), (value) => value === tone, "tone " + tone);
      await s.settle();
      const suffix = `${locale}-${tone === "charcoal" ? "dark" : "light"}`;

      // 1. The Code view: the model chip reads "Choose model" (never "unknown"), with no reasoning level beside it.
      await js(clickText('.shell-view[data-view="code"] button', "."));
      const chip = await until(() => js(`(() => { const pill = document.querySelector('.composer .model-summary-pill'); return pill ? { text: pill.innerText.trim().replace(/\\s+/g, " ") } : null; })()`), Boolean, "model chip");
      assert.equal(chip.text, t.choose, suffix + ": the model chip says " + t.choose + ", got " + JSON.stringify(chip));
      assert.doesNotMatch(await js("document.querySelector('.composer').innerText"), /unknown|undefined/i, suffix + ": the composer never says unknown");
      assert.equal(await js("document.querySelectorAll('.shell-empty-primary').length"), 1, "one primary action in the empty state");
      assert.match(await js("document.querySelector('.shell-empty-primary').textContent"), new RegExp(t.connect));
      assert.equal(await js(hits(".composer .model-summary-pill")), true, suffix + ": the chip is hit-testable");
      await screen("code-no-model-" + suffix, null, locale);

      // The sidebar dot never claims a connection: hollow with a plain tooltip, no "unknown", never a permanent green.
      // The engine reports "starting" until it is up (slowly, on a loaded machine); the claim is about the settled state.
      await until(() => js("document.querySelector('.shell-connection')?.dataset.state"), (state) => state && state !== "starting", suffix + ": the status dot settles", 60_000);
      const dot = await js(`(() => { const dot = document.querySelector('.shell-connection'); return dot ? { state: dot.dataset.state, label: dot.getAttribute('aria-label'), title: dot.title } : null; })()`);
      assert(dot && dot.state === "none" && /Settings|设置/.test(dot.label) && dot.label === dot.title && !/unknown/i.test(dot.label), suffix + ": the status dot says no model is connected " + JSON.stringify(dot));
      // With nothing connected the welcome suggestions stay away from the one action.
      assert.equal(await js("document.querySelectorAll('.suggestion-grid button').length"), 0, suffix + ": no suggestion prompts without a model");

      // 2. The chip opens a one-row picker with nothing connected: a readable "Connect a model", no Model or Reasoning rows.
      await js("document.querySelector('.composer .model-summary-pill').click()");
      await until(() => js("Boolean(document.querySelector('.model-reasoning-popover [data-action=connect-model]'))"), Boolean, suffix + ": the picker opens");
      assert.equal(await js("document.querySelector('.model-reasoning-popover [data-action=connect-model]').textContent"), t.connect);
      assert.equal(await js("document.querySelectorAll('.model-reasoning-popover .model-config-row, .model-submenu').length"), 0, suffix + ": no Model/Reasoning rows with nothing to choose");
      assert.equal(await js(hits(".model-reasoning-popover [data-action=connect-model]")), true, suffix + ": the connect row is hit-testable");
      const ratio = await js(`(() => {
        const node = document.querySelector('.model-reasoning-popover [data-action=connect-model]');
        const rgb = (value) => value.match(/[0-9.]+/g).map(Number);
        const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
        let bg = null;
        for (let el = node; el && !bg; el = el.parentElement) { const c = rgb(getComputedStyle(el).backgroundColor); if (c.length < 4 || c[3] > .5) bg = c; }
        const fg = rgb(getComputedStyle(node).color);
        const [hi, lo] = [lum(fg), lum(bg || [255, 255, 255])].sort((x, y) => y - x);
        return (hi + .05) / (lo + .05);
      })()`);
      assert(ratio >= 4.5, suffix + ": the connect row text reads at 4.5:1 or more (" + ratio.toFixed(2) + ")");
      // The popover opens above the whole composer card, never over the input line; the sidebar's no-model dot is a filled 8 px state.
      await delay(300);
      const geometry = await js(`(() => { const pop = document.querySelector('.model-reasoning-popover').getBoundingClientRect(); const card = document.querySelector('.wb-conversation .composer').getBoundingClientRect(); const input = document.querySelector('.wb-conversation .composer textarea').getBoundingClientRect(); const dot = document.querySelector('.shell-connection[data-state=none]'); const style = dot && getComputedStyle(dot); return { popBottom: pop.bottom, cardTop: card.top, inputTop: input.top, dot: dot ? { w: dot.getBoundingClientRect().width, h: dot.getBoundingClientRect().height, bg: style.backgroundColor, title: dot.title } : null }; })()`);
      assert(geometry.popBottom <= geometry.cardTop + 1 && geometry.popBottom <= geometry.inputTop, suffix + ": the model popover sits above the composer, not over its input " + JSON.stringify(geometry));
      assert(geometry.dot && geometry.dot.w === 8 && geometry.dot.h === 8 && !/rgba(0, 0, 0, 0)|transparent/.test(geometry.dot.bg) && geometry.dot.title, suffix + ": the no-model dot is a filled 8 px state with a tooltip " + JSON.stringify(geometry.dot));
      await screen("model-picker-no-model-" + suffix, null, locale);

      // 3. Its button opens Settings > Models.
      await js("document.querySelector('.model-reasoning-popover [data-action=connect-model]').click()");
      await until(() => js("document.querySelector('.wb-settings')?.dataset.page"), (value) => value === "models", suffix + ": Settings opens on Models");
      await s.settle();
      await screen("settings-models-no-model-" + suffix, ".wb-settings", locale);
      // Default model row: no dropdown of models from an unconnected provider, just the plain state and one Connect action.
      await js("document.querySelector('[data-no-model]')?.scrollIntoView({ block: 'center' })");
      await s.settle();
      const defRow = await js(`(() => { const row = document.querySelector('[data-no-model]'); const btn = row && row.querySelector('[data-action=connect-model]'); return row ? { text: row.innerText.replace(/\\s+/g, ' ').trim(), button: btn ? btn.innerText.trim() : null, selects: row.querySelectorAll('select,[role=combobox],[aria-haspopup=listbox]').length, page: document.querySelectorAll('.wb-settings [data-no-model] ~ *, .wb-settings select').length, hit: btn ? document.elementFromPoint(btn.getBoundingClientRect().x + btn.getBoundingClientRect().width / 2, btn.getBoundingClientRect().y + btn.getBoundingClientRect().height / 2)?.closest('button') === btn : false } : null; })()`);
      assert(defRow, suffix + ": Settings > Models shows the no-model default-model row");
      assert.equal(defRow.button, t.connect, suffix + ": the row offers " + t.connect + ", got " + JSON.stringify(defRow));
      assert.equal(defRow.selects, 0, suffix + ": no model dropdown with nothing connected");
      assert.match(defRow.text, locale === "zh" ? /尚未连接模型/ : /No model connected/, suffix + ": the row says no model is connected");
      assert.equal(defRow.hit, true, suffix + ": the row's Connect button is hit-testable");
      await screen("settings-models-default-no-model-" + suffix, ".wb-settings", locale);
      // B10-02: Connect a model here goes to the provider list; it never signs in to a provider nobody picked.
      await js("document.querySelector('[data-action=connect-model]').click()");
      await s.settle();
      assert.equal(await js("(document.activeElement?.className ?? '').toString().includes('wb-provider')"), true, suffix + ": Connect a model moves focus to the provider list");
      assert.equal(await js("document.querySelectorAll('.wb-settings .wb-provider.is-checked').length"), 0, suffix + ": and ticks nothing");
      for (const mode of ["subscription", "api"]) {
        await js(`[...document.querySelectorAll('.wb-settings [data-setting="models.access"] [role=radio]')].find((node) => node.textContent.trim() === ${JSON.stringify(mode === "api" ? t.apiKey : t.subscription)})?.click()`);
        await s.settle();
        const state = await assertNothingTicked(js, until, suffix + " settings " + mode, locale === "zh" ? /请先在上方选择一个服务商/ : /Pick a provider above to continue/,
          mode === "subscription" ? () => screen("settings-models-nothing-picked-" + suffix, ".wb-settings", locale) : undefined);
        // 0-model dead providers never appear as active radio rows in the primary picker.
        const zeroModelRows = await js("[...document.querySelectorAll('.wb-settings .wb-provider small')].filter((node) => /^0\\s*(models|个模型)$/.test(node.textContent.trim())).length");
        assert.equal(zeroModelRows, 0, suffix + " " + mode + ": primary provider picker hides 0-model dead providers");
        report.providerPick = { ...(report.providerPick ?? {}), [suffix + "-" + mode]: state };
        // A8-P1-1: the list scrolls inside its own box, so the sign-in row is never thousands of pixels below the search field.
        const bounded = await js("(() => { const list = document.querySelector('.wb-settings .wb-provider-list'); const row = document.querySelector('.wb-settings [data-setting=\"models.connection\"]'); const search = document.querySelector('.wb-settings .wb-provider-search'); if (!list || !row) return null; return { height: Math.round(list.getBoundingClientRect().height), overflow: getComputedStyle(list).overflowY, scrolls: list.scrollHeight > list.clientHeight, rowFromTop: Math.round(row.getBoundingClientRect().top - (search ?? list).getBoundingClientRect().top) }; })()");
        if (bounded && state.rows > 6) {
          assert.ok(bounded.height <= 340 && bounded.overflow === "auto" && bounded.scrolls, suffix + " " + mode + ": the provider list is a bounded scroll box " + JSON.stringify(bounded));
          assert.ok(bounded.rowFromTop < 700, suffix + " " + mode + ": the sign-in row sits close under the search " + JSON.stringify(bounded));
        }
        await js("document.querySelector('.wb-settings-nav-row[data-page=general]').click()");
        await js("document.querySelector('.wb-settings-nav-row[data-page=models]').click()");
        await s.settle();
      }
      await js("document.querySelector('.wb-settings-nav-row[data-page=general]').click()");

      // 4. First-run step 2 (Settings > General > Run setup again): two choice cards, then the path behind each.
      const openStep2 = async () => {
        if (!await js("Boolean(document.querySelector('.wb-settings[role=dialog]'))")) { s.key(",", ["control"]); await until(() => js("Boolean(document.querySelector('.wb-settings[role=dialog]'))"), Boolean, "settings"); }
        await js("document.querySelector('.wb-settings-nav-row[data-page=general]').click()");
        await until(() => js("Boolean(document.querySelector('[data-setting=\"general.setup\"] button'))"), Boolean, "run setup row");
        await js("document.querySelector('[data-setting=\"general.setup\"] button').click()");
        await until(() => js("document.querySelector('.wb-first-run')?.dataset.step"), (value) => value === "1", "first run opens");
        await js("document.querySelector('.wb-first-run-actions .wb-btn--primary').click()");
        await until(() => js("document.querySelector('.wb-first-run')?.dataset.step"), (value) => value === "2", "step 2");
      };
      await js("document.querySelector('.wb-settings-nav-row[data-page=general]').click()");
      await openStep2();
      await until(() => js("document.querySelectorAll('.wb-first-run-choice').length"), (value) => value === 2, suffix + ": two choice cards");
      const cards = await js("[...document.querySelectorAll('.wb-first-run-choice')].map((card) => ({ id: card.dataset.choice, title: card.querySelector('strong').textContent, hint: card.querySelector('small').textContent, w: Math.round(card.getBoundingClientRect().width), h: Math.round(card.getBoundingClientRect().height) }))");
      assert.deepEqual(cards.map((card) => card.id), ["subscription", "api"]);
      assert.equal(cards[0].title, t.subscription);
      assert.equal(cards[1].title, t.apiKey);
      assert(cards.every((card) => card.w > 200 && card.h >= 44 && card.hint.length > 3), "cards are real, tall enough and carry a hint " + JSON.stringify(cards));
      assert.match(await js("document.querySelector('.wb-first-run-step').textContent"), new RegExp(t.step2));
      assert.equal(await js("document.querySelectorAll('.wb-first-run .wb-btn--primary').length"), 1, "Continue is the one primary button, never two");
      assert.equal(await js("document.querySelector('.wb-first-run-actions .wb-btn--primary').disabled"), true, suffix + ": Continue is off until a card is chosen");
      assert.equal(await js("getComputedStyle(document.querySelector('.wb-first-run')).outlineStyle"), "none", suffix + ": the dialog root draws no focus outline");
      assert.equal(await js(hits(".wb-first-run-choice[data-choice=subscription]")), true);
      assert.equal(await js(hits(".wb-first-run-choice[data-choice=api]")), true);
      await screen("first-run-2-choices-" + suffix, ".wb-first-run", locale);

      if (tone === "charcoal") {
        for (const choice of ["subscription", "api"]) {
          if (choice === "api") { await js("document.querySelector('.wb-first-run-actions .wb-btn--ghost').click()"); await until(() => js("!document.querySelector('.wb-first-run')"), Boolean, "setup closes"); await openStep2(); }
          await js(`document.querySelector('.wb-first-run-choice[data-choice=${choice}]').click()`);
          await until(() => js("!document.querySelector('.wb-first-run-choice') && Boolean(document.querySelector('.wb-first-run-models'))"), Boolean, choice + " path opens");
          assert.match(await js("document.querySelector('.wb-first-run-status')?.innerText ?? ''"), t.status);
          assert.equal(await js("document.querySelector('.wb-setting-segmented [aria-checked=true], .wb-first-run [role=radio][aria-checked=true]')?.textContent.trim()"), choice === "api" ? t.apiKey : t.subscription, choice + ": the chosen way is selected");
          if (choice === "api") {
            const frame = await js("(() => { const dialog = document.querySelector('.wb-first-run').getBoundingClientRect(); const actions = document.querySelector('.wb-first-run-actions').getBoundingClientRect(); const list = document.querySelector('.wb-first-run .wb-provider-list'); return { actionsBottom: actions.bottom, dialogBottom: dialog.bottom, viewport: innerHeight, listHeight: list ? list.getBoundingClientRect().height : 0, search: Boolean(document.querySelector('.wb-first-run .wb-provider-search')), rows: document.querySelectorAll('.wb-first-run .wb-provider').length }; })()");
            assert(frame.actionsBottom <= frame.viewport + 1 && frame.actionsBottom <= frame.dialogBottom + 1, suffix + ": Back, Skip and Continue stay in view " + JSON.stringify(frame));
            assert(frame.listHeight <= 220, suffix + ": the provider list scrolls inside the dialog " + JSON.stringify(frame));
            if (frame.rows > 8) assert(frame.search, suffix + ": a long provider list has a search field");
            const firstRunState = await js(PROVIDER_STATE);
            assert.equal(firstRunState.checked, 0, suffix + ": first run ticks nothing until a pick " + JSON.stringify(firstRunState));
            assert.equal(firstRunState.disabled, true, suffix + ": first run's sign-in button waits for a pick");
          }
          await screen(`first-run-2-${choice}-${suffix}`, ".wb-first-run", locale);
        }
      }
      await js("document.querySelector('.wb-first-run-actions .wb-btn--ghost').click()");
      await until(() => js("!document.querySelector('.wb-first-run')"), Boolean, "setup closes");
      await closeOverlays();
      await delay(100);
    }
  }
  assert.equal(report.providerRequests, 0, "no provider request");
  assert.deepEqual(report.forbiddenNativeWrites, []);
})().catch((error) => { failed = error; report.failure = String(error?.stack || error); console.error(error); })
  .finally(() => harness.finish(() => console.log(JSON.stringify({ ok: !failed, root: harness.root, screens: Object.keys(report.screens).length }))));
