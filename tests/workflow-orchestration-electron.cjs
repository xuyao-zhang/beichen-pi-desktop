"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for Workflows: /plan blueprint -> review ->
// execution, a verification failure that returns to its own stage with the
// evidence kept, dependency blocking and resume, and a GUARDRAILS.md pause
// with reasoning escalation. Real Electron, real Pi workers in real Git
// worktrees, and a counted loopback scripted provider.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_WORKFLOWS_QA);
assert.match(path.basename(root), /^beichen-workflows-qa-/);
assert.equal(fs.readdirSync(root).length, 0, "Use an empty QA root");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const report = { startedAt: new Date().toISOString(), screenshots: [] };

const git = (cwd, ...args) => children.execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } }).trimEnd();

for (const directory of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; window.setBounds({ x: 0, y: 0, width: 1440, height: 920 }); });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;

const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";
const attempts = new Map();
const attempt = (name, turn) => {
  if (turn === 0) attempts.set(name, (attempts.get(name) ?? 0) + 1);
  return attempts.get(name) ?? 1;
};
// The passing report cites the read call that proves it (bound evidence) and
// adds one uncited pass, which must stay a claim.
const verification = (passed) => ({ name: "publish_artifact", arguments: { kind: "verification", title: passed ? "Checks passed" : "Checks failed",
  content: { overview: passed ? "The fixture checks pass after the change." : "The fixture check found a missing test file.",
    checks: passed ? [{ id: "fixture", label: "Fixture checks", state: "passed", toolCallId: "call-tests-read" },
      { id: "smoke", label: "Manual smoke test", state: "passed" }] : [{ id: "fixture", label: "Fixture checks", state: "failed" }], recordingIds: [] } } });
const finish = (summary, files, checks = []) => ({ name: "finish_task", arguments: { summary, changedFiles: files.map((file) => ({ path: file })), checks } });
const blueprint = (revised) => ({
  overview: "Ship the fixture feature in three modules with explicit checks.",
  sections: [
    { id: "core", title: "Core module", body: "[[script:wf-core]] Export the feature flag from src/app.ts." + (revised ? "\nThe flag is named feature." : ""),
      files: [{ path: "src/app.ts" }], verification: ["src/app.ts exports feature"], dependsOn: [], commands: ["npm test -- core"] },
    { id: "tests", title: "Verification tests", body: "[[script:wf-tests]] Add src/app.test.ts and run the checks.", files: [{ path: "src/app.test.ts" }],
      verification: ["Fixture checks pass", "Core export is covered"], dependsOn: ["core"] },
    { id: "release", title: "Release notes", body: "[[script:wf-release]] Record the change in CHANGELOG.md.", files: [{ path: "CHANGELOG.md" }],
      verification: ["CHANGELOG.md mentions the feature"], dependsOn: ["tests"] },
    { id: "docs", title: "Documentation", body: "[[script:wf-docs]] Describe the feature in docs/notes.md.", files: [{ path: "docs/notes.md" }],
      verification: ["Notes describe the flag"], dependsOn: [] },
  ],
});
const scripts = {
  // Revision 2 (Request revision) keeps every module and its script and names the flag in Core.
  "planner-blueprint": ({ turn, lastUser, stepInTurn }) => {
    const feedback = /^Artifact feedback ([0-9a-f-]{36}) \(/.exec(lastUser ?? "");
    if (feedback) {
      const request = JSON.parse(lastUser.split("\n").slice(2).join("\n"));
      return [{ delay: 300, tool: { name: "publish_artifact", arguments: { id: request.artifactId, baseRevision: request.revision,
        sourceRequestId: feedback[1], kind: "plan", title: "Fixture blueprint", content: blueprint(true) } } },
      { delay: 200, text: "Revision 2 answers both comments." }][Math.min(stepInTurn, 1)];
    }
    return [
      { delay: 300, tool: { name: "read", arguments: { path: "AGENTS.md" } } },
      { delay: 300, tool: { name: "publish_artifact", arguments: { kind: "plan", title: "Fixture blueprint", content: blueprint(false) } } },
      { delay: 200, text: "The blueprint is published." },
    ][Math.min(turn, 2)];
  },
  "wf-core": ({ turn }) => [
    { delay: 900, tool: { name: "apply_patch", arguments: { patch: patch("*** Update File: src/app.ts\n@@\n export const ready = true;\n+export const feature = true;") } } },
    { delay: 100, tool: finish("Exported the feature flag from src/app.ts.", ["src/app.ts"]) },
    { delay: 200, text: "Core module updated." },
  ][Math.min(turn, 2)],
  "wf-docs": ({ turn }) => turn === 0
    ? { delay: 900, tool: { name: "apply_patch", arguments: { patch: patch("*** Add File: docs/notes.md\n+The feature flag is exported from src/app.ts.") } } }
    : { delay: 200, text: "Documentation added." },
  "wf-tests": ({ turn, system }) => {
    const run = attempt("wf-tests", turn);
    if (run === 1) {
      return [{ delay: 400, tool: verification(false) }, { delay: 200, status: 400, error: "Scripted verification failure" }][Math.min(turn, 1)];
    }
    return [
      { delay: 400, tool: { id: "call-tests-read", name: "read", arguments: { path: "src/app.ts" } } },
      { delay: 400, tool: { name: "apply_patch", arguments: { patch: patch("*** Add File: src/app.test.ts\n+import { feature } from './app';\n+if (!feature) throw new Error('missing');") } } },
      { delay: 300, tool: verification(true) },
      { delay: 100, tool: finish("Added src/app.test.ts; the fixture checks pass.", ["src/app.test.ts"],
        [{ label: "Fixture checks", state: "passed", toolCallId: "call-tests-read" }]) },
      { delay: 200, text: "Checks pass." },
    ][Math.min(turn, 4)];
  },
  "wf-release": ({ turn }) => turn === 0
    ? { delay: 500, tool: { name: "apply_patch", arguments: { patch: patch("*** Add File: CHANGELOG.md\n+- Export the feature flag.") } } }
    : { delay: 200, text: "Release notes recorded." },
  "wf-guard": ({ reasoningEffort, turn }) => reasoningEffort === "medium"
    ? [{ delay: 300, tool: { name: "read", arguments: { path: "README.md" } } }, { delay: 200, text: "Passed at medium reasoning." }][Math.min(turn, 1)]
    : { delay: 300, status: 400, error: "Scripted failure below medium reasoning" },
};

function seedProject() {
  git(root, "init", "-b", "main", project);
  git(project, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(project, "src"));
  fs.mkdirSync(path.join(project, "docs"));
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# Rules\nKeep each change inside its reviewed files.\n");
  fs.writeFileSync(path.join(project, "GUARDRAILS.md"), "# Guardrails\n- pause-after: 2\n- escalate-reasoning: yes\n- max-reasoning: medium\n");
  fs.writeFileSync(path.join(project, "README.md"), "Fixture project\n");
  fs.writeFileSync(path.join(project, "src", "app.ts"), "export const ready = true;\n");
  fs.writeFileSync(path.join(project, "docs", ".keep"), "");
  git(project, "add", "--", ".");
  git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "planner-model", thinkingLevel: "high", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "planner-model",
    defaultThinkingLevel: "high", retry: { enabled: false } }));
  // The loopback fixture is a local endpoint, which gets one slot by default;
  // the persisted Mission Control limits give the parallel stage two.
  fs.mkdirSync(path.join(profile, "workbench"), { recursive: true });
  fs.writeFileSync(path.join(profile, "workbench", "mission-scheduler.json"), JSON.stringify({ concurrency: 3, localModelConcurrency: 3 }));
}

async function until(read, accepts, label, timeout = 40_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(50);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 2500));
}

let provider;
void (async () => {
  seedProject();
  provider = await startScriptedProvider({ scripts });
  const models = ["planner-model", "executor-model"].map((id) => ({ id, name: id, reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models } } }));
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "window");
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
  // The kit's select is a button that opens a menu: open it and click the option whose value is `wanted`.
  const pick = (field, wanted) => until(() => evaluate((name, value) => {
    const button = document.querySelector('.wb-workflow-dialog [data-field="' + name + '"]');
    if (!button || button.disabled) return false;
    if (button.dataset.value === value) return true;
    const item = [...document.querySelectorAll("[data-menu-item]")].find((node) => node.dataset.menuItem === "option:" + value);
    if (item) item.click();
    else if (button.getAttribute("aria-expanded") !== "true") button.click();
    return false;
  }, field, wanted), Boolean, "pick " + field + " = " + wanted);
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await window.webContents.capturePage();
    await delay(120);
    fs.writeFileSync(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(path.join(root, name));
  };
  const workflows = () => js("window.beichen.workflows.list()");
  const details = (id) => js(`window.beichen.workflows.details({ id: ${JSON.stringify(id)} })`);
  const status = () => js("document.querySelector('.wb-workflow-body .wb-workflow-header .wb-workflow-status')?.dataset.state");
  const slash = async (text) => {
    await js(shellUi.openView("Code"));
    await until(() => js("!document.querySelector('main.wb-conversation')?.hidden"), Boolean, "Code view");
    await setValue("main.wb-conversation textarea", text);
    await click("main.wb-conversation button.send-button", null);
    await until(() => js("Boolean(document.querySelector('.wb-workflow-dialog form'))"), Boolean, "workflow dialog for " + text);
  };
  const selectWorkflow = (title) => click(".wb-workflow-nav button", null).then(() => evaluate((name) =>
    [...document.querySelectorAll(".wb-workflow-nav button")].find((button) => button.querySelector("strong")?.textContent === name)?.click(), title));

  await until(() => js("typeof window.beichen?.workflows?.list === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  report.gpuCompositing = app.getGPUFeatureStatus().gpu_compositing;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  const mainSession = (await js("window.beichen.command({type:'get_state'})")).sessionId;

  // O10: /plan opens the Planner form; the read-only Planner publishes a blueprint.
  await slash("/plan [[script:planner-blueprint]] Ship the fixture feature with tests and notes.");
  await until(() => js("document.querySelector('.wb-workflow-dialog [data-field=mode]')?.dataset.value"), (value) => value === "planner", "planner mode");
  await setValue(".wb-workflow-dialog [data-field=title]", "Blueprint flow");
  await pick("executor", JSON.stringify(["fixture", "executor-model"]));
  await pick("executor-thinking", "low");
  // The form is the kit's: no native select, no textarea with a resize grip.
  assert.deepEqual(await js("({ selects: document.querySelectorAll('.wb-workflow-dialog select').length, resizable: [...document.querySelectorAll('.wb-workflow-dialog textarea')].filter((node) => getComputedStyle(node).resize !== 'none').length, sentenceCase: [...document.querySelectorAll('.wb-workflow-dialog .wb-field > span')].map((node) => node.textContent).filter((text) => /Reasoning/.test(text)).length })"),
    { selects: 0, resizable: 0, sentenceCase: 0 }, "the New workflow dialog uses the control kit");
  await capture("workflow-plan-form.png");
  await click(".wb-workflow-dialog button[type=submit]", "Save draft");
  const planner = await until(workflows, (list) => list.some((item) => item.title === "Blueprint flow"), "planner draft").then((list) => list.find((item) => item.title === "Blueprint flow"));
  assert.deepEqual(planner.origin.models.planner, { provider: "fixture", modelId: "planner-model", thinkingLevel: "high" });
  assert.deepEqual(planner.origin.models.executor, { provider: "fixture", modelId: "executor-model", thinkingLevel: "low" });
  assert.equal(planner.guardrails.source, "GUARDRAILS.md");
  await click(".wb-workflow-body button", "Review and approve");
  await click(".wb-workflow-dialog button", "Approve this revision");
  await until(status, (value) => value === "approved", "planner approved");
  await click(".wb-workflow-body button", "Start");
  await until(status, (value) => value === "succeeded", "planner succeeded", 60_000);
  const plannerDetails = await details(planner.id);
  const plannerTask = plannerDetails.mission.tasks[0].task;
  const plannerRequests = provider.requests.filter((request) => request.script === "planner-blueprint");
  report.planner = { state: plannerDetails.workflow.state, run: plannerTask.run, requests: plannerRequests.length,
    offeredWriteTool: plannerRequests.some((request) => request.tools.includes("apply_patch")),
    models: [...new Set(plannerRequests.map((request) => request.model))], reasoning: [...new Set(plannerRequests.map((request) => request.reasoningEffort))] };
  assert.equal(report.planner.offeredWriteTool, false);
  assert.deepEqual(report.planner.models, ["planner-model"]);
  assert.deepEqual(report.planner.reasoning, ["high"]);

  // O14/O10: comment on the blueprint in Plan review (a section and a line),
  // Request revision resumes the read-only Planner, and revision 2 compares with 1.
  const reviewPane = ".wb-workflow-plan-review";
  await until(() => js(`document.querySelector('${reviewPane} .wb-artifact-version span')?.textContent`), (text) => text === "Revision 1", "plan review loads");
  const sectionOf = (title) => `[...document.querySelectorAll('${reviewPane} .wb-artifact-section')].find((node) => node.querySelector('h3')?.textContent === ${JSON.stringify(title)})`;
  await js(`${sectionOf("Core module")}.querySelector('.wb-artifact-section-title button').click(); true`);
  await setValue(".wb-artifact-note-dialog textarea", "Name the exported flag.");
  await click(".wb-artifact-note-dialog button[type=submit]", "Save comment");
  await until(() => js("Boolean(document.querySelector('.wb-artifact-note-dialog'))"), (open) => !open, "section comment saved");
  await js(`(() => { const details = ${sectionOf("Documentation")}.querySelector('.wb-artifact-line-actions details'); details.open = true; return true; })()`);
  await js(`${sectionOf("Documentation")}.querySelector('.wb-artifact-range button').click(); true`);
  report.revision = { quote: await until(() => js("document.querySelector('.wb-artifact-note-dialog blockquote')?.textContent"), Boolean, "line quote") };
  assert.equal(report.revision.quote, "[[script:wf-docs]] Describe the feature in docs/notes.md.");
  await setValue(".wb-artifact-note-dialog textarea", "Keep the notes to one paragraph.");
  await click(".wb-artifact-note-dialog button[type=submit]", "Save comment");
  await until(() => js(`document.querySelectorAll('${reviewPane} .wb-artifact-comments input[type=checkbox]').length`), (count) => count === 2, "two comments");
  await js(`document.querySelectorAll('${reviewPane} .wb-artifact-comments input[type=checkbox]').forEach((box) => box.click()); true`);
  await capture("workflow-plan-review-comments.png");
  const requestsBeforeRevision = provider.requests.length;
  await click(`${reviewPane} .wb-artifact-send`, "Request revision");
  report.revision.revisingShown = await until(() => js(`document.querySelector('${reviewPane} .wb-artifact-revising')?.textContent ?? document.querySelector('.wb-workflow-body .wb-workflow-header .wb-workflow-status')?.textContent`),
    (text) => /revising|Revising plan|Completed/.test(text ?? ""), "revision status shown");
  await until(status, (value) => value === "succeeded", "Planner revision settles", 60_000);
  await until(() => js(`document.querySelector('${reviewPane} .wb-artifact-version span')?.textContent`), (text) => text === "Revision 2", "revision 2 shown");
  const revised = await details(planner.id);
  const revisionRequests = provider.requests.slice(requestsBeforeRevision).filter((request) => request.script === "planner-blueprint");
  report.revision.task = { sameTask: revised.mission.tasks[0].task.id === plannerTask.id, sameSession: revised.mission.tasks[0].task.sessionId === plannerTask.sessionId,
    requests: revisionRequests.length, readOnly: revisionRequests.every((request) => !request.tools.includes("apply_patch")),
    historyKept: revisionRequests.every((request) => request.turn >= 2), event: revised.events.find(({ kind }) => kind === "revision_requested")?.detail };
  assert.deepEqual([report.revision.task.sameTask, report.revision.task.sameSession, report.revision.task.readOnly, report.revision.task.historyKept], [true, true, true, true]);
  assert.equal(report.revision.task.event.comments, 2);
  report.revision.addressed = await until(() => js(`[...document.querySelectorAll('${reviewPane} .wb-artifact-addressed')].map((node) => node.textContent)`),
    (list) => list.length === 2, "comments marked addressed");
  assert.deepEqual(report.revision.addressed, ["Addressed in revision 2", "Addressed in revision 2"]);
  await click(`${reviewPane} .wb-artifact-compare-toggle`, "Compare with revision 1");
  report.revision.compare = await until(() => evaluate((scope) => [...document.querySelectorAll(scope + " .wb-artifact-compare li")]
    .map((item) => [item.dataset.sectionId, item.dataset.compareStatus, item.querySelector("small")?.textContent,
      [...item.querySelectorAll("[data-line=added]")].map((line) => line.textContent.trim())]), reviewPane), (rows) => rows.length === 5, "compare rows");
  assert.deepEqual(report.revision.compare.find(([id]) => id === "core"), ["core", "changed", "Changed · +1 −0", ["+The flag is named feature."]]);
  assert.deepEqual(report.revision.compare.filter(([, state]) => state === "same").map(([id]) => id), ["overview", "tests", "release", "docs"]);
  // Both themes keep the comparison and the addressed marker legible.
  report.revision.contrast = {};
  for (const tone of ["charcoal", "parchment"]) {
    if (await js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone") !== tone) {
      await js(shellUi.toggleTone());
      await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === tone, tone);
      await delay(250);
    }
    const colors = await evaluate((scope) => {
      const rgba = (value) => { const parts = (value.match(/[\d.]+/g) || []).map(Number); const srgb = value.startsWith("color(");
        return { rgb: parts.slice(0, 3).map((channel) => srgb ? channel * 255 : channel), alpha: parts.length > 3 ? parts[3] : 1 }; };
      const backdrop = (node) => {
        const layers = [];
        for (let item = node; item; item = item.parentElement) {
          const color = rgba(getComputedStyle(item).backgroundColor);
          if (color.alpha > 0) layers.push(color);
          if (color.alpha >= 1) break;
        }
        return layers.reverse().reduce((base, layer) => base.map((channel, index) => channel * (1 - layer.alpha) + layer.rgb[index] * layer.alpha), [255, 255, 255]);
      };
      const pick = (selector) => { const node = document.querySelector(scope + " " + selector); return [rgba(getComputedStyle(node).color).rgb, backdrop(node)]; };
      return { added: pick(".wb-artifact-compare-lines [data-line=added]"), addedMark: pick(".wb-artifact-compare-lines [data-line=added] i"),
        heading: pick(".wb-artifact-compare h3"), addressed: pick(".wb-artifact-addressed") };
    }, reviewPane);
    const luminance = (rgb) => rgb.map((value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    report.revision.contrast[tone] = Object.fromEntries(Object.entries(colors).map(([key, [fg, bg]]) => {
      const [light, dark] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
      return [key, Number(((light + 0.05) / (dark + 0.05)).toFixed(2))];
    }));
    for (const [key, ratio] of Object.entries(report.revision.contrast[tone])) assert(ratio >= 4.5, `${tone} ${key} ${ratio}`);
    await capture(`workflow-plan-compare-${tone}.png`);
  }
  await js(shellUi.toggleTone());
  await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === "charcoal", "charcoal again");
  // Chinese copy for the same view, then back to English for the rest of the run.
  await js(shellUi.toggleLocale());
  report.revision.zh = await until(() => evaluate((scope) => ({ compare: document.querySelector(scope + " .wb-artifact-compare h3")?.textContent,
    toggle: document.querySelector(scope + " .wb-artifact-compare-toggle")?.textContent, addressed: document.querySelector(scope + " .wb-artifact-addressed")?.textContent }), reviewPane),
  (value) => value.compare === "版本 1 → 2", "zh plan review");
  assert.deepEqual(report.revision.zh, { compare: "版本 1 → 2", toggle: "与版本 1 对比", addressed: "已在版本 2 中处理" });
  await js(shellUi.toggleLocale());
  await until(() => js(`document.querySelector('${reviewPane} .wb-artifact-compare h3')?.textContent`), (text) => text === "Revision 1 → 2", "back to English");
  // Keyboard: the compare toggle is a focusable, pressed toggle button.
  report.revision.keyboard = await evaluate((scope) => { const toggle = document.querySelector(scope + " .wb-artifact-compare-toggle"); toggle.focus();
    return { focused: document.activeElement === toggle, pressed: toggle.getAttribute("aria-pressed"), region: document.querySelector(scope + " .wb-artifact-compare")?.getAttribute("aria-label") }; }, reviewPane);
  assert.deepEqual(report.revision.keyboard, { focused: true, pressed: "true", region: "Revision 1 → 2" });

  // Adopt the blueprint and review its modules, impact and checks.
  await click(".wb-workflow-body button", "Use the planner's plan");
  await until(() => js("document.querySelector('.wb-workflow-dialog [data-field=artifact]')?.textContent"), (text) => /Fixture blueprint/.test(text ?? ""), "blueprint option");
  await click(".wb-workflow-dialog button[type=submit]", "Use the planner's plan");
  const blueprint = await until(workflows, (list) => list.some((item) => item.origin.kind === "plan"), "adopted draft").then((list) => list.find((item) => item.origin.kind === "plan"));
  report.blueprint = { id: blueprint.id, steps: blueprint.tasks.map(({ key, role, fileScope, verification, dependsOn, workspaceKey, model }) =>
    ({ key, role, fileScope, verification, dependsOn, workspaceKey, model: model.modelId + "/" + model.thinkingLevel })) };
  assert.deepEqual(blueprint.tasks.map(({ key }) => key), ["core", "tests", "release", "docs"]);
  // The adopted draft is the Planner's latest revision (revision 2) and its hash.
  assert.equal(blueprint.origin.artifact.revision, 2);
  assert.match(blueprint.tasks[0].text, /The flag is named feature./);
  assert.deepEqual(blueprint.tasks[1].verification, ["Fixture checks pass", "Core export is covered"]);
  assert.equal(blueprint.origin.planner.id, planner.id);
  await until(status, (value) => value === "draft", "blueprint selected");
  await click(".wb-workflow-body button", "Review and approve");
  await evaluate(() => document.querySelectorAll(".wb-workflow-dialog details").forEach((item) => { item.open = true; }));
  const reviewText = await until(() => js("document.querySelector('.wb-workflow-dialog')?.innerText"), (text) => /Modules · 4/.test(text ?? "") && /Verification/.test(text), "blueprint review");
  report.blueprint.reviewShowsImpactAndChecks = /Impact/.test(reviewText) && /Core export is covered/.test(reviewText);
  assert.equal(report.blueprint.reviewShowsImpactAndChecks, true);
  // r3-missions: the plan section's commands are frozen as the Executor's reviewed allowlist, and the
  // project rules and hooks the workers will carry are listed in the review and part of the hash.
  assert.deepEqual(blueprint.tasks.map(({ commands }) => commands ?? null), [["npm test -- core"], null, null, null]);
  assert.deepEqual(blueprint.policy.rules.sources.map(({ source }) => source).sort(), ["AGENTS.md", "GUARDRAILS.md"]);
  assert.equal(blueprint.policy.hooks.count, 0);
  report.blueprint.policy = { rules: blueprint.policy.rules.digest, hooks: blueprint.policy.hooks.digest };
  const policyText = await js("document.querySelector('.wb-workflow-dialog .wb-workflow-policy')?.innerText ?? ''");
  assert.match(policyText, /Rules and hooks/);
  assert.match(policyText, /Rules · 2/);
  assert.match(policyText, /AGENTS.md/);
  assert.match(policyText, /GUARDRAILS.md/);
  assert.match(policyText, /No lifecycle hooks are enabled./);
  assert.match(reviewText, /npm test -- core/);
  await capture("workflow-blueprint-review.png");
  await click(".wb-workflow-dialog button", "Approve this revision");
  await until(status, (value) => value === "approved", "blueprint approved");

  // O03/O08: core and docs run in parallel checkouts; tests fail; release is blocked.
  const started = Date.now();
  // A queued step says what it waits for while its prerequisite runs.
  await js(`window.__waits = new Set(); window.__waitTimer = setInterval(() => {
    const text = [...document.querySelectorAll('.wb-workflow-tasks li[data-task-key=release] .wb-mission-next')].map((node) => node.textContent).join();
    if (text) window.__waits.add(text);
  }, 40); true`);
  await click(".wb-workflow-body button", "Start");
  await until(status, (value) => value === "failed", "first attempt fails at the verification stage", 90_000);
  let current = await details(blueprint.id);
  const firstStates = Object.fromEntries(current.mission.tasks.map(({ key, task }) => [key, task.state]));
  report.firstAttempt = { states: firstStates, failures: current.failures.map(({ taskKey, evidence }) => ({ taskKey, ...evidence })),
    checkouts: Object.fromEntries(current.mission.tasks.map(({ key, task }) => [key, task.resource.worktreeId])) };
  assert.deepEqual(firstStates, { core: "completed", tests: "failed", release: "blocked", docs: "completed" });
  report.firstAttempt.releaseWaits = await js("clearInterval(window.__waitTimer); [...window.__waits]");
  assert(report.firstAttempt.releaseWaits.includes("Waiting for Verification tests"), JSON.stringify(report.firstAttempt.releaseWaits));
  assert.notEqual(report.firstAttempt.checkouts.core, report.firstAttempt.checkouts.docs);
  assert.equal(report.firstAttempt.checkouts.core, report.firstAttempt.checkouts.tests);
  const coreRun = current.mission.tasks.find(({ key }) => key === "core").task;
  const docsRun = current.mission.tasks.find(({ key }) => key === "docs").task;
  report.firstAttempt.parallel = coreRun.startedAt < docsRun.finishedAt && docsRun.startedAt < coreRun.finishedAt;
  assert.equal(report.firstAttempt.parallel, true);
  // Each finished step shows its structured result; host-measured files, not claims.
  const rowResult = (key) => evaluate((taskKey) => {
    const row = [...document.querySelectorAll(".wb-workflow-tasks li")].find((item) => item.dataset.taskKey === taskKey);
    const result = row?.querySelector(".wb-task-result");
    return result ? { summary: result.querySelector(".wb-task-result-summary")?.textContent ?? null,
      missing: result.querySelector(".wb-task-result-missing")?.textContent ?? null,
      files: result.querySelector(".wb-task-result-files summary")?.textContent ?? null } : null;
  }, key);
  report.firstAttempt.results = { core: await until(() => rowResult("core"), Boolean, "core result row"), tests: await rowResult("tests") };
  assert.deepEqual(report.firstAttempt.results.core, { summary: "Exported the feature flag from src/app.ts.", missing: null, files: "1 file changed" });
  assert.equal(coreRun.result.changes.map(({ path: file, status }) => file + ":" + status).join(), "src/app.ts:modified");
  assert.equal(report.firstAttempt.results.tests?.missing, "The worker did not write a summary.");
  // r3-missions: each worker launched with the reviewed rules and hooks (digests on its started event).
  report.firstAttempt.policyReceipts = current.policyReceipts;
  assert.deepEqual(current.policyReceipts?.filter(({ taskKey }) => ["core", "docs"].includes(taskKey))
    .map(({ taskKey, rules, hooks }) => [taskKey, rules, hooks]).sort(), [["core", "reviewed", "reviewed"], ["docs", "reviewed", "reviewed"]]);
  assert.equal(await evaluate(() => document.querySelector(".wb-workflow-tasks li[data-task-key=core] .wb-workflow-policy-receipt")?.textContent),
    "Rules and hooks as reviewed");
  // The steps are human rows (the Agents page's row), not a developer console: no raw model ids, digests, native selects or resize grips.
  report.stepRows = await js(`(() => {
    const panel = document.querySelector('.wb-workflow-panel');
    const rows = [...panel.querySelectorAll('.wb-workflow-tasks > li')];
    const visible = (node) => node.innerText;
    return { count: rows.length, heights: rows.map((row) => Math.round(row.querySelector('.wb-mission-task-main').getBoundingClientRect().height)),
      raw: /[a-z-]+\\/[a-z-]+-model|\\b[0-9a-f]{40,}\\b/.test(visible(panel)), selects: panel.querySelectorAll('select:not([hidden])').length,
      resizable: [...panel.querySelectorAll('textarea')].filter((node) => getComputedStyle(node).resize !== 'none').length,
      collapsed: rows.every((row) => row.querySelector('details.wb-mission-item')?.open === false) };
  })()`);
  assert(report.stepRows.count >= 3 && report.stepRows.heights.every((height) => height <= 64), "each step is one row: " + JSON.stringify(report.stepRows));
  assert.deepEqual([report.stepRows.raw, report.stepRows.selects, report.stepRows.resizable, report.stepRows.collapsed], [false, 0, 0, true], "no model ids, digests or native controls on the Workflows tab");
  await capture("workflow-verification-failed.png");
  // Keep the failing evidence: link the verification artifact the tests step published.
  await evaluate(() => [...document.querySelectorAll(".wb-workflow-tasks li")].find((item) => item.dataset.taskKey === "tests")
    ?.querySelector("button")?.click());
  await until(() => js("document.querySelector('.wb-workflow-dialog [data-field=artifact]')?.textContent"), (text) => /Checks failed/.test(text ?? ""), "failed evidence");
  await click(".wb-workflow-dialog button[type=submit]", "Link verification");
  await until(() => details(blueprint.id), (value) => value.verification.length === 1, "failed evidence linked");

  // Resume reruns only the unfinished stages on the same checkout.
  await click(".wb-workflow-body button", "Resume remaining tasks");
  await until(status, (value) => value === "succeeded", "resumed workflow succeeds", 90_000);
  current = await details(blueprint.id);
  const resumed = current.attempts.at(-1);
  report.resume = { attempts: current.attempts.map(({ number, state, carriedSteps }) => ({ number, state, carriedSteps })),
    steps: current.mission.tasks.map(({ key, task }) => ({ key, state: task.state, worktree: task.resource.worktreeId })), totalMs: Date.now() - started };
  assert.deepEqual(resumed.carriedSteps, ["core", "docs"]);
  assert.deepEqual(current.mission.tasks.map(({ key }) => key), ["tests", "release"]);
  const testsRun = current.mission.tasks.find(({ key }) => key === "tests").task;
  assert.equal(testsRun.resource.worktreeId, report.firstAttempt.checkouts.tests);
  report.resume.dataFlow = { coreChangeVisibleToTests: fs.readFileSync(path.join(testsRun.cwd, "src", "app.ts"), "utf8").includes("export const feature = true;"),
    testFile: fs.existsSync(path.join(testsRun.cwd, "src", "app.test.ts")), changelog: fs.existsSync(path.join(testsRun.cwd, "CHANGELOG.md")),
    docsIsolated: fs.existsSync(path.join(docsRun.cwd, "docs", "notes.md")) && !fs.existsSync(path.join(testsRun.cwd, "docs", "notes.md")),
    mainUntouched: git(project, "status", "--porcelain") === "" };
  assert(Object.values(report.resume.dataFlow).every(Boolean), JSON.stringify(report.resume.dataFlow));
  await evaluate(() => [...document.querySelectorAll(".wb-workflow-tasks li")].find((item) => item.dataset.taskKey === "tests")
    ?.querySelector("button")?.click());
  await until(() => js("document.querySelector('.wb-workflow-dialog [data-field=artifact]')?.textContent"), (text) => /Checks passed/.test(text ?? ""), "passing evidence");
  await click(".wb-workflow-dialog button[type=submit]", "Link verification");
  current = await until(() => details(blueprint.id), (value) => value.verification.length === 2, "both evidence records kept");
  report.resume.evidence = current.verification.map(({ attemptId, summary }) => ({ attemptId, ...summary }));
  report.resume.failuresKept = current.failures.map(({ taskKey, evidence }) => ({ taskKey, reason: evidence.reason }));
  // Evidence-bound: the cited read call verifies one pass; the uncited pass stays a claim.
  assert.deepEqual(report.resume.evidence.map(({ passed, failed, claimed }) => [passed, failed, claimed]), [[0, 1, 0], [1, 0, 1]]);
  assert.deepEqual(report.resume.evidence[1].checks.map(({ id, evidence, tool, taskKey }) => [id, evidence, tool ?? null, taskKey ?? null]),
    [["fixture", "bound", "read", "tests"], ["smoke", "claimed", null, null]]);
  report.resume.evidenceUi = await until(() => evaluate(() => [...document.querySelectorAll(".wb-workflow-evidence-checks li")]
    .map((item) => [item.dataset.evidence, item.querySelector("span")?.textContent, item.querySelector("small")?.textContent])),
  (rows) => rows.length === 3, "evidence rows");
  // Newest result first; the older result sits under "Earlier results".
  assert.deepEqual(report.resume.evidenceUi, [["bound", "Fixture checks", "Passed · Confirmed in the run"], ["claimed", "Manual smoke test", "Passed · No recorded evidence"],
    ["claimed", "Fixture checks", "Failed · No recorded evidence"]]);
  const evidenceLabels = await evaluate(() => ({ labels: [...document.querySelectorAll(".wb-workflow-evidence-item > p")].map((p) => p.textContent.replace(/\s+/g, " ").trim()),
    earlier: document.querySelector(".wb-workflow-earlier")?.open === false, repeated: (document.querySelector(".wb-workflow-evidence")?.textContent.match(/Checks:/g) ?? []).length }));
  assert.equal(evidenceLabels.labels.length, 2, "two evidence blocks");
  for (const label of evidenceLabels.labels) assert.match(label, /^Plan version \d+ · .+ · \d+ passed, \d+ failed/, "each result names its plan version: " + label);
  assert(evidenceLabels.earlier && evidenceLabels.repeated === 0, "the older result is collapsed and no label repeats 'Checks:' " + JSON.stringify(evidenceLabels));
  await capture("workflow-resumed.png");

  // Integrate: every completed Executor checkout becomes one reviewed change,
  // and the project changes only when it is applied.
  assert.equal(git(project, "status", "--porcelain"), "");
  await click(".wb-workflow-integration button", "Prepare integration");
  const integration = await until(() => details(blueprint.id), (value) => value.integration?.state === "ready", "integration ready", 60_000)
    .then((value) => value.integration);
  assert.deepEqual(integration.files.map(({ path: file }) => file), ["CHANGELOG.md", "docs/notes.md", "src/app.test.ts", "src/app.ts"]);
  assert.deepEqual(integration.sources, ["core, tests, release", "docs"]);
  assert.equal(git(project, "status", "--porcelain"), "", "nothing changes in the project before apply");
  report.integration = { ready: await until(() => js("document.querySelector('.wb-workflow-integration')?.innerText"),
    (text) => /Ready to apply/.test(text ?? "") && /4 files/.test(text), "integration ready in the panel") };
  await js("document.querySelector('.wb-workflow-integration')?.scrollIntoView({ block: 'center' })");
  // A6-P1-3: the integration's main action is the kit's primary button; Discard is the quiet one. The digest pair is behind Details.
  const integrationButtons = await js("[...document.querySelectorAll('.wb-workflow-integration .wb-workflow-actions button')].map((b) => [b.textContent.trim(), b.className, b.getBoundingClientRect().height >= 26])");
  assert.deepEqual(integrationButtons.map(([text, cls, tall]) => [text, /wb-btn--primary/.test(cls), /wb-btn--ghost/.test(cls), tall]),
    [["Apply to project", true, false, true], ["Discard integration", false, true, true]]);
  assert.equal(await js("document.querySelector('.wb-workflow-integration .wb-workflow-hash')?.checkVisibility() === false"), true, "digests stay inside the closed Details");
  await capture("workflow-integration-ready.png");
  await click(".wb-workflow-integration button", "Apply to project");
  await until(() => details(blueprint.id), (value) => value.integration?.state === "applied", "integration applied", 60_000);
  for (const [file, source] of [["src/app.ts", testsRun.cwd], ["src/app.test.ts", testsRun.cwd], ["CHANGELOG.md", testsRun.cwd], ["docs/notes.md", docsRun.cwd]]) {
    assert.equal(fs.readFileSync(path.join(project, file), "utf8"), fs.readFileSync(path.join(source, file), "utf8"), file);
  }
  report.integration.projectStatus = git(project, "status", "--porcelain").split("\n").sort();
  assert.equal(git(project, "diff", "--cached", "--name-only"), "", "the project index is untouched");
  const checkpoints = await js("window.beichen.listWorkbenchCheckpoints()");
  assert(checkpoints.some((entry) => entry.label === "Workflow integration · Fixture blueprint"), "a Rewind checkpoint precedes the integration");
  report.integration.applied = await until(() => js("document.querySelector('.wb-workflow-integration')?.innerText"),
    (text) => /Applied to the project/.test(text ?? ""), "applied state in the panel");
  await js("document.querySelector('.wb-workflow-integration')?.scrollIntoView({ block: 'center' })");
  await capture("workflow-integration-applied.png");

  // O09: GUARDRAILS.md pauses the second matching failure; escalation raises reasoning and the retry passes.
  await slash("/run-workflow [[script:wf-guard]] Check the README under the guardrail policy.");
  await setValue(".wb-workflow-dialog [data-field=title]", "Guarded check");
  const step = ".wb-workflow-dialog fieldset";
  await setValue(step + " [data-field=key]", "guard");
  await setValue(step + " [data-field=step-title]", "Guarded README check");
  await pick("role", "reviewer");
  await pick("model", JSON.stringify(["fixture", "executor-model"]));
  await pick("model-thinking", "low");
  await click(".wb-workflow-dialog button[type=submit]", "Save draft");
  const guarded = await until(workflows, (list) => list.some((item) => item.title === "Guarded check"), "guarded draft").then((list) => list.find((item) => item.title === "Guarded check"));
  assert.equal(guarded.guardrails.pauseAfter, 2);
  await click(".wb-workflow-body button", "Review and approve");
  await click(".wb-workflow-dialog button", "Approve this revision");
  await until(status, (value) => value === "approved", "guarded approved");
  await click(".wb-workflow-body button", "Start");
  await until(status, (value) => value === "failed", "guarded first failure", 60_000);
  await click(".wb-workflow-body button", "Retry in new worktrees");
  await until(status, (value) => value === "paused_for_decision", "guardrail pause", 60_000);
  const pausedText = await until(() => js("document.querySelector('.wb-workflow-guardrail')?.innerText"), (text) => /low → medium/.test(text ?? ""), "policy and escalation shown");
  report.guardrail = { pausedText };
  await capture("workflow-guardrail-paused.png");
  await click(".wb-workflow-guardrail button", "Raise thinking level");
  await until(() => js("document.querySelector('.wb-workflow-panel [role=status]')?.textContent"), (text) => /Thinking level raised/.test(text ?? ""), "escalated notice");
  current = await details(guarded.id);
  report.guardrail.afterEscalation = { state: current.workflow.state, thinking: current.workflow.tasks[0].model.thinkingLevel,
    decision: current.events.at(-1).detail };
  assert.equal(current.workflow.tasks[0].model.thinkingLevel, "medium");
  await click(".wb-workflow-body button", "Retry in new worktrees");
  await until(status, (value) => value === "succeeded", "escalated retry succeeds", 60_000);
  const guardRequests = provider.requests.filter((request) => request.script === "wf-guard");
  report.guardrail.requests = guardRequests.map(({ reasoningEffort, turn, step }) => ({ reasoningEffort, turn, step }));
  assert.deepEqual([...new Set(guardRequests.filter(({ turn }) => turn === 0).map(({ reasoningEffort }) => reasoningEffort))], ["low", "medium"]);
  current = await details(guarded.id);
  report.guardrail.attempts = current.attempts.map(({ number, state }) => ({ number, state }));
  report.guardrail.events = current.events.map(({ kind }) => kind);

  // Round 4: the Missions page has no inbox; a workflow waiting for its review is read and answered on the Workflows tab.
  const review = await js(`window.beichen.workflows.create({ source: "authored", title: "Inbox review", models: {}, tasks: [{ key: "look", title: "Look",
    role: "reviewer", text: "Inspect README.md", model: { provider: "fixture", modelId: "executor-model", thinkingLevel: "low" } }] })`);
  await js(shellUi.openView("Mission Control"));
  assert.equal(await js("document.querySelector('.wb-mission-inbox')"), null, "the Missions page has no inbox");
  await js(shellUi.openView("Workflows"));
  await until(() => js("[...document.querySelectorAll('.wb-workflow-nav button strong')].map((node) => node.textContent)"), (titles) => titles.includes("Inbox review"), "the review is listed on the Workflows tab");
  await capture("workflow-inbox-route.png");
  await selectWorkflow("Inbox review");
  await until(() => js("document.querySelector('.wb-workflow-body h3')?.textContent"), (text) => text === "Inbox review", "the Workflows tab opened the workflow");
  report.inboxRoute = { workflow: review.id, opened: true };

  const state = await js("window.beichen.command({type:'get_state'})");
  report.mainSessionKept = state.sessionId === mainSession;
  report.loopbackRequests = provider.requests.length;
  report.mainSessionRequests = provider.requests.filter((request) => !request.role).length;
  report.rejectedRequests = provider.rejected.length;
  report.realProviderRequests = 0;
  assert.equal(report.mainSessionRequests, 0);
  assert.equal(report.rejectedRequests, 0);
  const db = new DatabaseSync(path.join(profile, "workbench", "workflows.sqlite"), { readOnly: true });
  try { report.workflowRows = db.prepare("SELECT json_extract(definition, '$.title') AS title, state, revision FROM workflow_intents ORDER BY created_at").all(); }
  finally { db.close(); }
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, reasoningEffort, role, script, turn, step, aborted }) => ({ at, model, reasoningEffort, role, script, turn, step, aborted }));
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  app.quit();
});

// Electron ignores process.exitCode; app.exit after the app's own quit
// handlers have run is what reaches the calling shell.
app.once("quit", () => app.exit(report.ok ? 0 : 1));
