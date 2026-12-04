"use strict";

// Round 7 coverage: screens no other desktop test looks at, in English and Chinese, Obsidian (dark) and Paper (light).
//   1. Chat view: empty, and with one reply.
//   2. Agents > Automations: empty, a list of jobs, the Enable dialog, the New job form and the Edit job dialog.
//   3. Agents > Workflows: the list, an expanded step row and the New workflow dialog.
//   4. Settings (General, Appearance, About, Keyboard while recording a shortcut) and Customize, also at 2560x1440
//      and in forced colors.
//   5. Every inspector pane listed under "More panels".
// Each screen is shot and audited by page-side checks (tests/fixtures/coverage.cjs): no clipped text, nothing outside
// the window, no engineering words, no text in the other language. Boots the production main process against a disposable
// profile, a temporary Git project and seeded Pi sessions; the loopback canary proves no provider request is made.
//
//   BEICHEN_SCREENS_QA=<new empty temp folder named beichen-screens-qa-*> electron tests/screens-coverage-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, seedSession, until, delay, assistant } = require("./fixtures/visual-workbench.cjs");
const shellUi = require("./fixtures/shell-ui.cjs");
const { screenAudit, clickText, hits } = require("./fixtures/coverage.cjs");
const { tabStripAudit, assertTabStrip } = require("./fixtures/tab-strip.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const SHORT = "A quick question about the build";

async function seed(context) {
  const seeded = await seedSession(context);
  // A second session with exactly one reply, for the Chat view.
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const native = SessionManager.create(context.cwd, context.sessionDir);
  native.appendModelChange("fixture", "visual");
  native.appendThinkingLevelChange("off");
  const stamp = Date.now() - 5 * 60_000;
  native.appendMessage({ role: "user", timestamp: stamp, content: [{ type: "text", text: SHORT }] });
  native.appendMessage(assistant(stamp + 1, [{ type: "text", text: "The build runs `npm run build`, then writes the result to `dist`." }], 10));
  return seeded;
}

const harness = launchVisualWorkbench({ prefix: "beichen-screens-qa-", envName: "BEICHEN_SCREENS_QA", locale: "en", git: true, seed });
const { report } = harness;
report.screens = {};
report.audits = {};
report.panes = [];
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const T = {
  en: { newSession: "New session", newJob: "New job", editJob: "Edit job", enable: "Enable", newWorkflow: "New workflow", ask: "Ask anything", general: "General", cancel: "Cancel" },
  zh: { newSession: "新建会话", newJob: "新建定时任务", editJob: "编辑定时任务", enable: "启用", newWorkflow: "新建工作流", ask: "", general: "通用", cancel: "取消" },
};

void (async () => {
  const s = await harness.boot();
  const { js, page, shot, web, win } = s;
  if (requireRtx) { assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i); assert.match(s.gpu.compositing, /^enabled/); }
  let locale = "en";
  const check = async (name, scope, options = {}) => {
    await delay(450); // menus and dialogs fade in; shoot the settled state
    report.screens[name] = path.basename(await shot(name));
    const audit = await page(screenAudit, scope || "", locale);
    report.audits[name] = audit;
    assert.deepEqual(audit.words, [], name + ": no engineering words");
    if (!options.allowLeak) assert.deepEqual(audit.leaked, [], name + ": no other-language text");
    assert.deepEqual(audit.outside, [], name + ": nothing leaves the window");
    if (!options.allowClip) assert.deepEqual(audit.clipped, [], name + ": no clipped text");
    assert.equal(audit.pageScroll, false, name + ": no horizontal page scroll");
  };
  const exists = (selector) => js(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
  const resize = async (width, height) => {
    win.setContentSize(width, height);
    await until(() => js("innerWidth"), (value) => Math.abs(value - width) <= 2, "window " + width);
    await delay(250);
  };
  const press = (key, modifiers) => { s.key(key, modifiers); return s.settle(); };
  const goCode = async () => { await js(clickText('.shell-view[data-view="code"] button', ".")); await s.settle(); };
  const goChat = async () => { await js(clickText(".wb-view-switch button", locale === "zh" ? "^对话$" : "^Chat$")); await delay(500); await s.settle(); };
  const goAgentsTab = async (tab) => {
    await goCode();
    await js(shellUi.openView({ automation: "Automations", workflow: "Workflows", mission: "Missions" }[tab]));
    await s.settle();
  };
  const settingsOpen = () => exists(".wb-settings[role=dialog]");
  const openSettings = async (pageId) => {
    if (!await settingsOpen()) { await press(",", ["control"]); await until(settingsOpen, Boolean, "settings opens"); }
    await js(`document.querySelector('.wb-settings-nav-row[data-page=${pageId}]').click()`);
    await until(() => js(`document.querySelector('.wb-settings')?.dataset.page === ${JSON.stringify(pageId)} && !document.querySelector('.wb-settings-column [role=status].wb-settings-empty')`), Boolean, "page " + pageId);
    await s.settle();
  };
  const closeSettings = async () => { if (await settingsOpen()) { await press("Escape"); await until(async () => !(await settingsOpen()), Boolean, "settings closes"); } };
  const customizeOpen = () => js("Boolean(document.querySelector('.cz-page, .customize-page')?.getClientRects().length)");
  const openCustomize = async () => {
    if (!await customizeOpen()) { await js(clickText("#wb-navigation button", locale === "zh" ? "^自定义$" : "^Customize$")); await until(customizeOpen, Boolean, "customize opens"); }
    await s.settle();
  };
  const setLook = async (nextLocale, tone) => {
    await js(shellUi.setLanguage(nextLocale));
    locale = nextLocale;
    await js(shellUi.setTone(tone));
    await until(() => js("document.querySelector('.app-shell')?.dataset.workbenchTone"), (value) => value === tone, "tone " + tone);
    await s.settle();
  };
  const T_ = () => T[locale];

  // --- Fixtures: three automation jobs and one workflow, created through the same IPC the panels use.
  const model = { provider: "fixture", modelId: "visual", thinkingLevel: "off" };
  const created = await js(`(async () => {
    const model = ${JSON.stringify(model)};
    const jobs = [
      { title: "Nightly checks", role: "executor", instructions: "Run the test suite and report failures.", selection: model, triggers: { schedule: { kind: "interval", everyMinutes: 60 } } },
      { title: "Main branch review", role: "reviewer", instructions: "Review each push to main.", selection: model, triggers: { gitRef: "refs/heads/main", paths: ["src/sum.ts"] } },
      { title: "Manual cleanup", role: "executor", instructions: "Tidy the workspace.", selection: model, triggers: {} },
    ];
    const made = [];
    for (const job of jobs) made.push((await window.beichen.automations.create(job)).id);
    const workflow = await window.beichen.workflows.create({ source: "authored", title: "Release notes", models: { planner: model, executor: model, reviewer: model },
      tasks: [{ key: "read", title: "Read the changelog", role: "reviewer", text: "Read CHANGELOG.md", fileScope: ["CHANGELOG.md"] },
        { key: "write", title: "Draft the notes", role: "executor", text: "Draft the release notes", dependsOn: ["read"], fileScope: ["NOTES.md"] }] });
    return { jobs: made, workflow: workflow.id };
  })()`);
  assert.equal(created.jobs.length, 3);

  // Empty states first: Automations and Workflows have nothing in a project that was never used. The jobs above are
  // hidden behind a fresh project only in the product's own empty copy, so the empty screens are shot from the
  // no-model test's profile (tests/no-model-electron.cjs); here the lists are the evidence.

  for (const locale_ of ["en", "zh"]) {
    for (const tone of ["charcoal", "parchment"]) {
      await setLook(locale_, tone);
      const dark = tone === "charcoal";
      const suffix = `${locale_}-${dark ? "dark" : "light"}`;
      const t = T_();

      // 1. Chat view: empty (New session), then one reply.
      await goChat();
      await js(clickText("#wb-navigation button", "^" + t.newSession));
      await until(() => js("document.querySelectorAll('.message-content').length === 0 && Boolean(document.querySelector('.composer textarea'))"), Boolean, suffix + ": an empty chat");
      assert.equal(await exists(".composer textarea"), true);
      assert.equal(await js(hits(".composer textarea")), true, suffix + ": the chat composer is hit-testable");
      assert.equal(await js("document.querySelector('.composer .send-button')?.disabled"), true, suffix + ": nothing to send yet");
      await check("chat-empty-" + suffix);
      // R7 (C-P2-9, A5-P1-4): the title bar keeps Search and Ctrl K in Chat, and Ctrl K reaches the sidebar search; a connected
      // model shows no status dot at all (it is never a permanent green).
      assert.equal(await exists(".shell-titlebar .shell-command-button"), true, suffix + ": Chat's title bar keeps the search button");
      assert.equal(await exists(".shell-connection"), false, suffix + ": no status dot while a model is connected");
      assert.equal(await js("document.body.innerText.includes('关注 B 站')"), false, suffix + ": no title-bar promo");
      await js("document.activeElement?.blur?.()");
      s.key("k", ["control"]);
      await until(() => js("document.activeElement === document.querySelector('.wb-session-search input')"), Boolean, suffix + ": Ctrl K focuses the sidebar search in Chat");
      await js("document.activeElement?.blur?.()");
      await js(clickText(".wb-session-open", SHORT.slice(0, 20)));
      await until(() => js("document.body.innerText.includes('npm run build')"), Boolean, suffix + ": the one-reply chat");
      assert.equal(await js("document.querySelectorAll('.message-content').length"), 2, suffix + ": one question and one reply");
      assert.equal(await js(hits(".composer textarea")), true);
      await check("chat-one-reply-" + suffix);

      // 1b. R7 (A5-P0-1, C-P2-7): the model menu with a model connected (grid rows, value flush right) and the + menu rows.
      await goCode();
      await until(() => js("Boolean(document.querySelector('.composer .model-summary-pill:not(:disabled)'))"), Boolean, suffix + ": the model chip is ready");
      await js("document.querySelector('.composer .model-summary-pill')?.click()");
      await until(() => exists(".model-reasoning-popover .model-config-row"), Boolean, suffix + ": the model menu opens");
      await delay(300);
      assert.equal(await js("[...document.querySelectorAll('.model-reasoning-popover .model-config-row')].every((row) => getComputedStyle(row).display === 'grid' && row.offsetHeight === 42)"), true, suffix + ": model menu rows are the 42 px grid");
      assert.equal(await exists(".model-connect-row"), false, suffix + ": a connected profile never offers Connect a model in the picker");
      await check("model-menu-" + suffix);
      await press("Escape");
      if (await exists(".composer .wb-composer-add")) {
        await js("document.querySelector('.composer .wb-composer-add').click()");
        await until(() => exists(".wb-menu-item"), Boolean, suffix + ": the + menu opens");
        await delay(250);
        const rows = await js("[...document.querySelectorAll('.wb-menu-item')].map((row) => ({ label: row.dataset.label, icon: Boolean(row.querySelector('.wb-menu-icon svg')), checked: row.getAttribute('aria-checked'), check: Boolean(row.querySelector('.wb-menu-check')), on: row.querySelector('.wb-menu-check')?.dataset.on }))");
        assert(rows.every((row) => row.icon), suffix + ": every + menu row has an icon " + JSON.stringify(rows));
        assert(rows.every((row) => row.checked !== 'true' || row.check), suffix + ": a row that is on shows a check " + JSON.stringify(rows));
        assert(rows.filter((row) => row.label === 'Next-step suggestions' || row.label === '下一步建议').every((row) => row.check && (row.on === 'true') === (row.checked === 'true')), suffix + ": the next-step suggestions row always shows its state (box ticked or empty) " + JSON.stringify(rows));
        await check("composer-menu-" + suffix);
        await press("Escape");
      }
      await goChat();

      // 2. Automations.
      await goAgentsTab("automation");
      await until(() => js("document.querySelectorAll('.wb-automation-list > li').length >= 3"), Boolean, suffix + ": three jobs listed");
      assert.equal(await js("document.querySelectorAll('.wb-automation-list > li .wb-automation-job').length"), 3);
      assert.match(await text(".wb-automation-header p"), locale_ === "zh" ? /已启用定时任务/ : /0 enabled jobs/, suffix + ": the count reads in lower case");
      assert.equal(await js("(() => { const strip = document.querySelector('.wb-automation-tabs').getBoundingClientRect(); const panel = document.querySelector('.wb-automation-panel').getBoundingClientRect(); return strip.width < panel.width * 0.6; })()"), true, "the Jobs / Runs / Triage strip hugs its content");
      assert.equal(await js("(() => { const strip = document.querySelector('.wb-automation-tabs').getBoundingClientRect(); const selected = document.querySelector('.wb-automation-tabs [aria-pressed=true]').getBoundingClientRect(); return selected.height >= strip.height - 6 && selected.height >= 24; })()"), true, suffix + ": the selected Jobs pill fills its track");
      assert.equal(await js("/refs.heads|Git ref/.test(document.querySelector('.wb-automation-list').innerText)"), false, suffix + ": no Git ref in the job rows");
      assert.equal(await js(hits(".wb-automation-primary")), true);
      await check("automations-list-" + suffix);
      if (dark) {
        // The Enable dialog (background runs need an explicit yes), the New job form and the Edit job dialog.
        assert.equal(await js("document.querySelectorAll('.wb-automation-list [role=switch]').length >= 1"), true, suffix + ": a job's state is a switch");
        assert.doesNotMatch(await text(".wb-automation-list"), /^Schedule$|^时间安排$/m, suffix + ": a paused job names its cadence, not the bare word");
        await js("(() => { const off = [...document.querySelectorAll('.wb-automation-list [role=switch]')].find((node) => node.getAttribute('aria-checked') === 'false'); off.click(); })()");
        await until(() => exists(".wb-automation-dialog"), Boolean, suffix + ": the Enable dialog");
        assert.match(await text(".wb-automation-dialog .wb-automation-meta"), locale_ === "zh" ? /工作树里自动运行，不会改动你当前的文件/ : /separate worktree, so your files stay as they are/, suffix + ": the Enable dialog says what will happen and that files stay untouched");
        assert.doesNotMatch(await text(".wb-automation-dialog"), /Git worktree|Git 工作树|isolated|configuration|配置/, suffix + ": no engineering words in the Enable dialog");
        await check("automations-enable-dialog-" + suffix, ".wb-automation-dialog");
        await js(clickText(".wb-automation-dialog .wb-btn", "^" + t.cancel + "$"));
        await until(async () => !(await exists(".wb-automation-dialog")), Boolean, "dialog closed");
        await js(clickText(".wb-automation-panel .wb-automation-primary", "."));
        await until(() => exists(".wb-automation-dialog [data-field=title]"), Boolean, suffix + ": the New job form");
        assert.equal(await js("document.querySelectorAll('.wb-automation-dialog .wb-btn--primary').length"), 1, "one primary button in the form");
        assert.equal(await js("document.activeElement?.dataset?.field"), "title", "focus starts in the title field");
        await check("automations-new-job-" + suffix, ".wb-automation-dialog");
        // Trigger sources: the label, the schedule field and (on a calendar schedule) time, zone and weekdays share one left edge,
        // and nothing leaves the dialog body. The rule above the section is a shadow, so the label is not notched into it.
        await js("(() => { const field = document.querySelector('.wb-automation-dialog [data-field=schedule]'); field.click(); })()");
        await until(() => js("Boolean(document.querySelector('[data-menu-item=\"option:calendar\"]'))"), Boolean, suffix + ": the schedule menu opens");
        await js("document.querySelector('[data-menu-item=\"option:calendar\"]').click()");
        await until(() => js("Boolean(document.querySelector('.wb-automation-dialog .wb-automation-days'))"), Boolean, suffix + ": the calendar schedule shows its weekdays");
        const trig = await js(`(() => { const set = document.querySelector('.wb-automation-triggers'); const box = set.getBoundingClientRect(); const left = (node) => Math.round(node.getBoundingClientRect().left);
          const fields = [...set.querySelectorAll('.wb-field')]; const dialog = document.querySelector('.wb-automation-dialog .wb-form-body, .wb-automation-dialog');
          return { legend: left(set.querySelector(':scope > legend')), fields: fields.map(left), days: left(set.querySelector('.wb-automation-days > legend')), set: Math.round(box.left),
            rightOk: fields.every((node) => node.getBoundingClientRect().right <= box.right + 1), border: getComputedStyle(set).borderTopWidth, shadow: getComputedStyle(set).boxShadow !== 'none', bodyScrollX: dialog.scrollWidth > dialog.clientWidth + 1 }; })()`);
        assert.equal(trig.border, "0px", suffix + ": the trigger section has no notched border " + JSON.stringify(trig));
        assert.equal(trig.shadow, true, suffix + ": the trigger section keeps its rule " + JSON.stringify(trig));
        assert.ok(trig.fields.length >= 3 && trig.fields[0] === trig.legend && trig.set === trig.legend && trig.days === trig.legend, suffix + ": trigger sources share one left edge " + JSON.stringify(trig));
        assert.equal(trig.rightOk, true, suffix + ": trigger fields stay inside the section " + JSON.stringify(trig));
        assert.equal(trig.bodyScrollX, false, suffix + ": the dialog does not scroll sideways " + JSON.stringify(trig));
        await check("automations-new-job-calendar-" + suffix, ".wb-automation-dialog");
        await js(clickText(".wb-automation-dialog .wb-btn", "^" + t.cancel + "$"));
        await until(async () => !(await exists(".wb-automation-dialog")), Boolean, "form closed");
        await js(clickText(".wb-automation-list .wb-btn", "^" + t.editJob + "$"));
        await until(() => exists(".wb-automation-dialog [data-field=title]"), Boolean, suffix + ": the Edit job dialog");
        assert.notEqual(await js("document.querySelector('.wb-automation-dialog [data-field=title]').value"), "", "the job's own title is filled in");
        await check("automations-edit-job-" + suffix, ".wb-automation-dialog");
        await js(clickText(".wb-automation-dialog .wb-btn", "^" + t.cancel + "$"));
        await until(async () => !(await exists(".wb-automation-dialog")), Boolean, "edit closed");
      }

      // 3. Workflows.
      await goAgentsTab("workflow");
      await until(() => exists(".wb-workflow-body"), Boolean, suffix + ": a workflow is shown");
      assert.equal(await js("document.querySelectorAll('.wb-workflow-tasks > li').length"), 2, suffix + ": two steps");
      await check("workflows-list-" + suffix);
      if (dark) {
        const detail = await js("(() => { const head = document.querySelector('.wb-workflow-body .wb-workflow-header'); const title = head.querySelector('h3').getBoundingClientRect(); const status = head.querySelector('.wb-workflow-status').getBoundingClientRect(); const review = [...document.querySelectorAll('.wb-workflow-body .wb-workflow-actions .wb-btn')]; return { gap: status.left - title.right, badge: head.querySelector('.wb-workflow-status').classList.contains('wb-badge'), primary: review.filter((b) => b.classList.contains('wb-btn--primary')).length, stopGhost: review.filter((b) => b.classList.contains('wb-btn--ghost')).length, h1Visible: [...document.querySelectorAll('.shell-agents-tabs h1')].some((h) => h.getBoundingClientRect().width > 2) }; })()");
        assert(detail.badge && detail.gap < 60, suffix + ": the status badge sits next to the title " + JSON.stringify(detail));
        assert.equal(detail.primary, 1, suffix + ": one primary action in the workflow detail " + JSON.stringify(detail));
        assert.equal(detail.h1Visible, false, suffix + ": the page name is shown once, in the title bar");
        const row = ".wb-workflow-tasks > li:first-child";
        await js(`(() => { const row = document.querySelector(${JSON.stringify(row)}); (row.querySelector('summary, button') || row).click(); })()`);
        await until(() => js(`Boolean(document.querySelector(${JSON.stringify(row)} + ' [aria-expanded=true], ' + ${JSON.stringify(row)} + ' details[open]'))`), Boolean, suffix + ": the step row expands");
        await check("workflows-step-expanded-" + suffix);
        await js(clickText(".wb-workflow-panel .wb-workflow-primary", "."));
        await until(() => exists(".wb-workflow-dialog"), Boolean, suffix + ": the New workflow dialog");
        assert.equal(await js("document.querySelectorAll('.wb-workflow-dialog .wb-btn--primary').length >= 1"), true);
        await check("workflows-new-dialog-" + suffix, ".wb-workflow-dialog");
        await js(clickText(".wb-workflow-dialog button", "^" + t.cancel + "$"));
        await until(async () => !(await exists(".wb-workflow-dialog")), Boolean, "workflow dialog closed");
      }
      await goCode();
    }
  }

  // 4. Settings, Customize, About and Keyboard.
  for (const locale_ of ["en", "zh"]) {
    for (const tone of ["charcoal", "parchment"]) {
      await setLook(locale_, tone);
      const suffix = `${locale_}-${tone === "charcoal" ? "dark" : "light"}`;
      await openSettings("about");
      assert.match(await text(".wb-settings-column"), /v\d+\.\d+/, suffix + ": About shows the version");
      await check("settings-about-" + suffix, ".wb-settings");
      await openSettings("keyboard");
      await js("document.querySelector('.wb-shortcut-recorder[data-shortcut=\"command-center\"] button.wb-shortcut-chord').click()");
      await until(() => exists(".wb-shortcut-recorder[data-shortcut=\"command-center\"] .wb-shortcut-chord.is-recording"), Boolean, suffix + ": recording a shortcut");
      assert.equal(await js("document.activeElement?.classList.contains('is-recording')"), true, "the recording chord holds focus");
      assert.notEqual((await text(".wb-shortcut-recorder[data-shortcut=\"command-center\"] .wb-shortcut-chord.is-recording")).trim(), "", suffix + ": the recording chord says what to do");
      await check("settings-keyboard-recording-" + suffix, ".wb-settings");
      await press("Escape"); // leaves recording, then the next Escape closes Settings
      await until(async () => !(await exists(".wb-shortcut-chord.is-recording")), Boolean, "recording ends");
      await closeSettings();
    }
  }

  // Settings (General, Appearance) and Customize at 2560x1440 and in forced colors, in both languages.
  await setLook("en", "charcoal");
  await resize(2560, 1440);
  for (const locale_ of ["en", "zh"]) {
    await setLook(locale_, "charcoal");
    for (const pageId of ["general", "appearance"]) {
      await openSettings(pageId);
      const box = await js("(() => { const column = document.querySelector('.wb-settings-column').getBoundingClientRect(); const nav = document.querySelector('.wb-settings-nav').getBoundingClientRect();"
        + " return { column: Math.round(column.width), left: Math.round(column.left), right: Math.round(column.right), nav: Math.round(nav.width), width: innerWidth }; })()");
      report.audits[`settings-${pageId}-2560-${locale_}-box`] = box;
      assert(box.column <= 1200, `${pageId} 2560 ${locale_}: the reading column stays readable, not stretched across the window ` + JSON.stringify(box));
      await check(`settings-${pageId}-2560-${locale_}`, ".wb-settings");
    }
    await closeSettings();
    await openCustomize();
    const czBox = await js("(() => { const page = document.querySelector('.cz-page, .customize-page').getBoundingClientRect(); return { width: Math.round(page.width), left: Math.round(page.left), window: innerWidth }; })()");
    report.audits[`customize-2560-${locale_}-box`] = czBox;
    await check(`customize-2560-${locale_}`);
    await goCode();
  }
  await resize(1240, 780);

  // Forced colors: the system palette replaces ours; every page keeps readable text and a visible boundary on controls.
  web.debugger.attach("1.3");
  try {
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
    await delay(400);
    assert.equal(await js("matchMedia('(forced-colors: active)').matches"), true, "forced-colors emulation is active");
    for (const locale_ of ["en", "zh"]) {
      await setLook(locale_, "charcoal");
      for (const pageId of ["general", "appearance"]) {
        await openSettings(pageId);
        const controls = await js(`(() => [...document.querySelectorAll('.wb-settings-column button, .wb-settings-column select, .wb-settings-column input')]
          .filter((node) => node.getClientRects().length).slice(0, 40).map((node) => { const style = getComputedStyle(node);
            return { tag: node.tagName, border: style.borderTopWidth, outline: style.outlineStyle, type: node.type }; }))()`);
        assert(controls.length > 3, "controls found on " + pageId);
        await check(`settings-${pageId}-forced-colors-${locale_}`, ".wb-settings", { allowClip: false });
        const search = await js(`(() => { const probe = document.createElement('i'); probe.style.color = 'ButtonText'; document.body.append(probe); const text = getComputedStyle(probe).color; probe.style.color = 'GrayText'; const gray = getComputedStyle(probe).color; probe.remove(); const input = document.querySelector('.wb-settings-search input'); return input ? { text, gray, input: getComputedStyle(input).color, icon: getComputedStyle(document.querySelector('.wb-settings-search svg')).color, placeholder: getComputedStyle(input, '::placeholder').color } : null; })()`);
        if (search) assert(search.input === search.text && search.icon === search.text && search.placeholder === search.text && search.placeholder !== search.gray, 'forced colors: the settings search is button text, never the green disabled color ' + JSON.stringify(search));
      }
      await closeSettings();
      await openCustomize();
      // Plugin icon tiles keep a drawn edge when the system palette replaces ours.
      const forced = await js(`(() => ({
        tiles: [...document.querySelectorAll('.pl-icon')].filter((node) => node.getClientRects().length).map((node) => getComputedStyle(node).borderTopWidth),
      }))()`);
      assert(forced.tiles.every((width) => parseFloat(width) >= 1), "forced colors: plugin icon tiles keep an edge " + JSON.stringify(forced.tiles));
      // The sidebar rows wear the system palette: unselected rows are CanvasText, the selected one HighlightText.
      await delay(500); // colour transitions have settled
      const rows = await js(`(() => {
        const probe = (color) => { const node = document.createElement('span'); node.style.color = color; document.body.append(node); const value = getComputedStyle(node).color; node.remove(); return value; };
        const nav = [...document.querySelectorAll('#wb-navigation button')].filter((node) => node.getClientRects().length && node.textContent.trim());
        const selected = (node) => node.getAttribute('aria-current') === 'page' || node.getAttribute('aria-current') === 'true' || node.getAttribute('aria-pressed') === 'true' || node.classList.contains('active');
        return { canvasText: probe('CanvasText'), highlightText: probe('HighlightText'),
          idle: nav.filter((node) => !selected(node)).map((node) => [node.textContent.trim(), getComputedStyle(node).color]),
          current: nav.filter(selected).map((node) => [node.textContent.trim(), getComputedStyle(node).color]) };
      })()`);
      assert(rows.idle.length >= 3, "forced colors: the sidebar has unselected rows " + JSON.stringify(rows));
      assert(rows.idle.every(([, color]) => color === rows.canvasText), "forced colors: unselected sidebar rows are CanvasText " + JSON.stringify(rows));
      assert(rows.current.every(([, color]) => color === rows.highlightText), "forced colors: the selected sidebar row is HighlightText " + JSON.stringify(rows));
      await check(`customize-forced-colors-${locale_}`);
      await goCode();
    }
  } finally {
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] }).catch(() => undefined);
    web.debugger.detach();
  }

  // 5. Every inspector pane listed under "More panels".
  const openLauncher = async () => {
    const inspectorOpen = await js("Boolean(document.querySelector('#wb-inspector:not([hidden]) .wb-inspector-launcher'))");
    if (!inspectorOpen) {
      await js("document.querySelector('.shell-titlebar-actions button[aria-pressed=false]:not([aria-haspopup])')?.click()");
      await until(() => exists("#wb-inspector:not([hidden]) .wb-inspector-launcher"), Boolean, "inspector opens");
    }
    await js("document.querySelector('.wb-inspector-launcher').click()");
    await until(() => exists(".shell-launcher-menu [data-menu-item]"), Boolean, "launcher opens");
  };
  for (const locale_ of ["en", "zh"]) {
    await setLook(locale_, "charcoal");
    await goCode();
    await js(clickText(".wb-session-open", "Review the")).catch(() => {});
    await openLauncher();
    await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]')?.click()");
    await until(() => js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]')?.getAttribute('aria-expanded') === 'true'"), Boolean, "More panels expands");
    const entries = await js("[...document.querySelectorAll('.shell-launcher-menu [data-menu-item]')].map((node) => ({ id: node.dataset.menuItem, label: node.textContent.trim() })).filter((node) => node.id !== 'more-panels' && node.id !== 'dock-side')");
    const primary = ["changes", "files", "terminal", "browser", "details", "side-chat"];
    const more = entries.filter((entry) => !primary.includes(entry.id));
    report.panes.push({ locale: locale_, more: more.map((entry) => entry.id + ":" + entry.label) });
    assert(more.length >= 3, "More panels lists panes: " + JSON.stringify(entries));
    await press("Escape");
    for (const entry of more) {
      await openLauncher();
      await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"more-panels\"]')?.click()");
      await until(() => exists(`.shell-launcher-menu [data-menu-item="${entry.id}"]`), Boolean, "entry " + entry.id);
      await js(`document.querySelector('.shell-launcher-menu [data-menu-item="${entry.id}"]').click()`);
      // Rules, Skills, MCP and Commands live in Customize: the launcher opens that page rather than an inspector tab.
      await delay(600);
      if (await customizeOpen()) {
        report.panes.push({ locale: locale_, [entry.id]: "opens Customize" });
        const tab = { rules: /Instructions|规则/, skills: /Skills|技能/, mcp: /MCP/, commands: /Commands|命令/ }[entry.id];
        if (tab) {
          assert.match(await text(".cz-tabs"), tab, entry.id + ": Customize has the tab for it");
          assert.match(await js("document.querySelector('.cz-tabs [aria-selected=true]')?.textContent ?? ''"), tab, entry.id + ": and it is the selected one");
        }
        // Customize draws disclosures with the kit chevron (never the OS triangle), tidy segmented tracks and bordered fields.
        const page = await js(`(() => {
          const visible = (node) => node.getClientRects().length > 0;
          const root = document.querySelector('.cz-page');
          const own = (selector) => [...root.querySelectorAll(selector)].filter(visible);
          return {
            triangles: own('summary').filter((node) => !node.querySelector('svg')).map((node) => getComputedStyle(node).listStyleType + '/' + getComputedStyle(node, '::before').content),
            pills: own('.wb-segmented').map((track) => { const t = track.getBoundingClientRect(); return [...track.children].every((child) => child.getBoundingClientRect().height >= t.height - 6) || 'thin pill in ' + track.className; }),
            fields: own('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range])').map((node) => parseFloat(getComputedStyle(node).borderTopWidth) >= 1 || 'borderless ' + (node.name || node.type)),
          };
        })()`);
        assert(page.triangles.every((value) => value.startsWith("none/") && !value.endsWith("/none") && !value.endsWith("/normal")), entry.id + ": Customize disclosures use the kit chevron " + JSON.stringify(page.triangles));
        assert(page.pills.every((value) => value === true), entry.id + ": the selected segment fills its track " + JSON.stringify(page.pills));
        assert(page.fields.every((value) => value === true), entry.id + ": every text field has an edge " + JSON.stringify(page.fields));
        await check(`pane-${entry.id}-in-customize-${locale_}`);
        if (entry.id === "skills") {
          // Round 10a: the ticked checkbox is the product accent at the kit size, in this language too. Tick it, look, and put it back.
          const box = "document.querySelector('.wb-skill-policy input[type=checkbox]')";
          const look = () => js(`(() => { const box = ${box}; const style = getComputedStyle(box); const r = box.getBoundingClientRect();
            return { checked: box.checked, width: Math.round(r.width), height: Math.round(r.height), accent: style.accentColor, token: getComputedStyle(document.documentElement).getPropertyValue('--wb-accent').trim() }; })()`);
          const before = await look();
          assert.equal(before.checked, false);
          await js(`${box}.click()`);
          await until(look, (value) => value.checked, "skill source checkbox ticks");
          const ticked = await look();
          assert.equal(ticked.width, 16); assert.equal(ticked.height, 16);
          assert.notEqual(ticked.accent, "auto", `the ticked skill checkbox uses the accent (${locale_}) ${JSON.stringify(ticked)}`);
          await check(`skill-checkbox-checked-${locale_}`, ".cz-page");
          await js(`${box}.click()`);
          await until(look, (value) => !value.checked, "skill source checkbox unticks");
        }
        await goCode();
        await js(clickText(".wb-session-open", "Review the")).catch(() => {});
        continue;
      }
      // Web tools are a Settings page, not a pane.
      if (await settingsOpen()) {
        report.panes.push({ locale: locale_, [entry.id]: "opens Settings" });
        // A7-P2-7: the permission-rule form sits below the fold; bring it on screen so the shot proves the Effect select is a field, not an accent bar.
        if (await exists(".wb-permission-rule-form")) {
          await js("document.querySelector('.wb-permission-rule-form').scrollIntoView({ block: 'center' })");
          await delay(200);
          const ruleForm = await js(`(() => { const form = document.querySelector('.wb-permission-rule-form'); const trigger = form.querySelector('.wb-select'); const input = form.querySelector('input'); const submit = form.querySelector('button[type=submit]');
            const r = form.getBoundingClientRect(); return { trigger: getComputedStyle(trigger).backgroundColor, input: getComputedStyle(input).backgroundColor, submit: getComputedStyle(submit).backgroundColor,
              height: trigger.getBoundingClientRect().height, inView: r.top >= 0 && r.bottom <= innerHeight }; })()`);
          assert.equal(ruleForm.trigger, ruleForm.input, `${locale_}: the Effect select looks like the rule field, not an accent bar ${JSON.stringify(ruleForm)}`);
          assert.notEqual(ruleForm.trigger, ruleForm.submit, `${locale_}: only the Add button wears the accent`);
          assert(ruleForm.inView && ruleForm.height <= 40, `${locale_}: the rule form is on screen and the select is field height ${JSON.stringify(ruleForm)}`);
        }
        await check(`pane-${entry.id}-in-settings-${locale_}`, ".wb-settings");
        await closeSettings();
        await js(clickText(".wb-session-open", "Review the")).catch(() => {});
        continue;
      }
      await until(() => js("Boolean(document.querySelector('.wb-inspector-tabs [role=tab][aria-selected=true]'))"), Boolean, "pane " + entry.id + " is selected");
      await delay(500);
      const label = await js("document.querySelector('.wb-inspector-tabs [role=tab][aria-selected=true]')?.textContent.trim()");
      // Code review opens the Changes pane in review mode; every other entry opens a tab of its own name.
      if (entry.id !== "code-review") assert.equal(label, entry.label, entry.id + ": the selected tab is the one chosen");
      assert.equal(await js("(() => { const inspector = document.querySelector('#wb-inspector').getBoundingClientRect(); return inspector.right <= innerWidth + 1 && inspector.width > 200; })()"), true, entry.id + ": the pane fits the window");
      // Native controls wear the kit: no OS select chrome, no resize grip, no native disclosure triangle, and a pane's
      // "needs a worktree" notes are quiet meta text, never the amber of a warning.
      const native = await js(`(() => {
        const visible = (node) => node.getClientRects().length > 0;
        const root = document.querySelector('#wb-inspector');
        const own = (selector) => [...root.querySelectorAll(selector)].filter(visible);
        return {
          selects: own('select').length,
          kitSelects: own('.wb-select').map((node) => { const r = node.getBoundingClientRect(); const box = root.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.height >= 24 && node.getAttribute('aria-label') ? true : (node.getAttribute('aria-label') || '?') + ' ' + [r.left, r.right, r.height].map(Math.round); }),
          grips: own('textarea').map((node) => getComputedStyle(node).resize),
          triangles: own('summary').filter((node) => !node.querySelector('svg')).map((node) => getComputedStyle(node).listStyleType + '/' + getComputedStyle(node, '::-webkit-details-marker').display),
          amberWorktree: own('[data-tone="wait"]').map((node) => node.textContent.trim()).filter((value) => /worktree|工作树/i.test(value)),
          segments: own('nav.wb-segmented').map((nav) => { const track = nav.getBoundingClientRect();
            const fits = [...nav.children].every((child) => { const r = child.getBoundingClientRect(); return r.left >= track.left - 1 && r.right <= track.right + 1 && r.top >= track.top - 1 && r.bottom <= track.bottom + 1; });
            return fits || JSON.stringify({ track: [track.left, track.top, track.right, track.bottom].map(Math.round), kids: [...nav.children].map((child) => { const r = child.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }) }); }),
          fields: own('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), textarea').map((node) => parseFloat(getComputedStyle(node).borderTopWidth) >= 1 || 'borderless ' + (node.getAttribute('aria-label') || node.name || node.type)),
          pills: own('.wb-segmented').map((track) => { const t = track.getBoundingClientRect(); return [...track.children].every((child) => child.getBoundingClientRect().height >= t.height - 6) || 'thin pill in ' + track.className; }),
          emptyGap: (() => { const head = root.querySelector('.wb-artifact-panel .wb-review-toolbar'); const empty = root.querySelector('.wb-artifact-panel > .wb-empty'); return head && empty ? Math.round(empty.getBoundingClientRect().top - head.getBoundingClientRect().bottom) : -1; })(),
          strip: (${tabStripAudit.toString()})('#wb-inspector'),
        };
      })()`);
      assert.equal(native.selects, 0, entry.id + ": no native select in a pane, they are the kit select");
      assert(native.kitSelects.every((value) => value === true), entry.id + ": every kit select is named and inside the pane " + JSON.stringify(native.kitSelects));
      assert(native.grips.every((value) => value === "none"), entry.id + ": no textarea resize grip");
      assert(native.triangles.every((value) => value.startsWith("none/")), entry.id + ": no native disclosure triangle " + JSON.stringify(native.triangles));
      assert.deepEqual(native.amberWorktree, [], entry.id + ": not being in a worktree is not a warning");
      assert(native.segments.every((value) => value === true), entry.id + ": every segment sits inside its track " + JSON.stringify(native.segments));
      assert(native.fields.every((value) => value === true), entry.id + ": every text field in the pane has the same edge as its selects " + JSON.stringify(native.fields));
      assert(native.pills.every((value) => value === true), entry.id + ": the selected segment fills its track " + JSON.stringify(native.pills));
      if (entry.id === "artifacts") assert(native.emptyGap >= 0 && native.emptyGap < 60, "artifacts: the empty line sits right under the heading (" + native.emptyGap + " px)");
      // Round 9a: opening a pane never leaves a tab half cut. Tabs that do not fit wait in the More tabs menu.
      assertTabStrip(assert, native.strip, locale_, `pane ${entry.id} (${locale_})`);
      report.audits[`tab-strip-open-${entry.id}-${locale_}`] = native.strip;
      await check(`pane-${entry.id}-${locale_}`, "#wb-inspector");
    }
    // Round 10a: the side chat card shows exactly one focus frame (the card's own edge), in both languages.
    {
      await goCode();
      await js(clickText(".wb-session-open", "Review the")).catch(() => {});
      await openLauncher();
      await until(() => exists('.shell-launcher-menu [data-menu-item="side-chat"]'), Boolean, "side chat entry");
      await js("document.querySelector('.shell-launcher-menu [data-menu-item=\"side-chat\"]').click()");
      await until(() => exists(".wb-sidechat-composer textarea"), Boolean, "side chat opens");
      await delay(500);
      const frame = () => js(`(() => { const field = document.querySelector('.wb-sidechat-composer textarea'); const card = field.closest('.wb-sidechat-composer');
        const cs = getComputedStyle(card); const fs = getComputedStyle(field);
        return { focused: document.activeElement === field, fieldOutline: fs.outlineStyle, fieldShadow: fs.boxShadow, fieldBorder: fs.borderTopWidth, cardBorder: cs.borderTopColor, cardShadow: cs.boxShadow, cardOutline: cs.outlineStyle }; })()`);
      await js("document.querySelector('.wb-sidechat-composer textarea').blur()");
      await delay(250);
      const resting = await frame();
      await js("document.querySelector('.wb-sidechat-composer textarea').focus()");
      await delay(300);
      const focused = await frame();
      report.audits["side-chat-focus-" + locale_] = { resting, focused };
      await check("side-chat-focus-" + locale_, "#wb-inspector", { allowLeak: true });
      assert.equal(focused.focused, true);
      assert.equal(focused.fieldOutline, "none", "side chat field draws no frame of its own");
      assert.equal(focused.fieldShadow, "none");
      assert.equal(focused.fieldBorder, "0px", JSON.stringify(focused));
      assert.notEqual(focused.cardBorder + focused.cardShadow + focused.cardOutline, resting.cardBorder + resting.cardShadow + resting.cardOutline, "the card's edge changes when the field has focus");
      await js("document.querySelector('#wb-inspector [data-dock-tab=\"side-chat\"]')?.focus()");
      await press("Delete");
      await delay(300);
    }
    // The tab strip never shows a half-cut tab, at 1024, 1280, 1440 and 2200 px; what does not fit is in the More tabs menu.
    const strip = () => js(`(${tabStripAudit.toString()})('#wb-inspector')`);
    const baseWidth = await js("innerWidth");
    for (const width of [1024, 1280, 1440, 2200]) {
      await resize(width, 900);
      await delay(300);
      const audit = await strip();
      assertTabStrip(assert, audit, locale_, `tab strip ${locale_} ${width}px`);
      report.audits[`tab-strip-${locale_}-${width}`] = audit;
      await check(`pane-tab-strip-${locale_}-${width}`, "#wb-inspector", { allowLeak: true }); // a pane may show the English fixture transcript
      if (width === 1024) {
        // The More tabs menu lists exactly the tabs that wait, and choosing one opens it whole, with focus on it.
        assert(audit.waiting.length > 0, `tab strip ${locale_} 1024px: the narrow inspector needs the More tabs menu ${JSON.stringify(audit)}`);
        await js("document.querySelector('#wb-inspector .wb-dock-overflow').click()");
        await until(() => js("Boolean(document.querySelector('#wb-inspector .wb-dock-tab-list'))"), Boolean, "the More tabs menu opens");
        const listed = await js("[...document.querySelectorAll('#wb-inspector .wb-dock-tab-list [role=menuitem]')].map((node) => node.textContent.trim())");
        assert.deepEqual(listed, audit.waiting, `the menu lists the tabs that are not shown (${locale_})`);
        await check(`pane-tab-strip-menu-${locale_}`, "#wb-inspector", { allowLeak: true });
        // B9-03: widening the window until every tab fits closes the menu for good; narrowing again must not reopen it by itself.
        await resize(2200, 900);
        await delay(400);
        if ((await strip()).waiting.length === 0) {
          assert.equal(await js("document.querySelector('#wb-inspector .wb-dock-tab-list')"), null, "the menu is gone when every tab fits");
          await resize(1024, 900);
          await delay(500);
          assert.equal(await js("document.querySelector('#wb-inspector .wb-dock-tab-list')"), null, `the More tabs menu does not reopen by itself (${locale_})`);
          await js("document.querySelector('#wb-inspector .wb-dock-overflow').click()");
          await until(() => js("Boolean(document.querySelector('#wb-inspector .wb-dock-tab-list'))"), Boolean, "the More tabs menu opens again");
        }
        // Take the label in the same step as the click: the list may still change while a layout settles.
        const chosen = await js("(() => { const item = document.querySelector('#wb-inspector .wb-dock-tab-list [role=menuitem]:last-child'); const label = item.textContent.trim(); item.click(); return label; })()");
        await delay(400);
        const picked = await strip();
        assertTabStrip(assert, picked, locale_, `tab strip ${locale_} after choosing from the menu`);
        assert.equal(await js("document.querySelector('#wb-inspector .wb-dock-tab-list')"), null, "the menu closes after a choice");
        assert(picked.shown.includes(chosen), `the chosen tab (${chosen}) is now shown ${JSON.stringify(picked)}`);
        assert.equal(await js("document.activeElement?.getAttribute('role') + ':' + document.activeElement?.textContent.trim()"), "tab:" + chosen, "focus follows to the chosen tab");
        await check(`pane-tab-strip-picked-${locale_}`, "#wb-inspector", { allowLeak: true });
        // Keyboard along the strip: End and Home reach the last and first tab even when it waits in the menu.
        for (const [key, which] of [["End", "last"], ["Home", "first"]]) {
          await js("document.querySelector('#wb-inspector .wb-dock-tabs [role=tab][aria-selected=true]').focus()");
          await press(key);
          await delay(400);
          const moved = await strip();
          assertTabStrip(assert, moved, locale_, `tab strip ${locale_} after ${key}`);
          const names = await js("[...document.querySelectorAll('#wb-inspector .wb-dock-tabs [role=tab]')].map((node) => node.textContent.trim())");
          const wanted = which === "last" ? names.at(-1) : names[0];
          assert.equal(await js("document.activeElement?.getAttribute('role') + ':' + document.activeElement?.textContent.trim()"), "tab:" + wanted, `${key} focuses the ${which} tab`);
          assert.equal(await js("document.querySelector('#wb-inspector .wb-dock-tabs [role=tab][aria-selected=true]').textContent.trim()"), wanted, `${key} opens the ${which} tab`);
        }
        // Round 10a (B9 not-proven items), tried with trusted mouse and key input at 1024 px where tabs wait in the menu.
        const tabIds = () => js("[...document.querySelectorAll('#wb-inspector .wb-dock-tabs [role=tab]')].map((node) => node.dataset.dockTab)");
        const mouse = (type, x, y, extra = {}) => web.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1, ...extra });
        {
          await js("document.querySelector('#wb-inspector .wb-dock-tabs [role=tab]').click()");
          await delay(400);
          const before = await tabIds();
          const first = await js("(() => { const tab = document.querySelector('#wb-inspector .wb-dock-tabs .wb-dock-tab:not([data-overflow]) [role=tab]'); const r = tab.getBoundingClientRect(); return { id: tab.dataset.dockTab, x: r.x + Math.min(r.width / 2, 14), y: r.y + r.height / 2 }; })()");
          const more = await js("(() => { const r = document.querySelector('#wb-inspector .wb-dock-overflow').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
          // Drop the first tab over the More tabs button: it must land at the end of the strip, after the tabs waiting in the menu.
          mouse("mouseMove", first.x, first.y);
          mouse("mouseDown", first.x, first.y);
          for (let step = 1; step <= 14; step++) { mouse("mouseMove", first.x + (more.x - first.x) * step / 14, first.y + (more.y - first.y) * step / 14, { modifiers: ["leftButtonDown"] }); await delay(18); }
          await delay(60);
          await js("1");
          report.screens[`tab-drop-over-more-${locale_}`] = path.basename(await shot(`tab-drop-over-more-${locale_}`));
          mouse("mouseUp", more.x, more.y);
          await delay(500);
          const after = await tabIds();
          report.audits[`tab-drop-over-more-${locale_}`] = { before, after, dropped: first.id };
          assert.equal(after.at(-1), first.id, `a tab dropped over the More tabs button lands at the end (${locale_}) ${JSON.stringify({ before, after })}`);
          assert.deepEqual(after.filter((id) => id !== first.id), before.filter((id) => id !== first.id), "the other tabs keep their order");
          assertTabStrip(assert, await strip(), locale_, `tab strip ${locale_} after a drop over More tabs`);
          // Delete the last shown tab, which is not the current one, while the next tab waits in the menu: focus stays in the strip.
          await js("document.querySelector('#wb-inspector .wb-dock-tabs [role=tab]').click()");
          await delay(400);
          const edge = await js("(() => { const shown = [...document.querySelectorAll('#wb-inspector .wb-dock-tabs .wb-dock-tab:not([data-overflow]) [role=tab]')]; const tab = shown.at(-1); const waiting = document.querySelectorAll('#wb-inspector .wb-dock-tabs [data-overflow]').length; tab.focus(); return { id: tab.dataset.dockTab, current: tab.getAttribute('aria-selected') === 'true', waiting, shown: shown.length }; })()");
          assert(edge.waiting > 0 && !edge.current, `the last shown tab has a hidden neighbour and is not the current one ${JSON.stringify(edge)}`);
          await press("Delete");
          await delay(500);
          const focus = await js("(() => { const a = document.activeElement; return { role: a?.getAttribute('role'), id: a?.dataset?.dockTab, inRail: Boolean(a?.closest('#wb-inspector .wb-dock-tabs')), visible: Boolean(a && !a.closest('[data-overflow]') && a.getClientRects().length), tag: a?.tagName }; })()");
          report.audits[`tab-delete-next-to-hidden-${locale_}`] = { closed: edge, focus };
          assert(!(await tabIds()).includes(edge.id), "the tab was closed");
          assert(focus.role === "tab" && focus.inRail && focus.visible, `focus stays on a shown tab after deleting the tab next to a hidden one (${locale_}) ${JSON.stringify(focus)}`);
          assertTabStrip(assert, await strip(), locale_, `tab strip ${locale_} after Delete`);
          await js(shellUi.openPanes([edge.id]));
          await delay(300);
        }
      }
    }
    await resize(baseWidth, 900);
  }
  assert.equal(report.providerRequests, 0, "no provider request");
  assert.deepEqual(report.forbiddenNativeWrites, []);
})().catch((error) => { failed = error; report.failure = String(error?.stack || error); console.error(error); })
  .finally(() => harness.finish(() => console.log(JSON.stringify({ ok: !failed, root: harness.root, screens: Object.keys(report.screens).length }))));
