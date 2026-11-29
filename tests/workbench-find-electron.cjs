"use strict";

// Ctrl+F find in conversation (round 4, N-P0-6). A 44-message transcript is virtualised, so the matches that sit in
// rows which are not mounted must still count, scroll into view and highlight. Covers:
//   - the bar opens from the transcript, focuses its field, "n of m" / "n / m", Enter / Shift+Enter, wrap-around;
//   - the current match is a distinct highlight (CSS Custom Highlight API) inside the visible row;
//   - "No results" / "无结果", Esc closes and returns focus;
//   - Ctrl+F is not swallowed while Settings is open;
//   - English and Chinese screenshots.
//
//   node_modules/electron/dist/electron.exe tests/workbench-find-electron.cjs

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay, assistant } = require("./fixtures/visual-workbench.cjs");
const { setPreference } = require("./fixtures/shell-ui.cjs");

// Rows (0-based message index) that carry the needle: one near the top, two in the middle, one at the very end.
const NEEDLE_ROWS = new Map([[2, 1], [41, 2], [87, 1]]);
const EXPECTED = [...NEEDLE_ROWS.values()].reduce((sum, count) => sum + count, 0);

async function seed({ cwd, sessionDir }) {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const native = SessionManager.create(cwd, sessionDir);
  native.appendModelChange("fixture", "visual");
  native.appendThinkingLevelChange("off");
  let clock = Date.now() - 600_000;
  for (let index = 0; index < 88; index++) {
    const needles = NEEDLE_ROWS.get(index) ?? 0;
    const filler = `Paragraph ${index}: the quick brown fox jumps over the lazy dog while the build runs. `.repeat(index % 2 ? 3 : 1);
    const text = needles ? `${filler}\n\nThe polaris palette is used here${needles > 1 ? " and the Polaris tokens again" : ""}.` : filler;
    if (index % 2) native.appendMessage(assistant(clock++, [{ type: "text", text }], 40));
    else native.appendMessage({ role: "user", timestamp: clock++, content: [{ type: "text", text }] });
  }
  return { file: native.getSessionFile(), id: native.getSessionId() };
}

const harness = launchVisualWorkbench({ prefix: "beichen-find-qa-", envName: "BEICHEN_FIND_QA_ROOT", locale: "en", seed });
const { report } = harness;
report.screens = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

void (async () => {
  const s = await harness.boot();
  const { js, shot } = s;
  await until(() => js("document.querySelectorAll('[data-transcript-row]').length"), (count) => count > 0, "transcript rows mounted");
  const mountedRows = () => js("document.querySelectorAll('[data-transcript-row]').length");
  report.mountedRows = await mountedRows();
  assert(report.mountedRows < 88, "the transcript is virtualised (" + report.mountedRows + " of 88 rows mounted)");
  const typeText = async (text) => { for (const character of text) s.web.sendInputEvent({ type: "char", keyCode: character }); await s.settle(); };
  const state = () => js(`(() => {
    const bar = document.querySelector('.wb-find-bar');
    const input = bar?.querySelector('input');
    const registry = CSS.highlights;
    const current = registry.get('wb-find-current');
    const others = registry.get('wb-find');
    const range = current ? [...current][0] : null;
    const row = range?.startContainer?.parentElement?.closest('[data-transcript-row]');
    const rect = range?.getBoundingClientRect();
    const port = document.querySelector('.transcript')?.getBoundingClientRect();
    return { open: Boolean(bar), focused: document.activeElement === input, count: bar?.querySelector('.wb-find-count')?.textContent ?? null,
      currentText: range?.toString() ?? null, currentRow: row?.dataset.transcriptRow ?? null,
      currentVisible: Boolean(rect && port && rect.height > 0 && rect.top >= port.top - 1 && rect.bottom <= port.bottom + 1),
      others: others ? [...others].length : 0, label: input?.getAttribute('aria-label') ?? null, placeholder: input?.placeholder ?? null,
      focusedTag: document.activeElement?.tagName + '.' + (document.activeElement?.className || '') };
  })()`);

  const runLocale = async (locale, words) => {
    if (locale !== "en") {
      await js(setPreference("general.locale", locale));
      await until(() => js("document.documentElement.lang"), (value) => value === "zh-CN", "zh applied");
      await s.settle();
    }
    await js("document.querySelector('textarea')?.focus()");
    s.key("F", ["control"]);
    const opened = await until(state, (value) => value.open && value.focused, locale + " find bar opened with the field focused");
    assert.equal(opened.label, words.label, locale + " aria-label");
    assert.equal(opened.placeholder, words.placeholder, locale + " placeholder");
    await typeText("polaris");
    const first = await until(state, (value) => value.count === words.count(1, EXPECTED) && value.currentText, locale + " first match counted over every row");
    assert.equal(first.currentText.toLowerCase(), "polaris", "current match is the needle");
    assert(first.currentVisible, locale + " the first match scrolled into view " + JSON.stringify(first));
    assert(first.others >= 0);
    await shot(`find-${locale}-first`).then((file) => { report.screens[`${locale}-first`] = path.basename(file); });

    s.key("Enter");
    const second = await until(state, (value) => value.count === words.count(2, EXPECTED) && value.currentRow && value.currentRow !== first.currentRow && value.currentVisible, locale + " Enter reaches the next row");
    s.key("Enter");
    const third = await until(state, (value) => value.count === words.count(3, EXPECTED) && value.currentVisible, locale + " second match in the same row");
    assert.equal(third.currentRow, second.currentRow, "two matches in one row");
    s.key("Enter");
    const last = await until(state, (value) => value.count === words.count(4, EXPECTED) && value.currentVisible && value.currentRow !== second.currentRow, locale + " last row (never mounted at the start)");
    report.last = last; report.second = second;
    assert.notEqual(last.currentRow, second.currentRow, JSON.stringify({ last, second }));
    await shot(`find-${locale}-last`).then((file) => { report.screens[`${locale}-last`] = path.basename(file); });
    s.key("Enter");
    await until(state, (value) => value.count === words.count(1, EXPECTED) && value.currentVisible && value.currentRow === first.currentRow, locale + " Enter wraps to the first match");
    s.key("Enter", ["shift"]);
    await until(state, (value) => value.count === words.count(EXPECTED, EXPECTED) && value.currentVisible && value.currentRow === last.currentRow, locale + " Shift+Enter wraps back to the last match");

    // No results.
    await js("(() => { const input = document.querySelector('.wb-find-bar input'); input.select(); return true; })()");
    await typeText("zzzzqx");
    const none = await until(state, (value) => value.count === words.none, locale + " no results");
    assert.equal(none.currentText, null, "no current highlight without matches");
    await shot(`find-${locale}-none`).then((file) => { report.screens[`${locale}-none`] = path.basename(file); });

    // Esc closes, clears the highlights and returns focus to the composer.
    s.key("Escape");
    const closed = await until(state, (value) => !value.open, locale + " Esc closes the bar");
    assert.equal(closed.others, 0, "highlights cleared");
    await until(() => js("document.activeElement?.tagName"), (tag) => tag === "TEXTAREA", locale + " focus returns to the composer");
  };

  await runLocale("en", { label: "Find in conversation", placeholder: "Find", count: (n, m) => `${n} of ${m}`, none: "No results" });

  // Ctrl+F while Settings is open: the shortcut is left alone for the settings search.
  await js("window.__findDefault = undefined; window.addEventListener('keydown', (event) => { if ((event.key === 'f' || event.key === 'F') && event.ctrlKey) window.__findDefault = event.defaultPrevented; }); true");
  s.key(",", ["control"]);
  await until(() => js("Boolean(document.querySelector('.wb-settings[role=dialog]'))"), Boolean, "settings opened");
  s.key("F", ["control"]);
  await delay(250);
  assert.equal(await js("window.__findDefault"), false, "Ctrl+F is not swallowed in Settings");
  assert.equal(await js("Boolean(document.querySelector('.wb-find-bar'))"), false, "no conversation find bar over Settings");
  s.key("Escape");
  await until(() => js("!document.querySelector('.wb-settings')"), Boolean, "settings closed");

  await runLocale("zh", { label: "在会话中查找", placeholder: "查找", count: (n, m) => `${n} / ${m}`, none: "无结果" });

  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  if (report.providerRequests || report.forbiddenNativeWrites.length) { failed = failed || new Error("provider requests"); report.passed = false; }
  console.log(JSON.stringify({ passed: report.passed, root: report.root, error: report.error?.split("\n")[0] }));
}));
