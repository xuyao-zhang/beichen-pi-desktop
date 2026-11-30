"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow, dialog, safeStorage } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");
const { pickExpression } = require("./helpers/kit-select.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_WEB_APP_QA);
assert.equal(fs.readdirSync(root).length, 0, "use an empty temporary profile");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const histories = path.join(agent, "sessions", "fixture");
const sessionData = path.join(root, "chromium");
const home = path.join(root, "home");
const appData = path.join(root, "appdata");
for (const directory of [profile, project, histories, sessionData, home, appData]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.setPath("home", home);
app.setPath("appData", appData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const first = "32e3c44e-546e-4064-bde6-d40d4ac913c3";
const second = "aede2025-263c-47f6-8714-da24e0467ae3";
const header = "Bearer disposable-web-fixture-canary-74431";
process.env.BEICHEN_WEB_SEARXNG_AUTH_FIXTURE = header;
process.env.BeIcHeN_WeB_UNUSED_TEST = "reserved generic fixture";
const report = { modelRequests: 0, searchRequests: 0, fetchRequests: 0, canaryRequests: 0,
  unexpectedAuth: 0, forbiddenNativeCommands: [], approvals: [] };
const servers = [];
const natives = [];
const sessions = [];

function history(id, title) {
  const target = path.join(histories, id + ".jsonl");
  const when = Date.now();
  const date = new Date(when).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp: date, cwd: project },
    { type: "model_change", id: "model-initial", parentId: null, timestamp: date, provider: "fixture", modelId: "web-model" },
    { type: "thinking_level_change", id: "thinking-initial", parentId: "model-initial", timestamp: date, thinkingLevel: "off" },
    { type: "message", id: "message-initial", parentId: "thinking-initial", timestamp: date,
      message: { role: "user", timestamp: when, content: [{ type: "text", text: title }] } },
  ];
  fs.writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return target;
}

async function serve(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

const spawn = children.spawn;
children.spawn = function captureWebNative(executable, args, options) {
  const child = spawn.call(this, executable, args, options);
  if (options?.cwd !== project || !args?.includes("rpc")) return child;
  const prefix = Object.keys(options.env).filter((key) => /^BEICHEN_WEB_TOOLS_/i.test(key));
  assert(!Object.values(options.env).includes(header), "secure Web credential cannot reach Pi child environment");
  const tools = args.indexOf("--tools");
  natives.push({ pid: child.pid, arguments: tools >= 0 ? args[tools + 1].split(",") : [],
    environment: Object.fromEntries(prefix.map((name) => [name, options.env[name]])) });
  const write = child.stdin.write;
  child.stdin.write = function withoutPrompts(data, ...rest) {
    const { type } = JSON.parse(String(data));
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.forbiddenNativeCommands.push(type);
      throw new Error("Web settings fixture cannot send model requests");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

async function until(read, accepts, description) {
  const deadline = Date.now() + 12_000;
  let result;
  while (Date.now() < deadline) {
    result = await read();
    if (accepts(result)) return result;
    await delay(25);
  }
  throw new Error(description + " " + JSON.stringify(result));
}

async function createNativeFixtureTools(sessionId, environment) {
  const previous = Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]]));
  Object.assign(process.env, environment);
  try {
    const pi = await import("@earendil-works/pi-coding-agent");
    const modelRuntime = await pi.ModelRuntime.create({ allowModelNetwork: false });
    const settingsManager = pi.SettingsManager.inMemory();
    const loader = new pi.DefaultResourceLoader({ cwd: project, agentDir: agent, settingsManager, noExtensions: true,
      noSkills: true, noContextFiles: true, additionalExtensionPaths: [path.resolve(__dirname, "../resources/pi-extensions/web-tools.ts")] });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await pi.createAgentSession({ cwd: project, agentDir: agent, settingsManager, modelRuntime,
      resourceLoader: loader, sessionManager: pi.SessionManager.inMemory(project, { id: sessionId }), tools: ["web_search", "web_fetch"] });
    sessions.push(session);
    await session.bindExtensions({ mode: "rpc" });
    assert.deepEqual(session.getActiveToolNames(), ["web_search", "web_fetch"]);
    assert.deepEqual(session.messages, []);
    return new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

void (async () => {
  const provider = await serve((_request, response) => { report.modelRequests++; response.writeHead(500).end(); });
  const denied = await serve((_request, response) => { report.canaryRequests++; response.end("blocked fixture"); });
  const reserved = "BEICHEN_WEB_SEARXNG_AUTH_FIXTURE";
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: {
    "reserved-web-probe": { type: "http", url: denied + "/mcp", headers: { Authorization: "${" + reserved + "}" } },
  } }));
  const origin = await serve((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/search") {
      report.searchRequests++;
      if (request.headers.authorization !== header) {
        report.unexpectedAuth++;
        response.writeHead(401).end();
        return;
      }
      assert.equal(url.searchParams.get("format"), "json");
      response.setHeader("content-type", "application/json").end(JSON.stringify({ results: [
        { url: "https://example.org/source?utm_source=fixture", title: "Configured search fixture", content: "Bounded evidence" },
      ] }));
      return;
    }
    report.fetchRequests++;
    if (request.headers.authorization) report.unexpectedAuth++;
    if (url.pathname === "/guide/redirect") { response.writeHead(302, { location: denied + "/unexpected" }).end(); return; }
    response.setHeader("content-type", "text/html").end("<main><h1>Approved Web fixture</h1><p>Observed page text.</p>" +
      "<img src='" + denied + "/embed'><script>doNotRun()</script></main>");
  });

  const show = dialog.showMessageBox;
  let denyNext = true;
  let deferredApproval;
  dialog.showMessageBox = async (window, options) => {
    if (options?.title !== "Web connection test" && options?.title !== "Web credential") return show.call(dialog, window, options);
    assert(BrowserWindow.getAllWindows().includes(window));
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert(options.detail.startsWith(origin) && !options.detail.includes(header));
    report.approvals.push(options.title);
    if (deferredApproval) {
      deferredApproval.entered.resolve();
      await deferredApproval.release.promise;
    }
    const deny = options.title === "Web connection test" && denyNext;
    if (deny) denyNext = false;
    return { response: deny ? 0 : 1, checkboxChecked: false };
  };
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project,
    surface: "codex", profile: "codex", provider: "fixture", modelId: "web-model", contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: provider + "/v1", apiKey: "fixture-not-sent",
    models: [{ id: "web-model", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  const firstFile = history(first, "First Web settings session");
  history(second, "Second Web settings session");
  process.argv.push("--capture-locale=en", "--capture-session=" + firstFile);
  require("../electron/main.cjs");
  assert.equal(process.env.BEICHEN_WEB_SEARXNG_AUTH_FIXTURE, undefined);
  assert.equal(process.env.BeIcHeN_WeB_UNUSED_TEST, undefined);
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "true production window");
  const js = (source) => window.webContents.executeJavaScript(source);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const state = () => js("window.beichen?.command({type:'get_state'})");
  await until(state, (value) => value?.sessionId === first, "scoped real foreground Pi session");
  const gpu = await app.getGPUInfo("complete");
  assert.match(gpu.auxAttributes.glRenderer, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;
  assert(safeStorage.isEncryptionAvailable());
  assert(natives[0].arguments.includes("web_search") && natives[0].arguments.includes("web_fetch"));
  const tools = await createNativeFixtureTools(first, natives[0].environment);
  const webFetch = (url) => tools.get("web_fetch").execute("fixture", { url });
  const webSearch = (query) => tools.get("web_search").execute("fixture", { query });
  assert.equal((await webSearch("unconfigured attempt")).details.issue, "not_configured");
  assert.equal((await webFetch(origin + "/guide/start")).details.issue, "origin_denied");
  assert.equal(report.searchRequests + report.fetchRequests, 0);

  const pane = ".wb-web-settings";
  const clickText = (selector, label) => until(() => evaluate((query, text) => {
    const node = [...document.querySelectorAll(query)].find((item) => item.textContent.trim() === text && item.getAttribute("aria-disabled") !== "true");
    if (node) node.click();
    return Boolean(node);
  }, selector, label), Boolean, "button " + label);
  const click = (label) => clickText(pane + " button", label);
  const notice = () => js("document.querySelector('.wb-web-settings')?.textContent");
  const settings = () => js("window.beichen.webSettings.inspect()");
  const change = (selector, value) => evaluate((query, input) => {
    const element = document.querySelector(query);
    if (element.type === "checkbox") { if (element.checked !== input) element.click(); return; }
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, input);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }, selector, value);
  assert.equal(await js("Boolean(document.querySelector('.wb-artifact-panel'))"), false);
  assert.equal(await js("Boolean(document.querySelector('.wb-browser-preview'))"), false);
  await js(shellUi.openPanel("Browser"));
  await until(() => js("Boolean(document.querySelector('.wb-browser-preview input'))"), Boolean, "existing Browser preview opens on demand");
  assert.equal(await js("window.beichen.getWorkbenchPreview()"), null);
  await js(shellUi.openPanel("Artifacts"));
  await until(() => js("Boolean(document.querySelector('.wb-artifact-panel .wb-empty'))"), Boolean, "existing Artifacts panel opens on demand");
  report.artifactsStillOpenOnDemand = true;
  // Round 4: Web tools live in Settings › Agent; the command center entry (and the old "web" tab id) opens them there.
  await until(() => evaluate(() => {
    if (!document.querySelector("dialog[open].wb-command-center")) document.querySelector(".shell-command-button")?.click();
    const option = [...document.querySelectorAll(".wb-command-option")].find((item) => item.querySelector("strong")?.textContent.trim() === "Web evidence");
    option?.click();
    return Boolean(option);
  }), Boolean, "Web evidence command");
  await until(() => js("document.querySelector('.wb-settings')?.dataset.page"), (value) => value === "agent", "Settings › Agent");
  await until(notice, (value) => value?.includes("Fetch permissions"), "real Web settings pane");
  const initial = await settings();
  assert.equal(initial.revision, 0);
  assert.deepEqual(initial.credentialAliases, ["FIXTURE"]);
  assert.equal(initial.policy.search, undefined);
  await until(() => js(pickExpression(pane + " .wb-select[aria-label='Search provider']", "searxng")), Boolean, "choose the SearXNG provider");
  // A kit select announces its current value and opens on the current row, so Enter, Enter changes nothing.
  const kit = await js(`(() => { const button = document.querySelector(${JSON.stringify(pane + " .wb-select[aria-label='Search provider']")}); const name = button.getAttribute('aria-description') ?? ''; button.focus(); button.click(); return { name, value: button.querySelector('.wb-select-value')?.textContent ?? '', attr: button.dataset.value }; })()`);
  assert(kit.value && kit.name === kit.value, "the select announces its current value (aria-description) " + JSON.stringify(kit));
  await until(() => js("document.activeElement?.dataset?.menuItem"), (value) => value === "option:" + kit.attr, "the menu opens focused on the current option");
  await js("document.activeElement.closest('[role=menu]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await change(pane + " fieldset:first-child input[type=url]", origin + "/search");
  await change(pane + " fieldset:first-child input[type=checkbox]", true);
  await click("Add origin");
  await change(pane + " .wb-web-settings-grant input[type=url]", origin);
  await change(pane + " .wb-web-settings-grant input[type=text]", "/guide");
  await change(pane + " .wb-web-settings-grant input[type=checkbox]", true);
  await click("Save Web settings");
  await until(notice, (value) => value?.includes("Web settings saved"), "saved actual scoped origins and paths");
  assert.equal(report.searchRequests + report.fetchRequests, 0);

  await until(() => js(pickExpression(pane + " fieldset:first-child label:last-of-type .wb-select", "FIXTURE")), Boolean, "choose the credential alias");
  await click("Link secure credential");
  await until(notice, (value) => value?.includes("Credential linked"), "credential stored through native authorization");
  const credentialState = await settings();
  const reference = credentialState.credentials.find((entry) => entry.label === "FIXTURE");
  assert.equal(reference.origin, origin);
  assert(!JSON.stringify(credentialState).includes(header));
  await until(() => js(pickExpression(pane + " fieldset:first-child label .wb-select", reference.id)), Boolean, "choose the credential reference");
  await click("Save Web settings");
  const configured = await until(settings, (value) => value?.policy.search?.credentialId === reference.id, "stored selected reference");
  assert.equal(configured.revision, 2);
  const database = path.join(profile, "workbench", "web-evidence", "web-tools-settings.sqlite");
  assert(!fs.readFileSync(database).includes(Buffer.from(header)));
  assert.equal(report.searchRequests + report.fetchRequests, 0);

  await click("Test search provider");
  await until(notice, (value) => value?.includes("Connection test canceled"), "declined diagnostic did not connect");
  assert.equal(report.searchRequests, 0);
  await click("Test search provider");
  await until(notice, (value) => value?.includes("Search results 1"), "explicit authenticated search diagnosed");
  assert.equal(report.searchRequests, 1);
  await change(pane + " > fieldset input[type=url]", origin + "/guide/start");
  await click("Test an approved page");
  await until(notice, (value) => value?.includes("HTTP status 200"), "explicit approved fetch diagnosed");
  assert.equal(report.fetchRequests, 1);

  deferredApproval = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const oldDiagnostic = js("window.beichen.webSettings.diagnostic({kind:'search',revision:2,locale:'en'})").then(
    () => false, (error) => /web_settings_revision_changed/.test(error.message));
  await Promise.race([deferredApproval.entered.promise, delay(6000, undefined, { ref: false }).then(() => {
    throw new Error("delayed diagnostic approval was not presented");
  })]);
  const revised = await evaluate((value) => window.beichen.webSettings.save({ revision: value.revision,
    policy: { ...value.policy, fetch: [...value.policy.fetch, { ...value.policy.fetch[0], pathPrefix: "/reference" }] } }),
  configured);
  deferredApproval.release.resolve();
  deferredApproval = undefined;
  assert.equal(await oldDiagnostic, true);
  assert.equal(report.searchRequests, 1);
  report.staleDiagnosticDeniedBeforeSending = true;

  const search = (await webSearch("approved native tool action")).details;
  assert.equal(search.ok, true);
  assert.equal(search.sources[0].url, "https://example.org/source");
  const fetched = (await webFetch(origin + "/guide/start")).details;
  assert.equal(fetched.ok, true);
  assert(fetched.text.includes("Observed page text") && !fetched.text.includes("doNotRun"));
  assert.equal((await webFetch(origin + "/unapproved")).details.issue, "path_denied");
  assert.equal((await webFetch(origin + "/guide/redirect")).details.issue, "redirect_denied");
  assert.equal(report.canaryRequests, 0);
  assert.equal(report.unexpectedAuth, 0);
  report.nativeToolEvidence = { authenticatedSearch: true, stableSourceUrl: search.sources[0].url, inertFetch: true };

  const preview = await js("window.beichen.ecosystem.preview()");
  const imported = preview.candidates.find((candidate) => candidate.kind === "mcp");
  assert(imported);
  await evaluate((revision, id) => window.beichen.ecosystem.importSelection({ revision, ids: [id] }), preview.revision, imported.id);
  const [mcp] = await js("window.beichen.ecosystem.catalog()");
  await evaluate((id, revision, name) => window.beichen.ecosystem.setServerEnabled({
    id, revision, enabled: true, environmentGrants: [name],
  }), mcp.item.id, mcp.item.revision, reserved);
  // Also exercise the reservation independently of removing inherited secrets at startup.
  process.env[reserved] = header;
  let rejected;
  try { rejected = await evaluate((id) => window.beichen.ecosystem.diagnose({ id }), mcp.item.id); }
  finally { delete process.env[reserved]; }
  assert.equal(rejected.connection, "failed");
  assert.equal(rejected.issue, "missing_environment");
  assert.equal(report.canaryRequests, 0);
  assert.equal((await webSearch("authorized Web after MCP denial")).details.ok, true);
  report.genericMcpCredentialDenied = true;
  await evaluate(() => { document.querySelector(".settings-layer")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  await until(() => js("!document.querySelector('.wb-settings')"), Boolean, "Settings closed");

  await until(() => evaluate(() => {
    const row = [...document.querySelectorAll(".wb-session-open")].find((item) => item.title.startsWith("Second Web settings session") && item.getAttribute("aria-disabled") !== "true");
    if (row) row.click();
    return Boolean(row);
  }), Boolean, "native navigation to adjacent session");
  await until(state, (value) => value?.sessionId === second, "native second session selected");
  assert.equal(natives.length, 1);
  assert.equal((await webFetch(origin + "/guide/start")).details.issue, "scope_changed");
  const liveTools = await createNativeFixtureTools(second, natives[0].environment);
  assert.equal((await liveTools.get("web_fetch").execute("fixture", { url: origin + "/guide/start" })).details.ok, true);
  assert.equal((await settings()).revision, revised.revision);
  report.sameNativeChildRebind = true;
  report.protectedCredential = true;
  // A mode change keeps the same Pi child; in Plan the host refuses every Web call, and leaving Plan offers Web again.
  const modeBeforePlan = (await js("window.beichen.bootstrap()")).config.permissionMode;
  const childrenBeforePlan = natives.length;
  const webRequestsBeforePlan = report.searchRequests + report.fetchRequests;
  await js("window.beichen.setWorkbenchPermissionMode('plan')");
  assert.equal(natives.length, childrenBeforePlan, "Plan is entered without a new Pi child");
  const planFetch = await liveTools.get("web_fetch").execute("fixture", { url: origin + "/guide/start" });
  const planSearch = await liveTools.get("web_search").execute("fixture", { query: "plan mode search" });
  assert.notEqual(planFetch.details.ok, true, "Plan refuses web_fetch");
  assert.notEqual(planSearch.details.ok, true, "Plan refuses web_search");
  assert.equal(report.searchRequests + report.fetchRequests, webRequestsBeforePlan, "no Web request leaves the app in Plan");
  await js(`window.beichen.setWorkbenchPermissionMode(${JSON.stringify(modeBeforePlan)})`);
  assert.equal(natives.length, childrenBeforePlan, "leaving Plan keeps the same Pi child");
  assert.equal((await liveTools.get("web_fetch").execute("fixture", { url: origin + "/guide/start" })).details.ok, true, "Web works again after Plan");
  report.planBlockedNativeWeb = { fetch: planFetch.details.issue ?? null, search: planSearch.details.issue ?? null, restoredMode: modeBeforePlan };
  assert.equal(report.modelRequests, 0);
  assert.deepEqual(report.forbiddenNativeCommands, []);
  report.ok = true;
})().catch((error) => { report.ok = false; report.error = error.stack; }).finally(async () => {
  for (const session of sessions) await session.dispose();
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  for (const server of servers) server.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
