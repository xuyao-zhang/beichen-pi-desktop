"use strict";

// Round 4 shell panes (S3): the sidebar, replies (spacing, tables, code blocks), tool activity, the Changes pane
// and Session details, in English and Chinese, Obsidian and Paper. Boots the production main process against a
// disposable profile, a temporary Git project and seeded Pi JSONL sessions; the loopback canary proves no
// inference request is ever made. Screenshots and report.json land in the beichen-shell-panes-qa-* folder.
//
//   node_modules/electron/dist/electron.exe tests/shell-panes-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, seedSession, until, delay, assistant } = require("./fixtures/visual-workbench.cjs");
const { contrastAudit } = require("./fixtures/visual-audit.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const HOUR = 3_600_000;

/** The shared visual fixture plus six more sessions, so the sidebar shows date groups, a pinned-style title and long titles. */
async function seed(context) {
  const seeded = await seedSession(context);
  // One untracked file with a very long line, to prove long diff lines scroll or wrap and are never cut off.
  fs.writeFileSync(path.join(context.cwd, "src", "long.ts"), `export const longLine = "${"a long line of prose that keeps going ".repeat(9)}";\nexport const short = 1;\n`);
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const titles = [
    [3 * HOUR, "Fix Windows path handling in the sandbox launcher"],
    [26 * HOUR, "MCP gateway retry after timeout"],
    [30 * HOUR, "Update the user guide screenshots"],
    [5 * 24 * HOUR, "Plugin manifest validator"],
    [9 * 24 * HOUR, "Command center fuzzy ranking"],
    [11 * 24 * HOUR, "Clean up unused usage panel code"],
  ];
  for (const [age, title] of titles) {
    const native = SessionManager.create(context.cwd, context.sessionDir);
    native.appendModelChange("fixture", "visual");
    native.appendThinkingLevelChange("off");
    const stamp = Date.now() - age;
    native.appendMessage({ role: "user", timestamp: stamp, content: [{ type: "text", text: title }] });
    if (title.startsWith("MCP gateway")) {
      // A turn with failures: three searches (the second fails, so the group opens by itself) and a test run that fails.
      const calls = [
        ["grep", { pattern: "retry", path: "src" }, "src/gateway.ts:4: retry()", false], ["grep", { pattern: "timeout", path: "src" }, "grep: src/missing: No such file or directory", true],
        ["grep", { pattern: "backoff", path: "src" }, "src/gateway.ts:9: backoff()", false],
        ["bash", { command: "npm test -- --runInBand" }, "FAIL tests/gateway.test.ts\nTests: 2 failed, 5 passed", true],
      ];
      native.appendMessage(assistant(stamp + 1, [{ type: "text", text: "Checking the retry path." },
        ...calls.map(([name, args], index) => ({ type: "toolCall", id: "fail-" + index, name, arguments: args }))], 10));
      calls.forEach(([name, , output, isError], index) => native.appendMessage({ role: "toolResult", toolCallId: "fail-" + index, toolName: name,
        content: [{ type: "text", text: output }], isError, timestamp: stamp + 100 + index * 40 }));
      native.appendMessage(assistant(stamp + 500, [{ type: "text", text: "Two tests fail after the timeout; the missing folder is the cause." }], 10));
    } else native.appendMessage(assistant(stamp + 1, [{ type: "text", text: "Done." }], 10));
    const file = native.getSessionFile();
    const when = new Date(stamp);
    for (let attempt = 0; attempt < 20 && !fs.existsSync(file); attempt++) await delay(50);
    if (fs.existsSync(file)) fs.utimesSync(file, when, when);
  }
  return seeded;
}

const harness = launchVisualWorkbench({ prefix: "beichen-shell-panes-qa-", envName: "BEICHEN_SHELL_PANES_QA_ROOT", locale: "en", git: true, seed });
const { report } = harness;
report.screens = {};
report.measures = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const L = {
  en: { code: "Code", changes: "Changes", details: "Session details", customize: "Customize" },
  zh: { code: "编码", changes: "改动", details: "会话详情", customize: "自定义" },
};

void (async () => {
  const s = await harness.boot();
  const { js, page, shot, web } = s;
  if (requireRtx) {
    assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(s.gpu.compositing, /^enabled/);
  }
  await until(() => js("Boolean(document.querySelector('.message-content table') && document.querySelector('.wb-tool-group'))"), Boolean,
    "seeded Markdown and tool turn rendered");

  const setPreference = (key, value) => js(`(() => {
    const k = "beichen-preferences-v2";
    const stored = JSON.parse(localStorage.getItem(k) || "{}");
    stored[${JSON.stringify(key)}] = ${JSON.stringify(value)};
    localStorage.setItem(k, JSON.stringify(stored));
    window.dispatchEvent(new StorageEvent("storage", { key: k }));
    return true;
  })()`);
  const tone = () => js("document.querySelector('.app-shell')?.dataset.workbenchTone");
  const setTone = async (target) => {
    if (await tone() !== target) {
      await setPreference("appearance.theme", target === "charcoal" ? "codex" : "paper");
      await until(tone, (value) => value === target, "theme " + target);
    }
    await s.settle();
  };
  const setLocale = async (locale) => {
    await setPreference("general.locale", locale);
    await until(() => js("document.documentElement.lang"), (value) => value === (locale === "zh" ? "zh-CN" : "en"), "language " + locale);
    await s.settle();
  };
  const clickText = (selector, pattern) => js(`(() => {
    const re = new RegExp(${JSON.stringify(pattern)});
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.getClientRects().length && re.test(item.textContent.trim()));
    if (!node) return false;
    node.click();
    return true;
  })()`);
  const view = async (pattern) => {
    assert(await until(() => clickText(".wb-view-switch button", pattern), Boolean, "view " + pattern), "view " + pattern);
    await s.settle();
  };
  const inspectorTab = async (pattern) => {
    if (await clickText(".wb-inspector-tabs [role=tab]", pattern)) { await s.settle(); return; }
    if (await js("document.querySelector('#wb-inspector')?.hidden !== false")) {
      await js("document.querySelector('.shell-titlebar-actions button[aria-pressed=false]:not([aria-haspopup])')?.click()");
      await until(() => js("document.querySelector('#wb-inspector')?.hidden === false && Boolean(document.querySelector('.wb-inspector-launcher'))"), Boolean, "inspector open");
    }
    if (await clickText(".wb-inspector-tabs [role=tab]", pattern)) { await s.settle(); return; }
    await js("document.querySelector('.wb-inspector-launcher').click()");
    await until(() => js("Boolean(document.querySelector('.shell-launcher-menu [data-menu-item]'))"), Boolean, "launcher open");
    if (!await js(`[...document.querySelectorAll('.shell-launcher-menu [role^=menuitem]')].some((node) => new RegExp(${JSON.stringify(pattern)}).test(node.textContent))`)) {
      await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]')?.click()");
    }
    await until(() => clickText(".shell-launcher-menu [role^=menuitem]", pattern), Boolean, "launcher entry " + pattern);
    await until(() => js(`[...document.querySelectorAll('.wb-inspector-tabs [role=tab]')].some((tab) => new RegExp(${JSON.stringify(pattern)}).test(tab.textContent))`), Boolean, "inspector tab " + pattern);
    await s.settle();
  };
  const capture = async (name, { contrastScope } = {}) => {
    const file = await shot(name);
    report.screens[name] = path.basename(file);
    if (contrastScope) {
      const audit = await page(contrastAudit, contrastScope);
      report.measures[name + ".contrast"] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures.slice(0, 8) };
      assert.deepEqual(audit.failures, [], name + " contrast");
    }
  };
  const box = (selector) => js(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return null;
    const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; })()`);
  const scrollTo = (selector, block = "center") => js(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: ${JSON.stringify(block)} })`);

  // ---------- Sidebar ----------
  async function sidebar(locale, toneName) {
    const tag = `${locale}-${toneName}`;
    await view(L[locale].code);
    await js("document.querySelector('.wb-session-list')?.scrollTo(0, 0)");
    const labels = await js(`(() => {
      const left = (node) => node ? Math.round(node.getBoundingClientRect().left * 100) / 100 : null;
      const text = (selector) => { const node = document.querySelector(selector); if (!node) return null;
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let found = null;
        while (walker.nextNode()) { if (walker.currentNode.textContent.trim()) { found = walker.currentNode; break; } }
        if (!found) return null; const range = document.createRange(); range.selectNodeContents(found); return Math.round(range.getBoundingClientRect().left * 100) / 100; };
      const nav = document.querySelector('#wb-navigation');
      const icon = (selector) => left(document.querySelector(selector + ' svg'));
      return {
        sidebarLeft: left(nav),
        newSession: { icon: icon('.wb-new-session'), label: text('.wb-new-session > span') },
        search: { icon: icon('.wb-session-search'), label: left(document.querySelector('.wb-session-search input')) },
        views: [...document.querySelectorAll('.shell-view .shell-row')].map((row) => ({ icon: left(row.querySelector('svg')), label: text('.shell-view[data-view="' + row.parentElement.dataset.view + '"] .shell-row') })),
        project: text('.shell-project-button'),
        headings: [...document.querySelectorAll('.shell-group-heading')].map((node) => Math.round(node.getBoundingClientRect().left * 100) / 100),
        sessions: [...document.querySelectorAll('.wb-session-title-text')].slice(0, 4).map((node) => Math.round(node.getBoundingClientRect().left * 100) / 100),
        slots: [...document.querySelectorAll('.wb-session-row .wb-session-slot')].slice(0, 4).map((node) => { const r = node.getBoundingClientRect(); return [Math.round(r.left * 100) / 100, r.width, r.height]; }),
        footer: [...document.querySelectorAll('.shell-sidebar-footer .shell-row')].map((row) => ({ icon: left(row.querySelector('svg')), label: text('.shell-sidebar-footer .shell-row:nth-of-type(' + (1 + [...row.parentElement.querySelectorAll('.shell-row')].indexOf(row)) + ')') })),
        sessionsHeader: Boolean(document.querySelector('.shell-sessions-header')),
        locateIcon: Boolean(document.querySelector('.wb-session-locate')),
        rowHeights: [...document.querySelectorAll('.shell-sidebar .shell-row, .wb-session-row')].slice(0, 12).map((node) => Math.round(node.getBoundingClientRect().height)),
        projectHeight: Math.round(document.querySelector('.shell-project-button')?.getBoundingClientRect().height ?? 0),
      };
    })()`);
    report.measures["sidebar." + tag] = labels;
    await capture("sidebar-" + tag);
    return labels;
  }

  for (const toneName of ["charcoal", "parchment"]) {
    await setTone(toneName);
    await setLocale("en");
    await sidebar("en", toneName);
  }
  await setTone("charcoal");
  await setLocale("zh");
  await sidebar("zh", "charcoal");
  await setLocale("en");

  // ---------- Sidebar on non-session pages: no session context, one selected item ----------
  async function sidebarOnPages(locale) {
    await setLocale(locale);
    await view(L[locale].code);
    const state = () => js(`(() => {
      const visible = (node) => Boolean(node && node.getClientRects().length);
      const pressed = [...document.querySelectorAll('#wb-navigation [aria-pressed="true"], #wb-navigation .wb-session-row.current')]
        .filter(visible).map((node) => (node.textContent || '').trim().slice(0, 24));
      return { pressed, rows: [...document.querySelectorAll('#wb-navigation .wb-session-row')].filter(visible).length,
        project: visible(document.querySelector('#wb-navigation .shell-project-button')),
        footer: [...document.querySelectorAll('.shell-sidebar-footer .shell-row')].map((row) => Math.round(row.getBoundingClientRect().height) + 'x' + Math.round(row.getBoundingClientRect().width)),
        footerTops: [...document.querySelectorAll('.shell-sidebar-footer .shell-row')].map((row) => Math.round(row.getBoundingClientRect().top)) };
    })()`);
    const onSession = await state();
    assert.equal(onSession.pressed.length, 2, "on a session: the Code view and the current session are marked: " + JSON.stringify(onSession.pressed));
    assert(onSession.footerTops[1] > onSession.footerTops[0], "the footer is two stacked rows");
    for (const [name, open] of [["settings", ".shell-sidebar-footer .shell-row:nth-of-type(1)"], ["customize", ".shell-sidebar-footer .shell-row:nth-of-type(2)"]]) {
      await js(`document.querySelector(${JSON.stringify(open)}).click()`);
      await s.settle();
      await delay(300);
      const on = await state();
      report.measures["sidebar.page." + name + "." + locale] = on;
      assert.equal(on.pressed.length, 1, name + ": only the page's own item is selected: " + JSON.stringify(on.pressed));
      assert.equal(on.rows, 0, name + ": the session list is hidden");
      assert.equal(on.project, false, name + ": the project switcher is hidden");
      await capture("sidebar-" + name + "-" + locale);
      if (name === "settings") { s.key("Escape"); await delay(300); await s.settle(); }
      else await js("document.querySelector('.shell-sidebar-footer .shell-row:nth-of-type(2)').click()");
      await s.settle();
      await view(L[locale].code);
    }
  }
  await setTone("charcoal");
  await sidebarOnPages("en");
  await sidebarOnPages("zh");
  await setLocale("en");

  // ---------- Changes pane ----------
  const gitIn = (...args) => children.execFileSync("git", ["-C", harness.dirs.project, ...args], { windowsHide: true, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } });
  const hover = async (selector) => {
    const point = await js(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: 'nearest' });
      const r = node.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width * 0.5, 120)), y: Math.round(r.top + r.height / 2) }; })()`);
    web.sendInputEvent({ type: "mouseMove", x: point.x - 8, y: point.y });
    await delay(60);
    web.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
    await delay(250);
  };
  async function openFile(name) {
    // The file list folds away once a file is open; the header's count button brings it back.
    await js("(() => { const toggle = document.querySelector('.wb-diff:not([hidden]) .wb-diff-files-toggle'); if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click(); })()");
    await until(() => clickText(".wb-diff:not([hidden]) .wb-review-files button", name), Boolean, "file " + name);
    await until(() => js("document.querySelectorAll('.wb-diff:not([hidden]) .wb-diff-row').length"), (count) => count > 0, "diff rows for " + name);
    await s.settle();
  }
  async function changes(locale, toneName) {
    const tag = `${locale}-${toneName}`;
    await view(L[locale].code);
    await inspectorTab(L[locale].changes);
    await until(() => js("Boolean(document.querySelector('.wb-diff:not([hidden]) .wb-review-files button'))"), Boolean, "changed files listed");
    await openFile("src/sum\\.ts");
    web.sendInputEvent({ type: "mouseMove", x: 600, y: 700 });
    await delay(150);
    const measured = await js(`(() => {
      const panel = document.querySelector('.wb-diff:not([hidden])');
      const style = (node) => getComputedStyle(node);
      const box = (node) => { const r = node.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
      const summary = panel.querySelector('.wb-diff-summary');
      const kids = [...summary.children].filter((node) => node.getClientRects().length && node.getBoundingClientRect().width > 0).map((node) => { const r = node.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 2); });
      const rows = [...panel.querySelectorAll('.wb-diff-row')].slice(0, 30);
      const lineRows = rows.filter((row) => !row.classList.contains('hunk'));
      const add = panel.querySelector('.wb-diff-segment[data-kind="add"]');
      const remove = panel.querySelector('.wb-diff-segment[data-kind="remove"]');
      if (!add || !remove) return { error: 'no add or remove segments', file: panel.querySelector('.wb-diff-filebar strong')?.textContent, side: [...panel.querySelectorAll('.wb-diff-side button')].map((node) => node.getAttribute('aria-pressed')), rows: panel.querySelectorAll('.wb-diff-row').length, html: panel.querySelector('.wb-diff-scroll')?.outerHTML.slice(0, 600) };
      const gutters = [...panel.querySelectorAll('.wb-diff-segment')].slice(0, 6).map((segment) => Math.round(segment.firstElementChild.getBoundingClientRect().width));
      const code = panel.querySelector('.wb-diff-segment code');
      const hunkButton = panel.querySelector('.wb-hunk-heading button');
      const side = panel.querySelector('.wb-diff-side');
      const totals = panel.querySelector('.wb-diff-totals');
      const panelTop = (panel.closest('.wb-review-surface') ?? panel).getBoundingClientRect().top;
      const scroller = panel.querySelector('.wb-diff-scroll');
      return {
        summary: box(summary), summaryNowrap: new Set(kids).size === 1, totals: [...totals.children].map((node) => node.textContent.trim()).filter(Boolean).join(' '),
        ghost: panel.querySelector('.wb-diff-ghost')?.textContent, more: Boolean(panel.querySelector('.wb-diff-more')),
        side: box(side), sideLabels: [...side.querySelectorAll('button')].map((node) => node.textContent.trim()),
        stackedRows: document.querySelectorAll('.wb-diff-scope, .wb-review-tabs, .wb-diff-filebar').length,
        firstRowTop: Math.round(rows[0].getBoundingClientRect().top - panelTop), firstLineTop: Math.round(lineRows[0].getBoundingClientRect().top - panelTop),
        listHidden: panel.querySelector('.wb-review-files').hidden, overflowX: scroller.scrollWidth - scroller.clientWidth,
        rowHeights: [...new Set(lineRows.map((row) => Math.round(row.getBoundingClientRect().height * 100) / 100))],
        lineFont: [style(lineRows[0]).fontSize, style(lineRows[0]).lineHeight, style(lineRows[0]).fontFamily.slice(0, 20)],
        gutters: [...new Set(gutters)], gutterColor: style(panel.querySelector('.wb-diff-segment').firstElementChild).color, metaColor: style(panel).getPropertyValue('--wb-meta'),
        addMarker: getComputedStyle(add, '::before').width + ' ' + getComputedStyle(add, '::before').backgroundColor,
        removeMarker: getComputedStyle(remove, '::before').width + ' ' + getComputedStyle(remove, '::before').backgroundColor,
        textOverflow: style(code).textOverflow, hunkFont: hunkButton ? style(hunkButton).fontFamily.slice(0, 22) : null, hunkRest: hunkButton ? style(hunkButton).opacity : null,
        wrapState: panel.querySelector('.wb-diff-scroll').dataset.wrap, forbidden: /Worktree|工作区(?!改动)/.test(panel.textContent),
      };
    })()`);
    report.measures["changes." + tag] = measured;
    assert(!measured.error, JSON.stringify(measured));
    assert.equal(measured.summary.h, 32, "the one header row is 32 px");
    assert.equal(measured.stackedRows, 0, "no scope row, tab pair or file bar above the diff");
    assert(measured.firstRowTop <= 56, "the first diff row starts within 56 px of the pane top: " + measured.firstRowTop );
    assert(measured.firstLineTop <= 56, "the first diff line starts within 56 px of the pane top: " + measured.firstLineTop);
    assert.equal(measured.listHidden, true, "the file list folds away once a file is open");
    assert(measured.overflowX <= 1, "long lines wrap by default, nothing is clipped at the right edge");
    assert.equal(measured.wrapState, "wrap");
    assert(measured.summaryNowrap, "the summary row never wraps");
    assert.match(measured.totals, /^src\/sum\.ts \+\d+ [−-]\d+$/, "an open file stands in for the totals: " + measured.totals);
    assert.equal(measured.ghost, locale === "zh" ? "全部暂存" : "Stage all");
    assert(measured.more, "one ⋯ menu");
    assert.equal(measured.side.h, 28, "Unstaged | Staged is a 28 px segmented control");
    assert.deepEqual(measured.sideLabels, locale === "zh" ? ["未暂存", "已暂存"] : ["Unstaged", "Staged"]);
    assert.equal(measured.forbidden, false, "the word Worktree is gone from the pane");
    assert(measured.rowHeights.includes(18) && measured.rowHeights.every((height) => height % 18 === 0), "diff lines are 18 px, or whole multiples when a long line wraps: " + measured.rowHeights);
    assert.equal(measured.lineFont[0], "12px");
    assert.equal(measured.lineFont[1], "18px");
    assert.match(measured.lineFont[2], /Cascadia|Consolas|mono/i);
    assert.deepEqual(measured.gutters, [36], "36 px gutters");
    assert.match(measured.addMarker, /^2px /);
    assert.match(measured.removeMarker, /^2px /);
    assert.notEqual(measured.textOverflow, "ellipsis", "diff lines are never cut with an ellipsis");
    if (measured.hunkFont) { assert.doesNotMatch(measured.hunkFont, /Cascadia|Consolas/i, "hunk actions use the UI font"); assert.equal(measured.hunkRest, "0", "hunk actions wait for hover"); }
    await capture("changes-" + tag, { contrastScope: ".wb-diff:not([hidden])" });
    // Hunk actions appear on hover.
    await hover(".wb-diff:not([hidden]) .wb-diff-row.hunk");
    const hovered = await js("getComputedStyle(document.querySelector('.wb-diff:not([hidden]) .wb-hunk-heading button')).opacity");
    assert.equal(hovered, "1", "hunk actions show on hover");
    await capture("changes-hunk-hover-" + tag);
    // The ⋯ menu: layout, long lines, whitespace, file actions.
    await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
    await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"wrap\"]'))"), Boolean, "the more menu");
    const items = await js("[...document.querySelectorAll('.shell-menu [data-menu-item]')].map((node) => node.dataset.menuItem)");
    for (const id of ["unified", "split", "scroll", "wrap", "ignore", "refresh", "scope-turn", "scope-worktree", "scope-branch"]) assert(items.includes(id), "menu item " + id + " in " + items.join(","));
    await delay(300);
    await capture("changes-menu-" + tag);
    if (locale === "en" && toneName === "charcoal") {
      // A long line wraps by default and scrolls sideways on request; it is never cut off.
      await js("document.querySelector('.shell-menu [data-menu-item=\"scroll\"]').click()");
      await openFile("src/long\\.ts");
      const scroll = await js(`(() => { const scroller = document.querySelector('.wb-diff:not([hidden]) .wb-diff-scroll'); const code = [...scroller.querySelectorAll('code')].find((node) => node.textContent.length > 200);
        return { wrap: scroller.dataset.wrap, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, codeRight: Math.round(code.getBoundingClientRect().right), scrollerRight: Math.round(scroller.getBoundingClientRect().right), rowHeight: code.closest('.wb-diff-row').getBoundingClientRect().height }; })()`);
      report.measures["changes.longline.scroll"] = scroll;
      assert.equal(scroll.wrap, "scroll");
      assert(scroll.scrollWidth > scroll.clientWidth + 100, "a long line scrolls sideways");
      assert.equal(scroll.rowHeight, 18);
      await capture("changes-scroll-" + tag);
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
      await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"wrap\"]'))"), Boolean, "the more menu again");
      await js("document.querySelector('.shell-menu [data-menu-item=\"wrap\"]').click()");
      await until(() => js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-scroll')?.dataset.wrap"), (value) => value === "wrap", "wrap mode");
      await s.settle();
      const wrapped = await js(`(() => { const scroller = document.querySelector('.wb-diff:not([hidden]) .wb-diff-scroll'); const code = [...scroller.querySelectorAll('code')].find((node) => node.textContent.length > 200);
        return { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, rowHeight: Math.round(code.closest('.wb-diff-row').getBoundingClientRect().height) }; })()`);
      report.measures["changes.longline.wrap"] = wrapped;
      assert(wrapped.scrollWidth <= wrapped.clientWidth + 1, "wrapped lines need no sideways scroll");
      assert(wrapped.rowHeight > 18, "a wrapped line takes more rows of height");
      await capture("changes-wrap-" + tag);
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
      await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"scroll\"]'))"), Boolean, "the more menu once more");
      await js("document.querySelector('.shell-menu [data-menu-item=\"scroll\"]').click()");
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
      await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"wrap\"]'))"), Boolean, "the more menu to restore wrapping");
      await js("document.querySelector('.shell-menu [data-menu-item=\"wrap\"]').click()");
      await openFile("src/sum\\.ts");
      // Stage all, then unstage all, through the real Git index.
      assert.equal(gitIn("diff", "--cached", "--name-only").trim(), "", "nothing staged yet");
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-ghost').click()");
      await until(() => gitIn("diff", "--cached", "--name-only").trim().split(/\r?\n/).filter(Boolean).sort().join(","), (value) => value === "src/sum.ts", "Stage all stages the tracked change");
      await until(() => js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-ghost')?.textContent"), (value) => /Unstage all|全部取消暂存/.test(value ?? ""), "the action flips to Unstage all");
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-ghost').click()");
      await until(() => gitIn("diff", "--cached", "--name-only").trim(), (value) => value === "", "Unstage all clears the index");
      await until(() => js("[...document.querySelectorAll('.wb-diff:not([hidden]) .wb-review-files button')].find((node) => node.textContent.includes('src/sum.ts'))?.querySelector('code')?.textContent"), (value) => value === " M", "the list follows the index");
      await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more')?.focus()");
    } else {
      s.key("Escape");
      await until(() => js("!document.querySelector('.shell-menu')"), Boolean, "the more menu closes with Escape");
    }
  }

  // ---------- Session details ----------
  async function sessionDetails(locale, toneName) {
    const tag = `${locale}-${toneName}`;
    await view(L[locale].code);
    await inspectorTab(L[locale].details);
    await until(() => js("Boolean(document.querySelector('.wb-session-details:not([hidden]) [data-details-section=activity]'))"), Boolean, "session details");
    await s.settle();
    const measured = await js(`(() => {
      const pane = document.querySelector('.wb-session-details:not([hidden])');
      const style = (node) => getComputedStyle(node);
      const rows = [...pane.querySelectorAll('dl > div')];
      const kind = pane.querySelector('.wb-details-kinds li');
      const context = pane.querySelector('.wb-details-context dd span')?.textContent ?? null;
      return { rowBorders: [...new Set(rows.map((row) => style(row).borderBottomWidth))], rowGap: [...new Set(rows.map((row) => style(row).paddingTop))],
        kindRadius: kind ? style(kind).borderTopLeftRadius : null, kindBorder: kind ? style(kind).borderTopWidth : null, kindBg: kind ? style(kind).backgroundColor : null,
        context, chips: pane.querySelectorAll('.wb-details-kinds li').length };
    })()`);
    report.measures["details." + tag] = measured;
    assert.deepEqual(measured.rowBorders, ["0px"], "no hairline under every row");
    assert.equal(measured.kindRadius, "0px", "no pill chips");
    assert.equal(measured.kindBorder, "0px");
    if (measured.context) assert.match(measured.context, locale === "zh" ? /^[\d.]+k? \/ [\d.]+k? Token · (<1|[\d.]+)%$/ : /^[\d.]+k? \/ [\d.]+k? tokens · (<1|[\d.]+) %$/, "context reads like the ring: " + measured.context);
    await capture("details-" + tag, { contrastScope: ".wb-session-details:not([hidden])" });
  }


  // ---------- Replies and tool activity ----------
  const near = (value, expected, tolerance, label) => assert(Math.abs(value - expected) <= tolerance, label + ": " + value + " expected " + expected);
  async function replies(locale, toneName) {
    const tag = `${locale}-${toneName}`;
    await view(L[locale].code);
    await js("document.querySelector('.wb-tool-group[open] > summary')?.click()");
    await scrollTo(".message-content table", "start");
    await until(() => js("Boolean(document.querySelector('.wb-code-block .wb-code-header'))"), Boolean, "code block header");
    await s.settle();
    const measured = await js(`(() => {
      const style = (node) => getComputedStyle(node);
      const table = document.querySelector('.message-content table');
      const wrap = table.closest('.wb-table-wrap');
      const rows = [...table.querySelectorAll('tr')].map((row) => Math.round(row.getBoundingClientRect().height * 100) / 100);
      const cell = table.querySelector('td');
      const th = table.querySelector('th');
      const block = document.querySelector('.wb-code-block');
      const header = block.querySelector('.wb-code-header');
      const prose = document.querySelector('.assistant-message .message-content p');
      const bubbles = [...document.querySelectorAll('.user-message .message-content')];
      const replies = [...document.querySelectorAll('.assistant-message .message-content')];
      const round = (value) => Math.round(value * 100) / 100;
      return {
        tableRowHeights: rows, wrapRadius: style(wrap).borderTopLeftRadius, wrapBorder: style(wrap).borderTopWidth,
        cellBorderLeft: style(cell).borderLeftWidth, cellBorderRight: style(cell).borderRightWidth, cellBorderTop: style(cell).borderTopWidth,
        thSize: style(th).fontSize, thWeight: style(th).fontWeight, thColor: style(th).color, tdSize: style(cell).fontSize,
        headerHeight: header.getBoundingClientRect().height, headerBg: style(header).backgroundColor, codeBg: style(block).backgroundColor,
        language: header.querySelector('.wb-code-lang')?.textContent, copy: header.querySelector('.wb-code-copy')?.textContent,
        copyHeight: header.querySelector('.wb-code-copy')?.getBoundingClientRect().height,
        blockRadius: style(block).borderTopLeftRadius, codeLine: style(block.querySelector('pre')).lineHeight, codeSize: style(block.querySelector('pre')).fontSize,
        gapProseToTable: round(wrap.getBoundingClientRect().top - prose.getBoundingClientRect().bottom),
        gapTableToCode: round(block.getBoundingClientRect().top - wrap.getBoundingClientRect().bottom),
        weights: [...new Set([...document.querySelectorAll('.wb-conversation .message-content *, .wb-conversation .wb-tool-group *')].filter((n) => n.childNodes.length && [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((n) => style(n).fontWeight))],
        bubbleToReply: replies.length && bubbles.length ? round(replies[0].getBoundingClientRect().top - bubbles[0].getBoundingClientRect().bottom) : null,
        replyToNextBubble: bubbles.length > 1 ? round(bubbles[1].getBoundingClientRect().top - replies[0].getBoundingClientRect().bottom) : null,
      };
    })()`);
    report.measures["reply." + tag] = measured;
    if (locale === "en" && toneName === "charcoal") {
      assert.deepEqual(measured.tableRowHeights, [32, 32, 32], "table rows are 32 px");
      assert.equal(measured.cellBorderLeft, "0px", "no vertical rules");
      assert.equal(measured.cellBorderRight, "0px", "no vertical rules");
      assert.equal(measured.wrapRadius, "8px");
      assert.equal(measured.thSize, "12px");
      assert.equal(measured.thWeight, "600");
      assert.equal(measured.tdSize, "13px");
      assert.equal(measured.headerHeight, 32, "code header is 32 px");
      assert.notEqual(measured.headerBg, measured.codeBg, "the header has its own surface");
      assert.equal(measured.language, "ts");
      assert.match(measured.copy, /Copy/);
      assert.equal(measured.gapProseToTable, 12, "12 px between blocks");
      assert.equal(measured.gapTableToCode, 12, "12 px between blocks");
      assert.deepEqual(measured.weights.filter((weight) => !["400", "600"].includes(weight)), [], "weights 400 and 600 only");
    } else assert.equal(measured.language, "ts");
    assert.match(measured.copy, locale === "zh" ? /复制/ : /Copy/);
    await capture("reply-" + tag, { contrastScope: ".wb-conversation" });
    await scrollTo(".user-message .message-content", "start");
    await s.settle();
    await capture("reply-rhythm-" + tag);
  }

  async function toolActivity(locale, toneName) {
    const tag = `${locale}-${toneName}`;
    await view(L[locale].code);
    await js("document.querySelector('.wb-tool-group[open] > summary')?.click()");
    await scrollTo(".wb-tool-group", "center");
    await s.settle();
    const collapsed = await js(`(() => {
      const group = document.querySelector('.wb-tool-group');
      const summary = group.querySelector(':scope > summary');
      const worked = group.querySelector('.wb-tool-worked');
      const prose = document.querySelector('.assistant-message .message-content p');
      const walker = document.createTreeWalker(worked, NodeFilter.SHOW_TEXT);
      walker.nextNode();
      const range = document.createRange(); range.selectNodeContents(walker.currentNode);
      return { text: [worked.textContent, ...[...group.querySelectorAll('.wb-tool-counts > span')].map((node) => node.textContent)].join(' · ').replace(/\\s+/g, ' ').trim(), wordsLeft: Math.round(range.getBoundingClientRect().left * 100) / 100,
        proseLeft: Math.round(prose.getBoundingClientRect().left * 100) / 100, height: summary.getBoundingClientRect().height, open: group.open,
        aria: summary.getAttribute('aria-label') };
    })()`);
    report.measures["tools.collapsed." + tag] = collapsed;
    near(collapsed.wordsLeft, collapsed.proseLeft, 1, "the words of the collapsed row start on the prose edge");
    assert.equal(collapsed.height, 32);
    // The fixture's work takes milliseconds: a row under a second claims no "Worked for" time.
    if (locale === "en") assert.match(collapsed.text, /^Worked · 30 reads · 10 searches · 1 edit · tests passed$/, "collapsed summary wording: " + collapsed.text);
    else assert.match(collapsed.text, /^已完成 · 读取 30 次 · 搜索 10 次 · 编辑 1 次 · 测试通过$/, "collapsed summary wording: " + collapsed.text);
    await capture("tools-collapsed-" + tag);
    await js("document.querySelector('.wb-tool-group > summary').click()");
    await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-steps > .wb-tool-step').length"), (count) => count === 4, "four rows");
    await js("document.querySelector('.wb-tool-steps > .wb-tool-substeps:not([open]) > summary')?.click()");
    await until(() => js("document.querySelectorAll('.wb-tool-substeps[data-kind=\"read\"] .wb-tool-nested > .wb-tool-line').length"), (count) => count === 30, "30 reads");
    await js("document.querySelector('.wb-tool-group').scrollIntoView({ block: 'start' })");
    await s.settle();
    const expanded = await js(`(() => {
      const squash = (node) => node && [...node.children].map((child) => child.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' ');
      const rows = [...document.querySelectorAll('.wb-tool-group .wb-tool-step > summary')];
      const first = document.querySelector('.wb-tool-nested > .wb-tool-line');
      const nested = document.querySelector('.wb-tool-substeps[data-kind="read"] .wb-tool-nested');
      const groupHead = document.querySelector('.wb-tool-substeps[data-kind="read"] > summary');
      const chevron = groupHead.querySelector('.wb-tool-group-chevron').getBoundingClientRect();
      const top = [...document.querySelectorAll('.wb-tool-steps > .wb-tool-step')];
      const edit = top.find((node) => node.dataset.kind === 'edit')?.querySelector('summary');
      const test = top.find((node) => node.dataset.kind === 'test')?.querySelector('summary');
      const icon = groupHead.querySelector('.wb-tool-icon').getBoundingClientRect();
      const target = first.querySelector('.wb-tool-detail');
      const labels = [...document.querySelectorAll('.wb-tool-group .wb-tool-verb')].map((node) => node.textContent + ' ' + (node.closest('summary').title || ''));
      return { heights: [...new Set(rows.map((row) => Math.round(row.getBoundingClientRect().height * 100) / 100))], iconSize: [icon.width, icon.height],
        lineHeight: Math.round(first.getBoundingClientRect().height), lines: nested.children.length, nestedMax: Math.round(nested.clientHeight), nestedScrolls: nested.scrollHeight > nested.clientHeight,
        chevronLeftOfIcon: chevron.right <= icon.left, steppedInside: nested.querySelectorAll('details').length, times: [...nested.querySelectorAll('.wb-tool-result')].length,
        target: target.textContent, targetFont: getComputedStyle(target).fontFamily.slice(0, 40), targetSize: getComputedStyle(target).fontSize, targetWeight: getComputedStyle(target).fontWeight,
        editRow: squash(edit), testRow: squash(test),
        groups: [...document.querySelectorAll('.wb-tool-substeps > summary')].map(squash),
        raw: labels.filter((label) => /\\b(grep|bash|powershell|multiedit|apply_patch)\\b/i.test(label) || /(^|\\s)(read|edit|write) /.test(label)),
        };
    })()`);
    report.measures["tools.expanded." + tag] = expanded;
    assert.deepEqual(expanded.heights, [28], "expanded rows are 28 px");
    assert.equal(expanded.lineHeight, 24, "the lines of a group are 24 px");
    assert.equal(expanded.lines, 30);
    assert(expanded.nestedMax <= 240 && expanded.nestedScrolls, "thirty reads stop at 240 px and scroll: " + expanded.nestedMax);
    assert(expanded.chevronLeftOfIcon, "the group chevron sits at the left");
    assert.equal(expanded.steppedInside, 0, "one level of nesting: the lines of a group have no disclosure of their own");
    assert.equal(expanded.times, 0, "steps under a second show no time");
    assert.deepEqual(expanded.iconSize, [14, 14]);
    assert.equal(expanded.targetSize, "12px");
    assert.equal(expanded.targetWeight, "400", "the mono target is regular, not bold");
    assert.match(expanded.targetFont, /Cascadia|Consolas|mono/i);
    if (locale === "en") {
      assert.deepEqual(expanded.groups, ["Read 30 files", "Ran 10 searches"], "groups of three or more steps");
      assert.match(expanded.editRow, /^Edited src\/module-00\.ts \+1 −1$/);
      assert.match(expanded.testRow, /^Ran tests npm test/);
      assert.match(expanded.testRow, /42 passed$/);
    } else {
      assert.deepEqual(expanded.groups, ["读取 30 个文件", "搜索 10 次"]);
      assert.match(expanded.editRow, /^编辑 src\/module-00\.ts \+1 −1$/);
      assert.match(expanded.testRow, /42 通过$/);
    }
    assert.deepEqual(expanded.raw, [], "no raw tool names");
    await capture("tools-expanded-" + tag);
    await js("document.querySelector('.wb-tool-group > summary').click()");
  }

  for (const toneName of ["charcoal", "parchment"]) {
    await setTone(toneName);
    await setLocale("en");
    await replies("en", toneName);
    await toolActivity("en", toneName);
  }
  await setTone("charcoal");
  await setLocale("zh");
  await replies("zh", "charcoal");
  await toolActivity("zh", "charcoal");
  await setLocale("en");

  for (const toneName of ["charcoal", "parchment"]) {
    await setTone(toneName);
    await setLocale("en");
    await changes("en", toneName);
    await sessionDetails("en", toneName);
  }
  await setTone("charcoal");
  await setLocale("zh");
  await changes("zh", "charcoal");
  await sessionDetails("zh", "charcoal");
  await setLocale("en");

  // ---------- Sidebar hover states and the status glyph ----------
  async function sidebarHover(locale) {
    await setLocale(locale);
    await view(L[locale].code);
    await inspectorTab(L[locale].details).catch(() => undefined);
    const centre = (selector) => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height / 2) }; })()`);
    for (const [selector, name] of [[".wb-session-search", "search"], [".shell-project", "project"], [".wb-new-session", "new"]]) {
      const point = await centre(selector);
      web.sendInputEvent({ type: "mouseMove", x: point.x - 6, y: point.y });
      await delay(60);
      web.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
      await delay(260);
      const state = await js(`(() => { const host = document.querySelector(${JSON.stringify(selector)});
        const caps = host.querySelector('.shell-row-hint'); const filter = host.querySelector('.wb-archive-toggle');
        const cap = caps?.querySelector('.wb-keycap');
        return { caps: caps ? { opacity: getComputedStyle(caps).opacity, text: [...caps.children].map((node) => node.textContent).join(' ') } : null,
          capBorder: cap ? getComputedStyle(cap).borderTopColor : null, rowFill: getComputedStyle(host).backgroundColor,
          filter: filter ? getComputedStyle(filter).opacity : null }; })()`);
      report.measures[`sidebar.hover.${name}.${locale}`] = state;
      if (name === "search") { assert.equal(state.caps.opacity, "1"); assert.equal(state.caps.text, "Ctrl K"); }
      if (name === "new") { assert.equal(state.caps.opacity, "1"); assert.equal(state.caps.text, "Ctrl N"); assert(state.capBorder && state.capBorder !== state.rowFill, "the hovered row's keycaps keep a visible outline " + JSON.stringify(state)); }
      if (name === "project") assert.equal(state.filter, "1", "the session menu shows on hover");
      await capture(`sidebar-hover-${name}-${locale}`);
    }
    // The session menu carries Locate current session (the crosshair left the search row).
    await js("document.querySelector('.shell-project .wb-archive-toggle').click()");
    await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"locate\"]'))"), Boolean, "the session menu offers locate");
    await delay(260);
    await capture(`sidebar-menu-${locale}`);
    s.key("Escape");
    await until(() => js("!document.querySelector('.shell-menu')"), Boolean, "session menu closed");
    web.sendInputEvent({ type: "mouseMove", x: 700, y: 400 });
  }
  await setTone("charcoal");
  await sidebarHover("en");
  await sidebarHover("zh");
  await setLocale("en");
  // The running, waiting, failed and unread glyphs come from real task states: tests/session-attention-electron.cjs asserts them and takes the shots.

  // ---------- Failed and running tool states, the archived sidebar ----------
  async function openSessionByTitle(title) {
    await until(() => js(`(() => { const row = [...document.querySelectorAll('.wb-session-open')].find((node) => node.textContent.includes(${JSON.stringify(title)}));
      if (!row || row.disabled) return false; row.click(); return true; })()`), Boolean, "open session " + title);
    await until(() => js("document.querySelector('.wb-session-row.current .wb-session-title-text')?.textContent"), (value) => value?.includes(title), "session " + title + " is current");
    await until(() => js("Boolean(document.querySelector('.wb-tool-group'))"), Boolean, "its tool activity");
    await s.settle();
  }
  async function failedTools(locale) {
    await setLocale(locale);
    await view(L[locale].code);
    await openSessionByTitle("MCP gateway");
    await js("document.querySelector('.wb-tool-group:not([open]) > summary')?.click()");
    await until(() => js("Boolean(document.querySelector('.wb-tool-group[open] .wb-tool-steps'))"), Boolean, "tool list open");
    await scrollTo(".wb-tool-group", "start");
    await s.settle();
    await delay(350);
    const failed = await js(`(() => {
      const group = document.querySelector('.wb-tool-group');
      const squash = (node) => node && [...node.children].map((child) => child.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' ');
      const style = (node) => getComputedStyle(node);
      const outcome = group.querySelector('.wb-tool-outcome');
      const other = group.querySelector('.wb-tool-failed');
      const opened = group.querySelector('.wb-tool-substeps[open]');
      const errorRows = [...group.querySelectorAll('summary[data-status="error"]')].filter((node) => node.closest('.wb-tool-step'));
      return { summary: [...group.querySelectorAll('.wb-tool-counts > span')].map((node) => node.textContent), outcome: outcome?.textContent, outcomeColor: outcome ? style(outcome).color : null,
        otherFailed: other?.textContent, failColor: style(document.querySelector('.app-shell')).getPropertyValue('--wb-fail'),
        groupOpen: Boolean(opened), errorRows: errorRows.map(squash), resultColors: errorRows.map((node) => style(node.querySelector('.wb-tool-result')).color),
        iconColors: errorRows.map((node) => style(node.querySelector('.wb-tool-icon')).color),
        chevron: [style(group.querySelector('.wb-tool-chevron')).rotate, style(group.querySelector('.wb-tool-chevron')).transform] };
    })()`);
    report.measures["tools.failed." + locale] = failed;
    assert.equal(failed.outcome, locale === "zh" ? "测试失败" : "tests failed");
    assert.equal(failed.otherFailed, locale === "zh" ? "1 项失败" : "1 failed");
    assert.equal(failed.groupOpen, true, "a group holding a failed step opens by itself");
    assert.deepEqual(failed.chevron, ["none", "matrix(0, 1, -1, 0, 0, 0)"], "the open chevron points down (one rotation, not two)");
    assert(failed.errorRows.length >= 2, "failed rows are marked: " + failed.errorRows.join(" | "));
    assert(failed.resultColors.every((color) => color === failed.outcomeColor), "the failure colour is the one fail token");
    // A4-P1-4: targets are quieter than prose, a step never echoes its own arguments, and the nested list has no horizontal scroller.
    const quiet = await js(`(() => {
      const probe = document.createElement('i'); document.querySelector('.app-shell').append(probe); probe.style.color = 'var(--wb-text)';
      const text = getComputedStyle(probe).color; probe.remove();
      const details = [...document.querySelectorAll('.wb-conversation .wb-tool-detail')];
      return { text, details: details.length, loud: details.filter((node) => getComputedStyle(node).color === text).length,
        weights: [...new Set(details.map((node) => getComputedStyle(node).fontWeight))],
        echoes: [...document.querySelectorAll('.wb-tool-step')].filter((step) => step.querySelector(':scope > summary .wb-tool-detail') && step.querySelector('.wb-tool-input')).length,
        nestedOverflowX: [...new Set([...document.querySelectorAll('.wb-tool-nested')].map((node) => getComputedStyle(node).overflowX))],
        depth: Math.max(0, ...[...document.querySelectorAll('.wb-tool-group details')].map((node) => { let n = 0; for (let p = node.parentElement; p; p = p.parentElement) if (p.matches('details')) n++; return n; })) };
    })()`);
    report.measures["tools.quiet." + locale] = quiet;
    assert(quiet.details > 0 && quiet.loud === 0, "tool targets use the muted color, not the prose color " + JSON.stringify(quiet));
    assert.deepEqual(quiet.weights, ["400"], "tool targets are regular weight");
    assert.equal(quiet.echoes, 0, "a step with a target does not repeat its arguments as JSON");
    assert(quiet.nestedOverflowX.every((value) => value === "hidden"), "the nested list has no horizontal scroller " + JSON.stringify(quiet));
    assert(quiet.depth <= 2, "tool activity nests at most two disclosures below the group " + JSON.stringify(quiet));
    await capture("tools-failed-" + locale);
  }
  async function runningTools(locale) {
    await setLocale(locale);
    await view(L[locale].code);
    const stamp = Date.now();
    const message = { role: "assistant", timestamp: stamp, content: [], api: "openai-completions", provider: "fixture", model: "visual",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    s.emit({ type: "agent_start" }, { type: "message_start", message },
      { type: "tool_execution_start", toolCallId: "run-1", toolName: "read", args: { path: "src/live-one.ts" } },
      { type: "tool_execution_end", toolCallId: "run-1", toolName: "read", result: { content: [{ type: "text", text: "ok" }] }, isError: false },
      { type: "tool_execution_start", toolCallId: "run-2", toolName: "bash", args: { command: "npm test -- --watch=false" } });
    await until(() => js("Boolean(document.querySelector('.wb-tool-group summary[data-status=running]'))"), Boolean, "a running tool group");
    await js("(() => { const group = [...document.querySelectorAll('.wb-tool-group')].at(-1); if (!group.open) group.querySelector('summary').click(); })()");
    await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-step').length"), (count) => count >= 2, "live steps listed");
    await js("[...document.querySelectorAll('.wb-tool-group')].at(-1).scrollIntoView({ block: 'center' })");
    await s.settle();
    const running = await js(`(() => {
      const group = [...document.querySelectorAll('.wb-tool-group')].at(-1);
      const rows = [...group.querySelectorAll('.wb-tool-step > summary')].map((node) => [...node.children].map((child) => child.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' '));
      return { worked: group.querySelector('.wb-tool-worked').textContent, rows, status: group.querySelector(':scope > summary').dataset.status };
    })()`);
    report.measures["tools.running." + locale] = running;
    assert.equal(running.worked, locale === "zh" ? "正在工作" : "Working");
    assert.match(running.rows.at(-1), locale === "zh" ? /^运行测试 npm test -- --watch=false 运行中$/ : /^Running tests npm test -- --watch=false Running$/);
    await capture("tools-running-" + locale);
    s.emit({ type: "tool_execution_end", toolCallId: "run-2", toolName: "bash", result: { content: [{ type: "text", text: "Tests: 3 passed" }] }, isError: false },
      { type: "message_end", message }, { type: "agent_end", messages: [message] });
    await delay(300);
  }
  async function archivedSidebar(locale) {
    await setLocale(locale);
    await view(L[locale].code);
    await js("document.querySelector('.shell-project .wb-archive-toggle').click()");
    await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"archived\"]'))"), Boolean, "the archive menu");
    await js("document.querySelector('.shell-menu [data-menu-item=\"archived\"]').click()");
    await until(() => js("Boolean(document.querySelector('.shell-archived-heading'))"), Boolean, "the archived heading");
    await s.settle();
    const emptyAlign = await js(`(() => { const left = (node) => { const r = document.createRange(); r.selectNodeContents(node); return Math.round(r.getBoundingClientRect().left * 10) / 10; };
      const empty = document.querySelector('.shell-sidebar .wb-empty'), ref = document.querySelector('.shell-sidebar .wb-session-title-text, .shell-sidebar .shell-group-heading');
      return empty && ref ? { empty: left(empty), ref: left(ref) } : null; })()`);
    report.measures["sidebar.archived.empty." + locale] = emptyAlign;
    if (emptyAlign) assert(Math.abs(emptyAlign.empty - emptyAlign.ref) <= 2, "the empty-list text starts where session titles start " + JSON.stringify(emptyAlign));
    const emptyText = await js("document.querySelector('.shell-sidebar .wb-empty')?.textContent ?? null");
    if (emptyText !== null) assert.equal(emptyText, locale === "zh" ? "没有已归档的会话。" : "No archived sessions.", "the archived list says what it is");
    await capture("sidebar-archived-" + locale);
    await js("document.querySelector('.shell-project .wb-archive-toggle').click()");
    await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=\"active\"]'))"), Boolean, "the archive menu again");
    await js("document.querySelector('.shell-menu [data-menu-item=\"active\"]').click()");
    await until(() => js("!document.querySelector('.shell-archived-heading')"), Boolean, "back to active sessions");
  }
  await setTone("charcoal");
  await archivedSidebar("en");
  await archivedSidebar("zh");
  await failedTools("en");
  await failedTools("zh");
  await runningTools("en");
  await runningTools("zh");
  await setLocale("en");

  failed = null;
  harness.finish();
})().catch((error) => {
  failed = error;
  report.error = String(error?.stack || error);
  harness.finish();
});
