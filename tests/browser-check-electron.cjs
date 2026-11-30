"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Windows desktop acceptance for browser_check. Real Electron, the real main
// session's Pi RPC with the browser-check extension, the real isolated verifier
// browser, a project-declared loopback dev server, and a counted loopback
// scripted provider. Proves: the Agent gets bounded console/network/screenshot
// evidence; the favicon probe is never a page error; the person approves the
// origin once per session; Stop during a check cancels the browser run and no
// model request follows; Plan mode refuses interactions; the Browser
// verification panel lists the run with a Page errors view in both themes.
//
//   BEICHEN_BROWSER_CHECK_QA=<new empty temp folder named beichen-browser-check-qa-*> electron tests/browser-check-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, dialog } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { contrastAudit } = require("./fixtures/visual-audit.cjs");

const qaRoot = process.env.BEICHEN_BROWSER_CHECK_QA;
if (!qaRoot || !fs.existsSync(qaRoot) || !/^beichen-browser-check-qa-/.test(path.basename(qaRoot)) || fs.readdirSync(qaRoot).length) {
  process.stderr.write("Set BEICHEN_BROWSER_CHECK_QA to a new empty folder named beichen-browser-check-qa-*\n");
  process.exit(1);
}
const root = fs.realpathSync.native(qaRoot);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const screens = path.join(root, "screens");
const report = { startedAt: new Date().toISOString(), screenshots: [], approvals: [], siteRequests: [] };
const git = (...args) => children.execFileSync("git", ["-C", project, ...args], { windowsHide: true, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } });

for (const directory of [profile, project, agent, screens, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) fs.mkdirSync(directory, { recursive: true });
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

let site;
let siteOrigin;
const page = (body, script) => "<!doctype html><meta charset=utf-8><title>Inventory fixture</title>" +
  "<style>body{font:16px Arial;margin:16px;background:#f5eee4;color:#27221e}</style>" + body +
  "<script>fetch('/favicon.ico').catch(()=>{});" + script + "</script>";

// One Pi session, several turns: each turn picks its step from the latest [[script:name]] marker.
const turns = {
  // No URL: the project's declared dev server is checked.
  check: ({ stepInTurn }) => stepInTurn === 0
    ? { delay: 50, tool: { id: "call-check", name: "browser_check", arguments: { actions: [
      { type: "click", label: "Load items" }, { type: "wait", text: "Loaded 404", timeoutMs: 2500 }, { type: "expect", text: "Inventory" }] } } }
    : { delay: 50, text: "The inventory page reports errors." },
  again: ({ stepInTurn }) => stepInTurn === 0
    ? { delay: 50, tool: { id: "call-again", name: "browser_check", arguments: { url: siteOrigin + "/fixed",
      actions: [{ type: "expect", text: "All good" }] } } }
    : { delay: 50, text: "The fixed page is clean." },
  stop: ({ stepInTurn }) => stepInTurn === 0
    ? { delay: 50, tool: { id: "call-stop", name: "browser_check", arguments: { url: siteOrigin + "/slow",
      actions: [{ type: "wait", text: "Never appears", timeoutMs: 3000 }, { type: "wait", text: "Never appears", timeoutMs: 3000 },
        { type: "wait", text: "Never appears", timeoutMs: 3000 }] } } }
    : { delay: 50, text: "This reply must never be requested." },
  plan: ({ stepInTurn }) => stepInTurn === 0
    ? { delay: 50, tool: { id: "call-plan", name: "browser_check", arguments: { url: siteOrigin + "/fixed", actions: [{ type: "click", label: "Load items" }] } } }
    : { delay: 50, text: "Plan mode only reads pages." },
};
const scripts = { session: (info) => turns[info.lastScript]?.(info) ?? { text: "Unscripted turn." } };

async function until(read, accepts, label, timeout = 45_000) {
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
  site = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    report.siteRequests.push(url.pathname);
    if (url.pathname === "/favicon.ico" || url.pathname === "/api/items") { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url.pathname === "/fixed") response.end(page("<h1>All good</h1><button>Load items</button>", ""));
    else if (url.pathname === "/slow") response.end(page("<h1>Slow page</h1>", ""));
    else response.end(page("<h1>Inventory</h1><button id=load>Load items</button><output id=state aria-label='Load state'>Idle</output>",
      "load.onclick=async()=>{const r=await fetch('/api/items');state.textContent='Loaded '+r.status;" +
      "if(!r.ok)setTimeout(()=>{throw new TypeError('Items failed to render')},0)};"));
  });
  await new Promise((resolve, reject) => site.once("error", reject).listen(0, "127.0.0.1", resolve));
  siteOrigin = "http://127.0.0.1:" + site.address().port;

  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "inventory-fixture", private: true,
    scripts: { dev: "vite --host 127.0.0.1 --port " + site.address().port } }, null, 2) + "\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  provider = await startScriptedProvider({ scripts, defaultScript: "session" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "main-model", name: "main-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "main-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "main-model", thinkingLevel: "off", contextPolicy: "off",
      permissionMode: "auto" } }));

  // The person's origin approval: the native dialog is answered here and counted.
  const nativeModal = dialog.showMessageBox;
  dialog.showMessageBox = async (window, options) => {
    if (options?.title !== "Browser check") return nativeModal.call(dialog, window, options);
    assert(BrowserWindow.getAllWindows().includes(window));
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    report.approvals.push({ detail: options.detail, message: options.message, buttons: options.buttons });
    return { response: 1, checkboxChecked: false };
  };

  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const click = (selector, label) => until(() => evaluate((query, text) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && item.offsetParent !== null &&
      (text === null || item.textContent.trim() === text || item.textContent.trim().startsWith(text)));
    element?.click();
    return Boolean(element);
  }, selector, label ?? null), Boolean, "click " + selector + " " + label);
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await delay(120);
    const file = path.join(screens, name);
    fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(file);
  };
  const state = () => js("window.beichen.command({ type: 'get_state' })");
  const mainRequests = () => provider.requests.filter((request) => !request.role);
  const idle = (count, label) => until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount && mainRequests().length >= count, label, 60_000);
  const send = async (text) => {
    await until(() => evaluate((value) => {
      const field = document.querySelector("main.wb-conversation textarea");
      if (!field || field.disabled) return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }, text), Boolean, "composer");
    await click("main.wb-conversation button.send-button", null);
  };

  await until(() => js("typeof window.beichen?.command === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), Boolean, "preload");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  // 1. The declared dev server, operated by label: page errors fail the check.
  await send("[[script:check]] Check the inventory page.");
  await idle(2, "the first check turn");
  const first = mainRequests();
  assert(first.every((request) => request.tools.includes("browser_check")), "the main session offers browser_check");
  const evidence = first[1].lastToolResult;
  report.firstResult = evidence;
  assert.match(evidence, new RegExp("^Browser check failed: " + siteOrigin.replace(/[.:/]/g, "\\$&") + "/ \\(recording [a-z0-9-]+\\)\\."));
  assert.match(evidence, /Checked the project's declared dev server/);
  assert.match(evidence, /Steps: 1 snapshot passed; 2 click "Load items" passed; 3 wait passed; 4 assert passed; 5 snapshot passed; 6 screenshot passed/);
  assert.match(evidence, /Console errors \(1\):\n- Uncaught TypeError: Items failed to render/);
  assert.match(evidence, new RegExp("Failed requests \\(1\\):\\n- 404 " + siteOrigin.replace(/[.:/]/g, "\\$&") + "/api/items"));
  assert.match(evidence, /Screenshots: [a-z0-9-]+ \d+×\d+/);
  assert.doesNotMatch(evidence, /favicon/i, "the favicon probe is never a page error");
  assert(Buffer.byteLength(evidence) < 4096, "bounded tool result");
  assert(report.siteRequests.includes("/favicon.ico"), "the page did probe its favicon");
  assert.equal(report.approvals.length, 1);
  assert.equal(report.approvals[0].detail.split("\n")[0], siteOrigin + "/");
  assert.match(report.approvals[0].message, /^Allow the agent to open and check this local address/);

  // 2. Same origin, same session: not asked again, and a clean page passes.
  await send("[[script:again]] Check the fixed page.");
  await idle(4, "the second check turn");
  const second = mainRequests()[3].lastToolResult;
  report.secondResult = second;
  assert.match(second, /^Browser check passed: .*\/fixed /);
  assert.match(second, /No console errors or failed requests\./);
  assert.equal(report.approvals.length, 1, "an approved origin is not asked again in the same session");

  // 3. Stop during a check: the browser run is cancelled and no model request follows.
  const before = provider.requests.length;
  const slowHits = () => report.siteRequests.filter((value) => value === "/slow").length;
  await send("[[script:stop]] Wait on the slow page.");
  await until(() => slowHits(), (value) => value > 0, "the slow page opened in the verifier");
  await delay(300);
  await click(".composer.streaming .send-button.stop", null);
  await until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount, "Stop settled", 20_000);
  await delay(2500);
  assert.equal(provider.requests.length, before + 1, "no model request after Stop");
  const runs = await js("window.beichen.browserVerification.list()");
  report.runs = runs.map(({ result, startPath, diagnostics }) => ({ result, startPath, diagnostics }));
  const stopped = runs.find((run) => run.startPath === "/slow");
  assert.equal(stopped?.result, "cancelled", "Stop cancelled the browser run");

  // 4. The Browser verification panel lists the Agent's runs with their page errors.
  await js(shellUi.openPanel("Browser verification"));
  await click(".wb-browser-verification button", "Saved verification runs");
  await click(".wb-browser-verification li button", "Failed · 1 console errors · 1 failed requests");
  const errors = await until(() => js("document.querySelector('.wb-browser-verification-errors')?.innerText ?? ''"),
    (value) => value.includes("Items failed to render"), "page errors view");
  report.panel = errors;
  assert.match(errors, /Page errors/);
  assert.match(errors, /1 console errors · 1 failed requests/);
  assert.match(errors, /404 · HTTP 404/);
  assert.match(errors, /\/api\/items/);
  assert.doesNotMatch(errors, /favicon/i);
  assert.equal(await js("document.querySelector('.wb-browser-verification-errors').getAttribute('aria-label')"), "Page errors");
  assert.equal(await js("document.querySelector('.wb-browser-verification-errors [role=status]')?.textContent.startsWith('1 console errors')"), true);
  report.contrast = {};
  for (const tone of ["charcoal", "parchment"]) {
    if (await js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone") !== tone) {
      await js(shellUi.toggleTone());
      await until(() => js("document.querySelector('[data-workbench-tone]')?.dataset.workbenchTone"), (value) => value === tone, tone);
      await delay(250);
    }
    await js("document.querySelector('.wb-browser-verification-errors').scrollIntoView({ block: 'center' })");
    // The dock pane fades in from .55 opacity; measure the settled pane.
    await until(() => js("(() => { let o = 1; for (let n = document.querySelector('.wb-browser-verification-errors'); n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; })()"),
      (value) => value === 1, "settled pane opacity", 5000);
    const audit = await js("(" + contrastAudit.toString() + ")('.wb-browser-verification-errors')");
    report.contrast[tone] = { measured: audit.measured, minimum: audit.minimum, failures: audit.failures };
    assert(audit.measured >= 4, tone + " measured " + audit.measured);
    assert.deepEqual(audit.failures, [], tone + " contrast");
    // A saved run wraps inside the pane: nothing in the panel reaches past the panel's own right edge.
    const overflow = await js(`(() => { const root = document.querySelector('.wb-browser-verification'); const edge = root.getBoundingClientRect().right;
      return { scroll: root.scrollWidth - root.clientWidth, past: [...root.querySelectorAll('textarea, select, button, li, code')].filter((node) => node.getBoundingClientRect().right > edge + 1).map((node) => node.tagName) }; })()`);
    assert(overflow.scroll <= 1 && overflow.past.length === 0, tone + " browser verification pane overflows: " + JSON.stringify(overflow));
    assert.equal(await js("getComputedStyle(document.querySelector('.wb-browser-verification-run li')).listStyleType"), "none", "run rows have no bullets");
    await capture("browser-check-panel-" + tone + ".png");
  }

  // 4b. The same saved run in Chinese: the rows wrap inside the pane and no English label stays behind.
  await js(shellUi.setLanguage("zh"));
  await until(() => js("document.documentElement.lang || document.querySelector('.wb-browser-verification')?.closest('[lang]')?.lang || ''"), (value) => /^zh/.test(value), "Chinese UI");
  await delay(400);
  if (!await js("Boolean(document.querySelector('.wb-browser-verification-run li'))")) await click("section.wb-browser-verification-run[aria-label] > button", null);
  await until(() => js("Boolean(document.querySelector('.wb-browser-verification-run li'))"), Boolean, "saved runs listed in Chinese");
  await delay(300);
  const zhRows = await js("[...document.querySelectorAll('.wb-browser-verification-run li button')].map((node) => node.textContent.trim())");
  report.zhRows = zhRows;
  assert(zhRows.length > 0 && zhRows.every((value) => /[一-鿿]/.test(value) && !/console errors|failed requests/.test(value)), "run rows are Chinese " + JSON.stringify(zhRows));
  const zhOverflow = await js(`(() => { const root = document.querySelector('.wb-browser-verification'); const edge = root.getBoundingClientRect().right;
    return { scroll: root.scrollWidth - root.clientWidth, past: [...root.querySelectorAll('textarea, select, button, li, code')].filter((node) => node.getBoundingClientRect().right > edge + 1).map((node) => node.tagName) }; })()`);
  assert(zhOverflow.scroll <= 1 && zhOverflow.past.length === 0, "zh browser verification pane overflows: " + JSON.stringify(zhOverflow));
  await capture("browser-check-panel-zh-runs.png");
  await click(".wb-browser-verification-run li button", "失败");
  await until(() => js("Boolean(document.querySelector('.wb-browser-verification-errors'))"), Boolean, "page errors view in Chinese");
  await js("document.querySelector('.wb-browser-verification-errors').scrollIntoView({ block: 'center' })");
  await delay(300);
  await capture("browser-check-panel-zh.png");
  await js(shellUi.setLanguage("en"));
  await delay(300);

  // 5. Plan mode: observing is allowed, operating the page is refused by the host.
  await js("window.beichen.setWorkbenchPermissionMode('plan')");
  await until(state, (value) => value && !value.isStreaming, "Plan backend", 30_000);
  const planStart = mainRequests().length;
  await send("[[script:plan]] Try to operate the page in Plan mode.");
  await idle(planStart + 2, "the Plan turn");
  const planResult = mainRequests().at(-1).lastToolResult;
  report.planResult = planResult;
  assert.match(planResult, /browser_check_plan_mode/);
  assert.equal(git("status", "--porcelain"), "", "browser checks changed nothing in the project");
  report.loopbackRequests = provider.requests.length;
  assert.equal(provider.rejected.length, 0);
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  report.requestLog = provider?.requests.map(({ at, model, role, script, stepInTurn, step }) => ({ at, model, role, script, stepInTurn, step }));
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  site?.closeAllConnections?.();
  site?.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
