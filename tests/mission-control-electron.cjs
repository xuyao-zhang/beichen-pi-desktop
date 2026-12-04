"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for Mission Control. Real Electron, real Pi RPC
// workers in real Git worktrees, and a loopback scripted provider that counts
// every request. Run twice: first without flags, then with --missions-reopen
// against the same BEICHEN_MISSIONS_QA root.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_MISSIONS_QA);
assert.match(path.basename(root), /^beichen-missions-qa-/);
const reopening = process.argv.includes("--missions-reopen");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
const AGENTS_MARKER = "AGENTS-QA-RULE-5e21";
const report = { phase: reopening ? "reopen" : "exercise", startedAt: new Date().toISOString(), loopbackRequests: 0, realProviderRequests: 0,
  mainSessionRequests: 0, screenshots: [] };
const phaseFile = path.join(root, reopening ? "report-reopen.json" : "report.json");
assert(reopening ? fs.existsSync(path.join(root, "report.json")) : fs.readdirSync(root).length === 0, "Use an empty QA root for the first phase");

const git = (cwd, ...args) => children.execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } }).trimEnd();

for (const directory of [profile, project, agent, sessionData, path.join(root, "home"), path.join(root, "appdata")]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; window.setBounds({ x: 0, y: 0, width: 1440, height: 920 }); });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;

const PATCH = "*** Begin Patch\n*** Add File: src/feature.txt\n+executor change\n*** End Patch";
const scripts = {
  "deck-plan": ({ turn }) => [
    { delay: 1800, tool: { name: "apply_patch", arguments: { patch: PATCH.replace("src/feature.txt", "planner-wrote.txt") } } },
    { delay: 1800, tool: { name: "read", arguments: { path: "AGENTS.md" } } },
    { delay: 1500, tool: { name: "publish_artifact", arguments: { kind: "plan", title: "Deck blueprint", content: {
      overview: "Modules, impact and verification for the deck fixture.",
      sections: [
        { id: "core", title: "Core module", body: "Adjust the core module.", files: [{ path: "src/app.ts" }], verification: ["Run the unit tests"], dependsOn: [] },
        { id: "docs", title: "Documentation", body: "Describe the change.", files: [{ path: "AGENTS.md" }], verification: ["Read the rendered notes"], dependsOn: ["core"] },
      ],
    } } } },
    { delay: 300, text: "The plan is published." },
  ][Math.min(turn, 3)],
  "deck-exec": ({ turn }) => [
    { delay: 1800, tool: { name: "ls", arguments: { path: "." } } },
    { delay: 2400, tool: { name: "apply_patch", arguments: { patch: PATCH } } },
    { delay: 300, text: "Applied the change." },
  ][Math.min(turn, 2)],
  decision: ({ turn, lastToolResult }) => turn === 0
    ? { delay: 500, tool: { name: "request_decision", arguments: { question: "Which scope should the review keep?", options: ["Keep scope", "Expand scope"] } } }
    : { delay: 300, text: "Continuing with " + (lastToolResult ?? "no decision") },
  "hold-exec": ({ turn, variant }) => [
    { delay: 1600, tool: { name: "ls", arguments: { path: "." } } },
    { delay: 1300, tool: { name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Add File: src/shared.txt\n+written by " + variant + "\n*** End Patch" } } },
    { delay: 500, text: "Wrote the isolated change." },
  ][Math.min(turn, 2)],
  hold: ({ turn }) => [
    { delay: 1600, tool: { name: "ls", arguments: { path: "." } } },
    { delay: 1300, tool: { name: "read", arguments: { path: "src/app.ts" } } },
    { delay: 500, text: "Inspection complete." },
  ][Math.min(turn, 2)],
};

function seedProject() {
  git(root, "init", "-b", "main", project);
  git(project, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(project, "src"));
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# Rules\n" + AGENTS_MARKER + ": edit only files under src/.\n");
  fs.writeFileSync(path.join(project, "src", "app.ts"), "export const ready = true;\n");
  git(project, "add", "--", ".");
  git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "planner-model", thinkingLevel: "high", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "planner-model",
    defaultThinkingLevel: "high", retry: { enabled: false } }));
}

function writeModels(url) {
  const models = ["planner-model", "executor-model"].map((id) => ({ id, name: id, reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: url, api: "openai-completions",
    apiKey: "loopback-fixture", models } } }));
}

async function until(read, accepts, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(40);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 2000));
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function missionDb() {
  return new DatabaseSync(path.join(profile, "workbench", "missions.sqlite"), { readOnly: true });
}

function nativeEvents(missionId) {
  const db = missionDb();
  try {
    return db.prepare(`SELECT e.seq, e.at, e.kind, e.state, e.data_json, t.id AS task_id, t.task_key FROM events e JOIN tasks t ON t.id=e.task_id
      WHERE t.mission_id=? ORDER BY e.seq`).all(missionId).map((row) => ({ ...row, data: row.data_json ? JSON.parse(row.data_json) : undefined }));
  } finally { db.close(); }
}

function peakConcurrency(events) {
  const points = [];
  for (const event of events) {
    if (event.kind === "started") points.push([event.at, 1]);
    if (["completed", "failed", "cancelled", "interrupted"].includes(event.kind)) points.push([event.at, -1]);
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let peak = 0;
  for (const [, change] of points) { current += change; peak = Math.max(peak, current); }
  return peak;
}

let provider;
void (async () => {
  if (!reopening) seedProject();
  provider = await startScriptedProvider({ scripts, defaultScript: "hold" });
  writeModels(provider.url);
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "Workbench window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const click = (selector, label, timeout) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && (text === null || item.textContent.trim() === text));
    element?.click();
    return Boolean(element);
  }, selector, label ?? null), Boolean, "click " + selector + " " + label, timeout);
  const setValue = (selector, value) => until(() => evaluate((query, text) => {
    const element = document.querySelector(query);
    if (!element || element.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, text);
    element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    return element.value === text;
  }, selector, value), Boolean, "set " + selector);
  // A kit select is a button that opens the one menu: click it, then the option's menu row.
  const pick = async (buttonSelector, optionId) => {
    await click(buttonSelector);
    await click("[data-menu-item='option:" + optionId + "']");
  };
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await window.webContents.capturePage();
    await delay(120);
    fs.writeFileSync(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(path.join(root, name));
  };
  const shortcut = async () => {
    window.webContents.focus();
    for (const type of ["keyDown", "keyUp"]) window.webContents.sendInputEvent({ type, keyCode: "L", modifiers: ["control", "shift"] });
  };
  // Round 4: Mission Control is the Missions tab of the Agents page.
  const view = () => js(shellUi.currentView()).then((value) => value === "mission" ? "Mission Control" : value === "code" ? "Code" : value);
  const state = () => js("window.beichen.command({type:'get_state'})");

  await until(() => js("typeof window.beichen?.missionControl?.inbox === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  report.gpuCompositing = app.getGPUFeatureStatus().gpu_compositing;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  const main = await until(state, (value) => Boolean(value?.sessionId), "main Pi session");
  report.mainSession = { id: main.sessionId, model: main.model?.id };

  if (!reopening) {
    // O04: keep a Code draft, then enter Mission Control by keyboard.
    await setValue("main.wb-conversation textarea", "Draft kept across Mission Control");
    await shortcut();
    let enteredBy = "Ctrl+Shift+L";
    try { await until(view, (value) => value === "Mission Control", "keyboard switch", 3000); }
    catch { enteredBy = "view switch"; await js(shellUi.openView("Mission Control")); await until(view, (value) => value === "Mission Control", "switch"); }
    report.switch = { enteredBy };
    // Round 4: "Needs you" in the sidebar is the only inbox; the Agents page has none, and its worker list is one menu choice away.
    assert.equal(await js("document.querySelector('.wb-mission-inbox')"), null, "no inbox on the Agents page");
    assert.equal(await js("/Decision inbox|Command deck|Scheduler/.test(document.querySelector('.wb-mission-shell')?.innerText ?? '')"), false, "no inbox, command deck or scheduler chip");
    const choose = async (item) => { await click(".wb-mission-more"); await click(`[data-menu-item="${item}"]`); };
    await capture("agents-empty.png");
    const header = await js("({ primary: [...document.querySelectorAll('.wb-mission-shell .wb-mission-new')].map((node) => node.textContent.trim()), summary: document.querySelector('.wb-mission-deck-summary').innerText.trim(), tabsGap: Math.round(document.querySelector('.wb-mission-deck-header').getBoundingClientRect().top - document.querySelector('.shell-agents-tabs .wb-tabs').getBoundingClientRect().bottom) })");
    assert.deepEqual(header.primary, ["New mission"], "New mission is the one primary header button");
    assert.equal(header.summary, "", "counters appear only when they are not zero");
    assert.equal(await js("document.querySelectorAll('.wb-mission-shell .wb-mission-more').length"), 0, "no lone more button over an empty Agents page");
    assert.equal(await js("getComputedStyle(document.querySelector('.shell-agents-tabs > p')).position + '/' + getComputedStyle(document.querySelector('.shell-agents-tabs .wb-tabs')).position"), "static/sticky", "only the tab strip stays sticky, not the title and description");
    assert(header.tabsGap < 48, "no large gap under the tabs (" + header.tabsGap + " px)");
    // The empty state: an icon, one title, one sentence and the primary action, centred.
    const empty = await js("(() => { const node = document.querySelector('.wb-mission-shell .wb-mission-empty'); if (!node) return null; const box = node.getBoundingClientRect(); const host = document.querySelector('.wb-mission-shell').getBoundingClientRect(); return { title: node.querySelector('h2')?.textContent, sentences: node.querySelectorAll('p').length, button: node.querySelector('.wb-mission-new')?.textContent.trim(), centre: Math.round(box.left + box.width / 2 - (host.left + host.width / 2)), buttonCentre: Math.round(node.querySelector('.wb-mission-new').getBoundingClientRect().left + node.querySelector('.wb-mission-new').getBoundingClientRect().width / 2 - (box.left + box.width / 2)) }; })()");
    assert.equal(empty?.sentences, 1, "the empty state has one sentence");
    assert.equal(empty.button, "New mission");
    assert(Math.abs(empty.centre) <= 2, "the empty state is centred (" + empty.centre + " px off)");
    assert(Math.abs(empty.buttonCentre) <= 2, "the primary action is centred under the sentence (" + empty.buttonCentre + " px off)");
    assert.equal(await js("document.querySelectorAll('.wb-mission-shell .wb-empty').length"), 0, "no plain sentence next to the empty state");
    report.agentsHeader = { ...header, empty };
    // The same page and the New mission dialog, written natively in Chinese.
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-shell .wb-mission-empty .wb-mission-new')?.textContent.trim()"), (text) => text === "新建任务", "empty state in Chinese");
    assert.doesNotMatch(await js("document.querySelector('.wb-mission-shell .wb-mission-empty').innerText"), /[A-Za-z]{3,}/, "the Chinese empty state has no English words");
    await capture("agents-empty-zh.png");
    await click(".wb-mission-new");
    await until(() => js("Boolean(document.querySelector('.wb-mission-draft [data-field=mission-title]'))"), Boolean, "New mission dialog (zh)");
    assert.doesNotMatch(await js("document.querySelector('.wb-mission-draft').innerText"), /[A-Za-z]{3,}/, "the Chinese dialog has no English words");
    await delay(300);
    assert.equal(await js("document.activeElement?.dataset.field"), "mission-title", "the dialog opens on its first field, not on the close button");
    await capture("mission-draft-zh.png");
    await click(".wb-mission-draft .wb-form-header .wb-icon-btn");
    await until(() => js("!document.querySelector('.wb-mission-draft')"), Boolean, "dialog closed by its close button");
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-shell .wb-mission-empty .wb-mission-new')?.textContent.trim()"), (text) => text === "New mission", "back to English");

    // Create a three-task mission in the real draft form with per-role models.
    await click(".wb-mission-new");
    await setValue(".wb-mission-draft [data-field=mission-title]", "Deck of three");
    // The dialog is on the kit: no native select, no fieldset legend in accent, no resize grip, no focus halo.
    const kit = await js("(() => { const dialog = document.querySelector('.wb-mission-draft'); const legend = dialog.querySelector('legend'); const area = dialog.querySelector('textarea'); const field = dialog.querySelector('[data-field=mission-title]'); field.focus(); return { selects: dialog.querySelectorAll('select').length, legendColor: getComputedStyle(legend).color, textColor: getComputedStyle(dialog).color, resize: getComputedStyle(area).resize, halo: getComputedStyle(field).boxShadow, close: Boolean(dialog.querySelector('.wb-form-header .wb-icon-btn')), footer: [...dialog.querySelectorAll('.wb-form-footer button')].map((node) => node.textContent.trim()) }; })()");
    assert.equal(kit.selects, 0, "no native select in the New mission dialog");
    assert.equal(kit.legendColor, kit.textColor, "legends are text colour, not accent");
    assert.equal(kit.resize, "none", "no resize grip");
    assert.equal(kit.halo, "none", "no focus halo on inputs");
    assert.equal(kit.close, true, "a close button in the header");
    assert.deepEqual(kit.footer, ["Cancel", "Create mission"]);
    report.draftKit = kit;
    const tasks = [
      { key: "task-1", title: "Plan the change", role: "planner", text: "[[script:deck-plan]] Plan the change and publish a blueprint.", checkout: "plan", model: "planner-model", thinking: "high" },
      { key: "task-2", title: "Apply the change", role: "executor", text: "[[script:deck-exec]] Apply the change under src/.", checkout: "build", model: "executor-model", thinking: "low" },
      { key: "task-3", title: "Review scope", role: "reviewer", text: "[[script:decision]] Confirm the review scope with the owner.", checkout: "review", model: "executor-model", thinking: "medium" },
    ];
    for (const [index, task] of tasks.entries()) {
      if (index) await click(".wb-mission-draft button", "Add a task");
      const field = `.wb-mission-draft fieldset[data-task-key="${task.key}"]`;
      await setValue(field + " [data-field=title]", task.title);
      await pick(field + " [data-field=role]", task.role);
      await setValue(field + " [data-field=text]", task.text);
      await pick(field + " [data-field=model]", JSON.stringify(["fixture", task.model]));
      await pick(field + " [data-field=thinking]", task.thinking);
      // The worktree name lives under Advanced.
      await evaluate((query) => { document.querySelector(query + " details.wb-disclosure").open = true; }, field);
      await setValue(field + " [data-field=checkout]", task.checkout);
    }
    // The footer is a hard edge with a short fade above it, drawn from the footer itself (so it must be positioned), above a 1 px rule.
    const footer = await js("(() => { const node = document.querySelector('.wb-mission-draft .wb-form-footer'); const fade = getComputedStyle(node, '::before'); let body = node.parentElement; while (body && body.scrollHeight <= body.clientHeight + 1) body = body.parentElement; const a = node.getBoundingClientRect(); const buttons = [...node.querySelectorAll('button')]; return { position: getComputedStyle(node).position, rule: getComputedStyle(node).borderTopWidth, fadeHeight: fade.height, fadeBottom: fade.bottom, content: fade.content, scrolls: Boolean(body) && body.contains(node), hit: buttons.every((button) => { const r = button.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === button; }) }; })()");
    assert.notEqual(footer.position, "static", "the footer is positioned, so its fade sits on its top edge " + JSON.stringify(footer));
    assert.ok(parseFloat(footer.rule) > 0 && parseFloat(footer.rule) <= 1, "the footer has its 1 px rule " + JSON.stringify(footer));
    assert.equal(footer.fadeHeight, "8px", "a short fade above the footer " + JSON.stringify(footer));
    assert.equal(footer.scrolls, true, "the long draft scrolls under the footer " + JSON.stringify(footer));
    assert.equal(footer.hit, true, "the fade never covers the footer buttons " + JSON.stringify(footer));
    report.draftFooter = footer;
    // C10-P2-4: a focused field near the end scrolls clear of the sticky footer, never cut against it.
    const clear = await js("(() => { const dialog = document.querySelector('.wb-mission-draft'); const selects = [...dialog.querySelectorAll('[data-field=thinking]')]; const last = selects[selects.length - 1]; last.focus(); last.scrollIntoView({ block: 'nearest' }); const field = last.getBoundingClientRect(); const foot = dialog.querySelector('.wb-form-footer').getBoundingClientRect(); return { fieldBottom: field.bottom, footerTop: foot.top, scrollPadding: getComputedStyle(dialog).scrollPaddingBottom }; })()");
    assert.ok(clear.fieldBottom <= clear.footerTop, "the focused field is not under the footer " + JSON.stringify(clear));
    assert.notEqual(clear.scrollPadding, "auto", "the dialog keeps scroll padding for the footer " + JSON.stringify(clear));
    await capture("mission-draft.png");
    await click(".wb-mission-draft button[type=submit]", "Create mission");
    await until(() => js("document.querySelector('.wb-project-missions [role=status]')?.textContent"), (text) => /Mission created/.test(text ?? ""), "draft saved");
    const [draft] = await js("window.beichen.listWorkbenchMissions()");
    assert.equal(draft.title, "Deck of three");
    assert.deepEqual(draft.tasks.map(({ role, model }) => [role, model.modelId, model.thinkingLevel]),
      [["planner", "planner-model", "high"], ["executor", "executor-model", "low"], ["reviewer", "executor-model", "medium"]]);
    report.three = { missionId: draft.id };

    // The more menu exists once there is a mission (an empty Agents page has no lone menu), so the limits are set here.
    await choose("parallel");
    const inputs = ".wb-mission-scheduler .wb-form-row label";
    await setValue(inputs + ":nth-of-type(1) input", "3");
    await setValue(inputs + ":nth-of-type(2) input", "3");
    await click(".wb-mission-scheduler button[type=submit]", "Apply");
    await until(() => js("document.querySelector('.wb-mission-scheduler')?.innerText"), (text) => (text ?? "").includes("Limits applied."), "limits applied");
    await click(".wb-mission-scheduler button", "Close");
    assert.deepEqual(await js("window.beichen.missionControl.scheduler()"), { concurrency: 3, localModelConcurrency: 3 });


    // Live deck sampler.
    await js(`window.__deck = { samples: [], timer: setInterval(() => {
      const cards = [...document.querySelectorAll('.wb-mission-task[data-task-id]')].map((card) => ({
        id: card.dataset.taskId, state: card.dataset.missionState,
        tool: card.querySelector('.wb-mission-active-tool')?.textContent ?? null,
        calls: Number(card.dataset.toolCalls ?? 0),
        turns: Number(card.dataset.turns ?? 0),
        meta: card.querySelector('.wb-row-meta')?.innerText ?? null }));
      const summary = document.querySelector('.wb-mission-deck-summary')?.dataset ?? {};
      window.__deck.samples.push({ t: Date.now(), visible: Boolean(document.querySelector('.wb-mission-deck')), cards,
        running: Number(summary.running ?? 0), waiting: Number(summary.waiting ?? 0), answers: document.querySelectorAll('.wb-mission-answer').length });
    }, 40) }; true`);
    const clickedStart = Date.now();
    await click(".wb-project-missions button", "Start mission");
    await until(() => js("window.__deck.samples.at(-1)"), (sample) => sample?.running + sample?.waiting >= 3, "three live workers", 40_000);
    report.three.allLiveAfterMs = Date.now() - clickedStart;
    await until(() => js("window.__deck.samples.at(-1)"), (sample) => sample?.cards.some((card) => card.tool), "an active tool on the deck", 20_000);
    // Human rows: a status glyph, the title, one meta line; no raw ids, role pills or tool names; actions that never wrap.
    const human = await js(`(() => [...document.querySelectorAll('.wb-mission-task[data-task-id]')].map((row) => {
      const main = row.querySelector('.wb-mission-task-main'); const control = row.querySelector('.wb-row-control'); const box = main.getBoundingClientRect();
      const actions = [...control.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
      return { pitch: Math.round(row.getBoundingClientRect().height), height: Math.round(box.height), glyph: Boolean(row.querySelector('.wb-mission-glyph')), title: row.querySelector('.wb-row-title')?.textContent, meta: row.querySelector('.wb-row-meta')?.innerText,
        raw: /planner-model|executor-model|publish_artifact|apply_patch|request_decision|task-\\d|\\bhigh\\b|\\blow\\b/.test(main.innerText), mono: [...main.querySelectorAll('*')].some((node) => /mono|Cascadia|Consolas/i.test(getComputedStyle(node).fontFamily)),
        oneRow: actions.length === 0 || new Set(actions.map((rect) => Math.round(rect.top))).size === 1, tops: actions.map((rect) => Math.round(rect.top)),
        detailsClosed: row.querySelector('details.wb-mission-details')?.open === false, answers: row.querySelectorAll('.wb-mission-answer').length };
    }))()`);
    assert(human.length >= 3, "every task is one row");
    for (const row of human) {
      assert(row.glyph && row.title, "status glyph and title");
      assert.equal(row.raw, false, "no raw ids or role pills on the row: " + row.meta);
      assert.equal(row.mono, false, "no monospace text on the row");
      assert.equal(row.oneRow, true, "the actions stay on one line " + row.tops);
      assert.equal(row.detailsClosed, true, "Details is collapsed");
      assert(row.pitch <= 64, "a collapsed task is one row, not a row plus a Details line (" + row.pitch + " px)");
      assert.match(row.meta ?? "", /(Queued|Starting|Running|Needs input|Done)/);
    }
    report.three.humanRows = human;
    // The actions never wrap or leave the row at 1024 px, in English and in Chinese.
    const measureActions = () => js(`(() => [...document.querySelectorAll('.wb-mission-task[data-task-id] .wb-mission-task-main')].map((main) => {
      const box = main.getBoundingClientRect(); const buttons = [...main.querySelectorAll('.wb-row-control button')].map((button) => button.getBoundingClientRect());
      return { oneLine: new Set(buttons.map((rect) => Math.round(rect.top))).size <= 1, inside: buttons.every((rect) => rect.right <= box.right + 1 && rect.left >= box.left - 1),
        title: main.querySelector('.wb-row-title').getBoundingClientRect().width, scroll: document.scrollingElement.scrollWidth <= window.innerWidth };
    }))()`);
    for (const width of [1024, 1440]) {
      window.setBounds({ x: 0, y: 0, width, height: 920 });
      await until(() => js("window.innerWidth"), (value) => Math.abs(value - width) < 40, "window resized to " + width);
      await delay(250);
      for (const locale of ["en", "zh"]) {
        if (locale === "zh") { await js(shellUi.toggleLocale()); await delay(250); }
        const rows = await measureActions();
        assert(rows.length >= 3 && rows.every((row) => row.oneLine && row.inside && row.title > 120 && row.scroll), "actions fit on one line at " + width + " px (" + locale + "): " + JSON.stringify(rows));
        if (width === 1024) await capture("deck-three-live-1024-" + locale + ".png");
        if (locale === "zh") { await js(shellUi.toggleLocale()); await delay(250); }
      }
    }
    const ids = await js("[...document.querySelectorAll('.wb-mission-task[data-task-id]')].map((row) => row.dataset.taskId)");
    assert.equal(new Set(ids).size, ids.length, "each task is listed once");
    await capture("deck-three-live.png");
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-task .wb-mission-state')?.textContent.trim()"), (text) => /^(进行中|需要你回复|排队中|正在启动|已完成)$/.test(text ?? ""), "rows in Chinese");
    report.three.zhRows = await js("[...document.querySelectorAll('.wb-mission-task[data-task-id] .wb-row-meta')].map((node) => node.innerText.replace(/\\s+/g, ' '))");
    await capture("deck-three-live-zh.png");
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-task .wb-mission-state')?.textContent.trim()"), (text) => /^(Running|Needs input|Queued|Starting|Done)$/.test(text ?? ""), "rows back in English");

    // O04 mid-run: Code keeps its session and draft, Mission Control keeps selection, filter and run state.
    await evaluate(() => [...document.querySelectorAll(".wb-mission-filters button")].find((button) => button.textContent.startsWith("In progress"))?.click());
    const beforeSwitch = await js("({ plan: document.querySelector('.wb-mission-plan-picker .wb-select')?.dataset.value, filter: document.querySelector('.wb-mission-filters [aria-pressed=true]')?.textContent })");
    await shortcut();
    await until(view, (value) => value === "Code", "back to Code", 5000).catch(async () => { await js(shellUi.openView("Code")); await until(view, (value) => value === "Code", "Code"); });
    const inCode = await state();
    const draftValue = await js("document.querySelector('main.wb-conversation textarea')?.value");
    const inCodeTasks = (await js("window.beichen.listWorkbenchTasks()")).filter((task) => task.missionId === draft.id).map((task) => task.missionState);
    await delay(400);
    await shortcut();
    await until(view, (value) => value === "Mission Control", "back to Mission Control", 5000).catch(async () => { await js(shellUi.openView("Mission Control")); await until(view, (value) => value === "Mission Control", "Mission"); });
    const afterSwitch = await until(() => js("({ plan: document.querySelector('.wb-mission-plan-picker .wb-select')?.dataset.value, filter: document.querySelector('.wb-mission-filters [aria-pressed=true]')?.textContent })"),
      (value) => Boolean(value.plan), "restored selection");
    report.switch = { ...report.switch, sessionKept: inCode.sessionId === main.sessionId, messagesInCode: inCode.messageCount, draftKept: draftValue === "Draft kept across Mission Control",
      planKept: afterSwitch.plan === beforeSwitch.plan, filterKept: afterSwitch.filter === beforeSwitch.filter, filter: afterSwitch.filter, tasksWhileInCode: inCodeTasks };
    assert.equal(report.switch.sessionKept, true);
    assert.equal(report.switch.draftKept, true);
    assert.equal(report.switch.planKept, true);
    assert.equal(report.switch.filterKept, true);
    assert(inCodeTasks.some((value) => ["running", "awaiting_input", "starting"].includes(value)), "tasks kept running while in Code");
    await evaluate(() => [...document.querySelectorAll(".wb-mission-filters button")].find((button) => button.textContent.startsWith("All"))?.click());

    // O06: the reviewer's question is answered on its own task row (there is no inbox box).
    await until(() => js("document.querySelectorAll('.wb-mission-answer').length"), (value) => value >= 1, "Answer on the waiting task", 30_000);
    await capture("deck-inbox-decision.png");
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-answer')?.textContent.trim()"), (text) => text === "回答", "Answer in Chinese");
    await capture("deck-inbox-decision-zh.png");
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-answer')?.textContent.trim()"), (text) => text === "Answer", "Answer back in English");
    report.three.answerRows = await js("[...document.querySelectorAll('.wb-mission-answer')].map((button) => button.closest('li')?.innerText.replace(/\\s+/g, ' ').slice(0, 160))");
    await click(".wb-mission-answer", "Answer");
    await until(() => js("Boolean(document.querySelector('.wb-mission-decision input[type=radio]'))"), Boolean, "decision dialog");
    await evaluate(() => [...document.querySelectorAll(".wb-mission-decision label")].find((label) => label.textContent.trim() === "Keep scope")?.querySelector("input").click());
    const answeredAt = Date.now();
    await click(".wb-mission-decision button[type=submit]", "Send response");
    await until(() => js("document.querySelectorAll('.wb-mission-answer').length"), (value) => value === 0, "answer cleared");
    report.three.answerClearedAfterMs = Date.now() - answeredAt;

    const finished = await until(() => js("window.beichen.listWorkbenchMissions()"), ([plan]) => plan.tasks.every(({ task }) => task && ["completed", "failed", "cancelled", "blocked"].includes(task.state)),
      "three tasks settle", 60_000);
    const rows = finished[0].tasks;
    report.three.states = rows.map(({ key, task }) => [key, task.state]);
    report.three.runs = rows.map(({ key, task }) => ({ key, ...task.run }));
    assert.deepEqual(rows.map(({ task }) => task.state), ["completed", "completed", "completed"]);
    assert.deepEqual(rows.map(({ task }) => [task.run.role, task.run.model.modelId, task.run.model.thinkingLevel]),
      [["planner", "planner-model", "high"], ["executor", "executor-model", "low"], ["reviewer", "executor-model", "medium"]]);
    const decisionRequest = provider.requests.find((request) => request.script === "decision" && request.turn === 1);
    assert.match(decisionRequest.lastToolResult, /Owner decision: Keep scope/);
    const plannerRequests = provider.requests.filter((request) => request.script === "deck-plan");
    const executorRequests = provider.requests.filter((request) => request.script === "deck-exec");
    report.three.requests = {
      planner: { count: plannerRequests.length, models: [...new Set(plannerRequests.map((r) => r.model))], reasoning: [...new Set(plannerRequests.map((r) => r.reasoningEffort))],
        offeredWriteTool: plannerRequests.some((r) => r.tools.includes("apply_patch")), blockedWrite: plannerRequests[1]?.lastToolResult?.slice(0, 160) },
      executor: { count: executorRequests.length, models: [...new Set(executorRequests.map((r) => r.model))], reasoning: [...new Set(executorRequests.map((r) => r.reasoningEffort))],
        offeredWriteTool: executorRequests.every((r) => r.tools.includes("apply_patch")) },
      agentsInstructions: provider.requests.filter((r) => r.script).every((r) => r.system.includes(AGENTS_MARKER)),
    };
    assert.deepEqual(report.three.requests.planner.models, ["planner-model"]);
    assert.deepEqual(report.three.requests.planner.reasoning, ["high"]);
    assert.deepEqual(report.three.requests.executor.models, ["executor-model"]);
    assert.deepEqual(report.three.requests.executor.reasoning, ["low"]);
    assert.equal(report.three.requests.planner.offeredWriteTool, false);
    assert.equal(report.three.requests.executor.offeredWriteTool, true);
    assert.equal(report.three.requests.agentsInstructions, true);
    const planCheckout = rows[0].task.cwd;
    const buildCheckout = rows[1].task.cwd;
    report.three.files = { plannerWrote: fs.existsSync(path.join(planCheckout, "planner-wrote.txt")),
      executorWrote: fs.existsSync(path.join(buildCheckout, "src", "feature.txt")), mainCheckoutTouched: fs.existsSync(path.join(project, "src", "feature.txt")),
      mainStatus: git(project, "status", "--porcelain") };
    assert.equal(report.three.files.plannerWrote, false);
    assert.equal(report.three.files.executorWrote, true);
    assert.equal(report.three.files.mainCheckoutTouched, false);
    assert.equal(report.three.files.mainStatus, "");

    // Live deck latency: native event time to the first deck sample showing it.
    const events = nativeEvents(draft.id);
    const samples = await js("window.__deck.samples");
    const latency = [];
    for (const event of events.filter((item) => item.kind === "tool" && item.data?.toolCalls)) {
      const seen = samples.find((sample) => sample.t >= event.at - 5 && sample.visible && sample.cards.some((card) => card.id === event.task_id && card.calls >= event.data.toolCalls));
      if (seen && !samples.some((sample) => sample.t >= event.at && sample.t < seen.t && !sample.visible)) latency.push(seen.t - event.at);
    }
    report.three.deckLatencyMs = { samples: latency.length, p50: percentile(latency, 50), p95: percentile(latency, 95), max: Math.max(...latency) };
    report.three.peakConcurrent = peakConcurrency(events);
    report.three.deckPeakLive = Math.max(...samples.map((sample) => sample.running + sample.waiting));
    report.three.activeToolsSeen = [...new Set(samples.flatMap((sample) => sample.cards.map((card) => card.tool)).filter(Boolean))];
    assert.equal(report.three.peakConcurrent, 3);
    assert.equal(report.three.deckPeakLive, 3);

    // Task card opens the artifact its Planner published.
    await click(`.wb-mission-task[data-task-id="${rows[0].task.id}"] .wb-mission-row-menu`, null);
    await click('[data-menu-item="documents"]');
    await until(() => js("document.querySelector('.wb-mission-artifacts [role=tablist]')?.innerText"), (text) => /Deck blueprint/.test(text ?? ""), "artifact tabs");
    await until(() => js("document.querySelector('.wb-mission-artifact-body')?.innerText"), (text) => /Core module/.test(text ?? ""), "artifact body");
    await capture("deck-artifact.png");
    report.three.artifactOpened = (await js("document.querySelector('.wb-mission-artifact-body')?.innerText")).slice(0, 400);
    assert.equal(await js("getComputedStyle(document.querySelector('.wb-mission-artifacts .wb-artifact-text')).fontFamily.includes('Cascadia')"), false, "document prose is not set in the code face");
    assert.equal(await js("[...document.querySelectorAll('.wb-mission-artifacts button')].filter((b) => /^Close$/.test(b.textContent.trim() || b.getAttribute('aria-label'))).length"), 1, "one Close control");
    await click(".wb-mission-artifacts .wb-form-header .wb-icon-btn", null);

    // The run log shows each worker's actual role, model and thinking level.
    await evaluate(() => { const log = document.querySelector(".wb-mission-run-log"); log.open = true; log.dispatchEvent(new Event("toggle")); });
    await until(() => js("document.querySelectorAll('.wb-mission-run-log li[data-kind=started]').length"), (count) => count === 3, "run log started rows");
    report.three.runLogStarted = await js("[...document.querySelectorAll('.wb-mission-run-log li[data-kind=started]')].map((row) => row.innerText.replace(/\\s+/g, ' '))");
    await evaluate(() => document.querySelector(".wb-mission-run-log").scrollIntoView());
    await capture("deck-run-log.png");

    // O05: ten concurrent workers.
    await choose("parallel");
    await setValue(inputs + ":nth-of-type(1) input", "10");
    await setValue(inputs + ":nth-of-type(2) input", "10");
    await click(".wb-mission-scheduler button[type=submit]", "Apply");
    await until(() => js("document.querySelector('.wb-mission-scheduler')?.innerText"), (text) => (text ?? "").includes("Limits applied."), "ten limits applied");
    await click(".wb-mission-scheduler button", "Close");
    const ten = await js(`window.beichen.createWorkbenchMission({ title: "Deck of ten", tasks: Array.from({ length: 10 }, (_, index) => {
      const key = "k-" + String(index + 1).padStart(2, "0");
      const writer = index % 2 === 1;
      return { key, title: (writer ? "Write " : "Inspect ") + key, role: writer ? "executor" : "reviewer",
        text: "[[script:" + (writer ? "hold-exec" : "hold") + ":" + key + "]] " + (writer ? "Write src/shared.txt in this checkout." : "Inspect the checkout."),
        workspaceKey: key, dependsOn: [],
        model: { provider: "fixture", modelId: index % 2 ? "executor-model" : "planner-model", thinkingLevel: index % 2 ? "low" : "medium" } };
    }) })`);
    report.ten = { missionId: ten.id };
    await pick(".wb-mission-plan-picker .wb-select", ten.id);
    await until(() => js("Array.from(document.querySelectorAll('.wb-project-missions button')).some((button) => button.textContent === 'Start mission')"), Boolean, "ten draft shown");
    await js("window.__deck.samples = []; true");
    const tenStart = Date.now();
    await click(".wb-project-missions button", "Start mission");
    await until(() => js("window.__deck.samples.at(-1)"), (sample) => sample?.running >= 10, "ten running workers", 90_000);
    report.ten.allRunningAfterMs = Date.now() - tenStart;
    await capture("deck-ten-live.png");
    // Stop one worker mid-run and prove no later request comes from it.
    const victim = (await js("window.beichen.listWorkbenchMissions()")).find((plan) => plan.id === ten.id).tasks.find(({ key }) => key === "k-07").task;
    await evaluate((key) => [...document.querySelectorAll(".wb-mission-plan-tasks li")].find((row) => row.dataset.taskKey === key)
      ?.querySelector(".wb-mission-row-menu")?.click(), "k-07");
    await click('[data-menu-item="cancel"]');
    const cancelSeen = await until(() => nativeEvents(ten.id).find((event) => event.task_id === victim.id && event.kind === "cancel_requested"), Boolean, "cancel recorded");
    const tenDone = await until(() => js("window.beichen.listWorkbenchMissions()"), (plans) => plans.find((plan) => plan.id === ten.id).tasks
      .every(({ task }) => task && ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task.state)), "ten settle", 120_000);
    report.ten.totalMs = Date.now() - tenStart;
    const tenRows = tenDone.find((plan) => plan.id === ten.id).tasks;
    report.ten.states = Object.fromEntries(tenRows.map(({ key, task }) => [key, task.state]));
    const tenEvents = nativeEvents(ten.id);
    const tenSamples = await js("window.__deck.samples");
    report.ten.peakConcurrent = peakConcurrency(tenEvents);
    report.ten.deckPeakRunning = Math.max(...tenSamples.map((sample) => sample.running));
    report.ten.distinctCheckouts = new Set(tenRows.map(({ task }) => task.resource.worktreeId)).size;
    report.ten.activeToolsSeen = [...new Set(tenSamples.flatMap((sample) => sample.cards.map((card) => card.tool)).filter(Boolean))];
    const tenLatency = [];
    for (const event of tenEvents.filter((item) => item.kind === "tool" && item.data?.toolCalls)) {
      const seen = tenSamples.find((sample) => sample.t >= event.at - 5 && sample.cards.some((card) => card.id === event.task_id && card.calls >= event.data.toolCalls));
      if (seen) tenLatency.push(seen.t - event.at);
    }
    report.ten.deckLatencyMs = { samples: tenLatency.length, p50: percentile(tenLatency, 50), p95: percentile(tenLatency, 95), max: Math.max(...tenLatency) };
    const victimRequests = provider.requests.filter((request) => request.variant === "k-07");
    report.ten.stop = { cancelRequestedAt: cancelSeen.at, victimRequests: victimRequests.length,
      requestsAfterCancel: victimRequests.filter((request) => request.at > cancelSeen.at).length,
      abortedInFlight: victimRequests.filter((request) => request.aborted).length, state: report.ten.states["k-07"] };
    report.ten.isolation = tenRows.filter(({ task }) => task.run?.role === "executor").map(({ key, task }) => ({ key,
      content: fs.readFileSync(path.join(task.cwd, "src", "shared.txt"), "utf8").trim() }));
    report.ten.mainHasShared = fs.existsSync(path.join(project, "src", "shared.txt"));
    assert.equal(report.ten.isolation.length, 5);
    assert(report.ten.isolation.every(({ key, content }) => content === "written by " + key));
    assert.equal(report.ten.mainHasShared, false);
    assert.equal(report.ten.peakConcurrent, 10);
    assert.equal(report.ten.deckPeakRunning, 10);
    assert.equal(report.ten.distinctCheckouts, 10);
    assert.equal(report.ten.stop.requestsAfterCancel, 0);
    assert.equal(report.ten.states["k-07"], "cancelled");
    assert.equal(Object.values(report.ten.states).filter((value) => value === "completed").length, 9);
    await capture("deck-ten-settled.png");
    await js("clearInterval(window.__deck.timer); true");
  } else {
    // Restart recovery: limits, plans, telemetry and run log come back from the app profile.
    await js(shellUi.openView("Mission Control"));
    await click(".wb-mission-more");
    await until(() => js("document.querySelector('[data-menu-item=\"parallel\"]')?.textContent"), (text) => /Run up to 10 tasks in parallel/.test(text ?? ""), "persisted limits");
    await click(".wb-mission-more");
    const plans = await js("window.beichen.listWorkbenchMissions()");
    report.reopen = { plans: plans.map((plan) => ({ title: plan.title, states: plan.tasks.map(({ task }) => task?.state), toolCalls: plan.tasks.map(({ task }) => task?.run?.toolCalls) })) };
    assert.deepEqual(plans.map((plan) => plan.title).sort(), ["Deck of ten", "Deck of three"]);
    const three = plans.find((plan) => plan.title === "Deck of three");
    await pick(".wb-mission-plan-picker .wb-select", three.id);
    await evaluate(() => { const log = document.querySelector(".wb-mission-run-log"); log.open = true; log.dispatchEvent(new Event("toggle")); });
    await until(() => js("document.querySelectorAll('.wb-mission-run-log li[data-kind=started]').length"), (count) => count === 3, "reopened run log");
    report.reopen.runLogStarted = await js("[...document.querySelectorAll('.wb-mission-run-log li[data-kind=started]')].map((row) => row.innerText.replace(/\\s+/g, ' '))");
    await capture("deck-reopen.png");
    // Every task of every mission is one menu choice away, in the same rows.
    await click(".wb-mission-more");
    await click('[data-menu-item="deck"]');
    await until(() => js("Boolean(document.querySelector('.wb-mission-tasks'))"), Boolean, "all tasks list after restart");
    assert.equal(await js("Boolean(document.querySelector('.wb-mission-plan-tasks'))"), false, "the missions list is replaced, not repeated");
    report.reopen.deckCards = await js("document.querySelectorAll('.wb-mission-tasks .wb-mission-task[data-task-id]').length");
    assert.equal(report.reopen.deckCards, 13);
    await capture("deck-all-tasks.png");
    // Chinese, written natively; the plans alone, and with every task listed.
    await js(shellUi.toggleLocale());
    await until(() => js("document.querySelector('.wb-mission-new')?.textContent.trim()"), (text) => text === "新建任务", "Agents header in Chinese");
    assert.equal(await js("document.querySelector('.wb-mission-inbox')"), null, "no inbox in Chinese either");
    await capture("agents-tasks-zh.png");
    await click(".wb-mission-more");
    await click('[data-menu-item="deck"]');
    await until(() => js("!document.querySelector('.wb-mission-tasks') && Boolean(document.querySelector('.wb-mission-plan-tasks'))"), Boolean, "plans only");
    await capture("agents-plans-zh.png");
    await js(shellUi.toggleLocale());
  }
  report.loopbackRequests = provider.requests.length;
  report.mainSessionRequests = provider.requests.filter((request) => !request.role).length;
  report.rejectedRequests = provider.rejected.length;
  assert.equal(report.mainSessionRequests, 0);
  assert.equal(report.rejectedRequests, 0);
  if (reopening) assert.equal(report.loopbackRequests, 0);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, reasoningEffort, role, script, variant, turn, step, aborted }) =>
    ({ at, model, reasoningEffort, role, script, variant, turn, step, aborted }));
  fs.writeFileSync(phaseFile, JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  app.quit();
});

// Electron ignores process.exitCode; app.exit after the app's own quit
// handlers have run is what reaches the calling shell.
app.once("quit", () => app.exit(report.ok ? 0 : 1));
