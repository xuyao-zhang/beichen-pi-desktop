"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BaseWindow, WebContentsView, nativeImage } = require("electron");
const { createBrowserVerifier } = require("../electron/browser-verifier/service.cjs");
const { createBrowserVerificationRole } = require("../electron/browser-verifier/role.cjs");
const { BrowserArtifactStore } = require("../electron/browser/browser-artifacts.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_BROWSER_VERIFIER_QA);
const userData = path.join(root, "user");
const sessionData = path.join(root, "session");
const cwd = path.join(root, "fixture");
const agentDir = path.join(root, "pi-fixture");
for (const folder of [userData, sessionData, cwd, agentDir]) fs.mkdirSync(folder);
app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("window-all-closed", () => {});

const servers = [];
const workers = [];
const report = { modelRequests: 0 };
const scope = { root: cwd, sessionId: "verification-source-pi", taskId: "verification-task-fixture" };
const foreignScope = { ...scope, sessionId: "other-verification-source" };
const privateValue = "PRIVATE-FIXTURE-CANARY-7170";
const enteredValue = "Public sample 7219";
let service;
let configuredRole;

async function serve(handler, onUpgrade) {
  const server = http.createServer(handler);
  if (onUpgrade) server.on("upgrade", onUpgrade);
  servers.push(server);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

function page(body, script = "") {
  return "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><link rel=icon href=/favicon.ico>" +
    "<style>body{font:16px Arial;margin:16px;background:#f5eee4;color:#27221e}button,input,select{margin:6px}input{caret-color:transparent}" +
    "output{display:block;margin:4px}:focus{outline:none}@media(max-width:430px){body{background:#dfd4c8}}</style>" +
    // Electron does not fetch favicons itself; the page probes it as Chrome would.
    body + "<script>fetch('/favicon.ico').catch(()=>{});" + script + "</script>";
}

async function nativeWorker(environment, nativeId) {
  const extensionPath = path.resolve(__dirname, "..", "resources", "pi-extensions", "browser-verification.ts");
  const fixture = path.join(__dirname, "fixtures", "browser-verification", "worker.mjs");
  const osEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|pathext|home|lang)$/i.test(name)));
  const child = spawn(process.execPath, [fixture, nativeId, extensionPath], {
    cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...osEnvironment, ...environment, ELECTRON_RUN_AS_NODE: "1", PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
  });
  workers.push(child);
  let stderr = "";
  child.stderr.on("data", (chunk) => { if (stderr.length < 1600) stderr += chunk.toString().slice(0, 1600 - stderr.length); });
  const ready = Promise.withResolvers();
  const calls = new Map();
  let sequence = 0;
  const failed = () => {
    const error = new Error("Offline Browser worker stopped " + stderr);
    ready.reject(error);
    for (const pending of calls.values()) pending.reject(error);
    calls.clear();
  };
  child.once("error", failed);
  child.once("exit", failed);
  child.stdin.on("error", failed);
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.kind === "ready") {
      ready.resolve(message);
    } else if (message.kind === "result") {
      const pending = calls.get(message.id);
      if (!pending) return;
      calls.delete(message.id);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.result);
    }
  });
  const timeout = setTimeout(() => ready.reject(new Error("Offline Browser worker startup timed out")), 12_000);
  const state = await ready.promise.finally(() => clearTimeout(timeout));
  assert(state.pid !== process.pid && state.nativeId === nativeId);
  assert.deepEqual(state.names, ["browser_verify"]);
  return { pid: state.pid, execute(action) {
    const id = ++sequence;
    const pending = Promise.withResolvers();
    calls.set(id, pending);
    child.stdin.write(JSON.stringify({ id, action }) + "\n");
    return pending.promise;
  } };
}

async function main() {
  let otherOriginRequests = 0;
  let approvedRequests = 0;
  let approvalAllowed = false;
  let authorityReady = true;
  let revokeOnApproval = false;
  const requested = [];
  const otherOrigin = await serve((_request, response) => { otherOriginRequests++; response.end("Other owned fixture"); },
    (_request, socket) => { otherOriginRequests++; socket.destroy(); });
  let faviconProbes = 0;
  const origin = await serve((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    approvedRequests++;
    // Page errors: the favicon probe 404s on every page and is never a page error.
    if (url.pathname === "/favicon.ico") {
      faviconProbes++;
      response.writeHead(404).end();
      return;
    }
    if (url.pathname === "/api/items") {
      response.writeHead(404, { "Content-Type": "application/json" }).end("{\"error\":\"missing\"}");
      return;
    }
    if (url.pathname === "/broken") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(page("<h1>Broken fixture page</h1><output id=load aria-label='Load status'>Loading</output>" +
        "<button id=fail>Trigger failure</button><output id=after aria-label='After status'>Waiting</output>",
        "fetch('/api/items').then((r)=>{load.textContent='Loaded '+r.status});" +
        "fail.onclick=()=>{setTimeout(()=>{after.textContent='After failure'},250);throw new TypeError('Fixture page failure')};"));
      return;
    }
    if (url.pathname === "/jump-out") {
      response.writeHead(302, { Location: otherOrigin + "/crossed" }).end();
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url.pathname === "/details") {
      response.end(page("<h1>Verified detail route</h1><p>Inspect this measured layout.</p>"));
    } else if (url.pathname === "/different") {
      response.end(page("<h1>Different fixture pixels</h1><p>A deliberately changed layout.</p>"));
    } else if (url.pathname === "/private") {
      response.end(page("<h1>Protected fixture form</h1><form><label for=secret>Credential</label>" +
        "<input type=password id=secret value='" + privateValue + "'><button>Private submission</button></form>" +
        "<p data-beichen-private>" + privateValue + "</p><input type=hidden name=api_token value='" + privateValue + "'>" +
        "<p>Visible only <span hidden>" + privateValue + "</span></p>"));
    } else {
      response.end(page("<h1>Browser verification fixture</h1><button id=add>Increase counter</button>" +
        "<output id=count aria-label='Counter'>Initial counter</output>" +
        "<label for=title>Case title</label><input id=title type=text>" +
        "<output id=titleStatus aria-label='Entered case'>Waiting for title</output>" +
        "<select id=density aria-label='Density'><option>Roomy</option><option>Compact</option></select>" +
        "<output id=choice aria-label='Current density'>Roomy</output>" +
        "<button id=later>Queue change</button><output id=ready aria-label='Background status'>Waiting</output>" +
        "<output id=keyboard aria-label='Keyboard status'>Waiting</output>" +
        "<output id=visit aria-label='Partition visit'>Loading</output>" +
        "<output id=environment aria-label='Browser environment'>Loading</output>" +
        "<a href=/details>Open detail route</a><a href='" + otherOrigin + "/leaving'>Outside fixture</a>" +
        "<img width=1 height=1 alt='' src='" + otherOrigin + "/external-image'>",
      "let n=0;add.onclick=e=>count.textContent='Clicks '+(++n)+' '+(e.isTrusted?'trusted':'untrusted');" +
      "title.oninput=()=>titleStatus.textContent=title.value;density.onchange=()=>choice.textContent=density.options[density.selectedIndex].text;" +
      "later.onclick=()=>setTimeout(()=>ready.textContent='Ready later',120);" +
      "add.onkeydown=e=>{if(e.key==='Enter')keyboard.textContent=e.isTrusted?'Trusted Enter':'Untrusted Enter'};" +
      "const current=Number(localStorage.getItem('verify-count')||0)+1;localStorage.setItem('verify-count',current);visit.textContent='Visit '+current;" +
      "environment.textContent=typeof process==='undefined'&&typeof require==='undefined'&&typeof RTCPeerConnection==='undefined'?'Browser boundary ready':'Unexpected API';" +
      "fetch(" + JSON.stringify(otherOrigin + "/crossed?token=fixture-query") + ").catch(()=>{});" +
      "fetch('/jump-out').catch(()=>{});new WebSocket(" + JSON.stringify(otherOrigin.replace("http:", "ws:") + "/socket") + ");"));
    }
  });

  await app.whenReady();
  service = createBrowserVerifier({
    BaseWindow, WebContentsView, nativeImage, stateDirectory: userData,
    confirmOrigin(approval) {
      requested.push(approval);
      if (revokeOnApproval) authorityReady = false;
      return approvalAllowed;
    },
    assertScope(current) {
      return authorityReady && current.root === scope.root && [scope.sessionId, foreignScope.sessionId].includes(current.sessionId) &&
        [scope.taskId, "other-verification-task"].includes(current.taskId);
    },
  });
  await assert.rejects(service.begin({ scope, url: "https://example.invalid/" }), /loopback/);
  await assert.rejects(service.begin({ scope, url: origin + "/?token=fixture" }), /invalid_path/);
  assert.equal(requested.length, 0);
  assert.deepEqual(await service.begin({ scope, url: origin + "/" }), { cancelled: true });
  assert.equal(approvedRequests, 0);
  approvalAllowed = true;
  revokeOnApproval = true;
  await assert.rejects(service.begin({ scope, url: origin + "/" }), /scope_changed/);
  assert.equal(approvedRequests, 0);
  revokeOnApproval = false;
  authorityReady = true;
  const original = await service.begin({ scope, url: origin + "/" });
  assert.deepEqual(requested.at(-1), { scope, origin, startPath: "/" });
  const expected = process.env.BEICHEN_EXPECT_PREVIEW_GPU || "NVIDIA GeForce RTX 5080";
  const gpu = await app.getGPUInfo("complete");
  assert(gpu.auxAttributes.glRenderer.includes(expected));
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");
  report.gpu = gpu.auxAttributes.glRenderer;

  const workerId = "browser-fixture-independent-pi";
  await assert.rejects(service.attachWorker(original.id, scope, scope.sessionId), /verification_worker_unavailable/);
  const environment = await service.attachWorker(original.id, scope, workerId);
  const tool = await nativeWorker(environment, workerId);
  const wrongRole = await nativeWorker(environment, "different-native-pi");
  await assert.rejects(wrongRole.execute({ type: "snapshot" }), /unavailable in this worker session/);
  const execute = tool.execute;
  const pass = async (action) => {
    const result = await execute(action);
    assert.equal(result.passed, true, JSON.stringify(result));
    return result;
  };
  const first = (await pass({ type: "snapshot" })).snapshot;
  assert.equal(first.path, "/");
  assert(!first.controls.some((control) => control.label === "Outside fixture"));
  const id = (snapshot, name) => {
    const found = snapshot.controls.find((control) => control.label === name);
    assert.ok(found, "Missing observed browser control " + name);
    return found.target;
  };
  const check = (snapshot, name, includes) => ({ type: "assert", condition: { kind: "text", target: id(snapshot, name), includes } });
  await pass(check(first, "Browser environment", "Browser boundary ready"));
  await pass(check(first, "Partition visit", "Visit 1"));
  await pass({ type: "click", target: id(first, "Increase counter") });
  await pass(check(first, "Counter", "Clicks 1 trusted"));
  await assert.rejects(execute({ type: "fill", target: id(first, "Case title"), text: "token=" + privateValue }), /unsafe_input/);
  await pass({ type: "fill", target: id(first, "Case title"), text: enteredValue });
  await pass(check(first, "Entered case", enteredValue));
  await pass({ type: "select", target: id(first, "Density"), label: "Compact" });
  await pass(check(first, "Current density", "Compact"));
  await pass({ type: "key", key: "Enter", target: id(first, "Increase counter") });
  await pass(check(first, "Keyboard status", "Trusted Enter"));
  await pass({ type: "click", target: id(first, "Queue change") });
  await pass({ type: "wait", condition: { kind: "text", target: id(first, "Background status"), includes: "Ready later" }, timeoutMs: 1200 });
  const mobile = await pass({ type: "viewport", width: 390, height: 640, mobile: true });
  assert.deepEqual(mobile.viewport, { width: 390, height: 640, mobile: true });
  await pass({ type: "click", target: id(first, "Open detail route") });
  await pass({ type: "wait", condition: { kind: "path", path: "/details" } });
  await pass({ type: "assert", condition: { kind: "path", path: "/details" } });
  const picture = (await pass({ type: "screenshot" })).screenshot;
  assert.equal(picture.width, 390);
  assert.equal(picture.height, 640);
  await pass({ type: "assert", condition: { kind: "screenshot", baselineId: picture.id } });

  const successful = await service.finish(original.id, scope);
  assert.equal(successful.result, "passed");
  const inspected = await service.readVerification(scope, successful.id);
  assert.equal(inspected.steps.length, inspected.results.length);
  assert.equal(inspected.steps.length, successful.completedSteps);
  assert(!JSON.stringify(inspected).includes(enteredValue));
  assert(!JSON.stringify(inspected).includes(privateValue));
  assert(inspected.steps.some(({ action }) => action.type === "fill" && action.inputRequired));
  await assert.rejects(service.readVerification(foreignScope, successful.id), /verification_unavailable/);
  await assert.rejects(service.readVerification({ ...scope, taskId: "other-verification-task" }, successful.id), /verification_unavailable/);
  await assert.rejects(service.readScreenshot(foreignScope, picture.id), /verification_unavailable/);
  const capture = await service.readScreenshot(scope, picture.id);
  assert.deepEqual(capture.screenshot, picture);
  assert(Buffer.isBuffer(capture.png) && capture.png.length > 0);
  await assert.rejects(new BrowserArtifactStore(userData, cwd, scope).read(successful.id), { code: "ENOENT" });
  await assert.rejects(execute({ type: "snapshot" }), /verification_unavailable/);

  const second = await service.begin({ scope, url: origin + "/", viewport: { width: 390, height: 640, mobile: true } });
  const executeSecond = (action) => service.perform(second.id, scope, action);
  const secondSnapshot = (await executeSecond({ type: "snapshot" })).snapshot;
  assert.equal((await executeSecond(check(secondSnapshot, "Partition visit", "Visit 1"))).passed, true);
  assert.notEqual(second.id, original.id);
  assert.equal((await executeSecond({ type: "click", target: id(first, "Increase counter") })).failure, "target_unavailable");
  assert.equal((await executeSecond({ type: "navigate", path: "/different" })).passed, true);
  const mismatch = await executeSecond({ type: "assert", condition: { kind: "screenshot", baselineId: picture.id } });
  assert.equal(mismatch.failure, "assertion_failed");
  assert.notEqual(mismatch.screenshot.pixelSha256, picture.pixelSha256);
  await executeSecond({ type: "navigate", path: "/private" });
  const privatePage = (await executeSecond({ type: "snapshot" })).snapshot;
  assert(!JSON.stringify(privatePage).includes(privateValue));
  assert(!privatePage.controls.some((control) => /private submission|credential/i.test(control.label)));
  assert.equal((await executeSecond({ type: "screenshot" })).failure, "private_page");
  await assert.rejects(executeSecond({ type: "navigate", path: otherOrigin + "/" }), /invalid_path/);
  const unsuccessful = await service.finish(second.id, scope);
  assert.equal(unsuccessful.result, "failed");
  assert((await service.readVerification(scope, unsuccessful.id)).results.some(({ failure }) => failure === "private_page"));

  // A console error or a failed approved-origin request fails the run even when every step
  // passed; the favicon 404 (requested on every page) and blocked outside requests never count.
  assert.equal(successful.result, "passed");
  assert.deepEqual(inspected.diagnostics && [inspected.diagnostics.consoleErrors, inspected.diagnostics.networkFailures], [0, 0]);
  assert(inspected.diagnostics.blocked > 0, "outside requests were blocked and recorded, not counted");
  const broken = await service.begin({ scope, url: origin + "/broken" });
  const brokenStep = (action) => service.perform(broken.id, scope, action);
  assert.equal((await brokenStep({ type: "wait", condition: { kind: "page-text", includes: "Loaded 404" }, timeoutMs: 2400 })).passed, true);
  assert.equal((await brokenStep({ type: "assert", condition: { kind: "page-text", includes: "Broken fixture page" } })).passed, true);
  assert.equal((await brokenStep({ type: "assert", condition: { kind: "page-text", includes: "Never on this page" } })).failure, "assertion_failed");
  const brokenControls = (await brokenStep({ type: "snapshot" })).snapshot;
  assert.equal((await brokenStep({ type: "click", target: id(brokenControls, "Trigger failure") })).passed, true);
  assert.equal((await brokenStep({ type: "wait", condition: { kind: "page-text", includes: "After failure" }, timeoutMs: 2400 })).passed, true);
  const brokenReport = await service.finish(broken.id, scope);
  assert.equal(brokenReport.result, "failed");
  assert.deepEqual(brokenReport.diagnostics, { consoleErrors: 1, networkFailures: 1 });
  const brokenDetails = await service.readVerification(scope, brokenReport.id);
  assert.match(brokenDetails.diagnostics.console[0].message, /Fixture page failure/);
  assert.equal(brokenDetails.diagnostics.network[0].status, 404);
  assert.equal(new URL(brokenDetails.diagnostics.network[0].url).pathname, "/api/items");
  assert(!JSON.stringify(brokenDetails.diagnostics).includes("favicon"), "the favicon probe is never a page error");
  assert(brokenDetails.results.some((step) => step.errors && step.errors.console + step.errors.network > 0), "errors travel with the step that saw them");
  // Every step passing does not hide page errors.
  const quiet = await service.begin({ scope, url: origin + "/broken" });
  assert.equal((await service.perform(quiet.id, scope, { type: "wait", condition: { kind: "page-text", includes: "Loaded 404" }, timeoutMs: 2400 })).passed, true);
  await delay(150);
  const quietReport = await service.finish(quiet.id, scope);
  assert.equal(quietReport.completedSteps, quietReport.stepCount);
  assert.equal(quietReport.result, "failed");
  assert.deepEqual(quietReport.diagnostics, { consoleErrors: 0, networkFailures: 1 });
  assert(faviconProbes > 0, "the browser requested the favicon at least once");
  report.pageErrors = { broken: brokenReport.diagnostics, quietStepsPassed: quietReport.completedSteps, faviconProbes,
    console: brokenDetails.diagnostics.console[0].message, network: brokenDetails.diagnostics.network[0].url };

  const transient = await service.begin({ scope, url: origin + "/" });
  const wait = service.perform(transient.id, scope, { type: "wait", condition: { kind: "path", path: "/pending" }, timeoutMs: 2400 });
  await delay(120);
  assert.equal((await service.cancel(transient.id, scope)).result, "cancelled");
  assert.equal((await wait).failure, "cancelled");
  authorityReady = false;
  await assert.rejects(service.begin({ scope, url: origin + "/" }), /scope_changed/);
  authorityReady = true;

  const reopened = createBrowserVerifier({ BaseWindow, WebContentsView, nativeImage, stateDirectory: userData,
    confirmOrigin() { return false; }, assertScope(value) { return value.root === cwd && value.sessionId === scope.sessionId && value.taskId === scope.taskId; } });
  await reopened.readVerification(scope, successful.id);
  await reopened.dispose();

  const separateModel = await serve((_request, response) => { report.modelRequests++; response.writeHead(500).end(); });
  const modelSelection = { provider: "browser-fixture-model", modelId: "fixture-browser-only", thinkingLevel: "off" };
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({
    providers: { [modelSelection.provider]: { baseUrl: separateModel + "/v1", api: "openai-completions", apiKey: "offline-fixture",
      models: [{ id: modelSelection.modelId, name: "Fixture browser-only model", reasoning: true, contextWindow: 16_384, maxTokens: 1024 }] } },
  }));
  const inherited = "Fixture parent instruction deliberately excluded from the Browser role.\n".repeat(55);
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), inherited);
  const sdk = await import("@earendil-works/pi-coding-agent");
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false,
  });
  const configured = modelRuntime.getModel(modelSelection.provider, modelSelection.modelId);
  assert.equal(configured.baseUrl, separateModel + "/v1");
  const cli = path.resolve(__dirname, "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
  const roleTransitions = [];
  let changedModel = false;
  configuredRole = createBrowserVerificationRole({
    verifier: service,
    resolveConfiguredModel(_binding, requested) {
      const model = modelRuntime.getModel(requested.provider, requested.modelId);
      return changedModel && model ? { ...model, baseUrl: separateModel + "/changed-model" } : model;
    },
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => cli,
    resolveRoleHost: () => path.resolve(__dirname, "../electron/browser-verifier/role-host.mjs"),
    resolveVerificationExtension: () => path.resolve(__dirname, "../resources/pi-extensions/browser-verification.ts"),
    agentDirectory: () => agentDir,
    childEnvironment: () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|pathext|home|lang)$/i.test(name))), PI_OFFLINE: "1" }),
    notify(_binding, view) { roleTransitions.push(view.phase); },
  });
  const draft = { scope, url: origin + "/", selection: modelSelection, instructions: "Check the visible counter and the detail route." };
  const readyRole = await configuredRole.prepare(draft);
  assert.equal(readyRole.phase, "prepared");
  assert.notEqual(readyRole.workerSessionId, scope.sessionId);
  assert.deepEqual(readyRole.selection, modelSelection);
  assert.deepEqual(readyRole.tools, ["browser_verify"]);
  assert.equal(readyRole.seededMessages, 0);
  assert(readyRole.systemPromptBytes > 0 && readyRole.systemPromptBytes < 1500);
  assert.throws(() => configuredRole.status(readyRole.id, foreignScope), /unavailable/);
  const rolePid = configuredRole.slots.get(readyRole.id).transport.pid;
  assert.notEqual(rolePid, process.pid);
  const nativeState = await configuredRole.slots.get(readyRole.id).transport.command({ type: "get_state" });
  assert.equal(nativeState.sessionFile, undefined);
  assert.equal(nativeState.messageCount, 0);
  await service.perform(readyRole.id, scope, { type: "snapshot" });
  const roleCancelled = await configuredRole.cancel(readyRole.id, scope);
  report.roleCancelSample = roleCancelled;
  assert.equal(roleCancelled.phase, "cancelled");
  assert.equal(roleCancelled.report.result, "cancelled");
  assert.throws(() => process.kill(rolePid, 0), { code: "ESRCH" });
  assert.throws(() => configuredRole.start(readyRole.id, scope), /unavailable/);
  const stale = await configuredRole.prepare(draft);
  changedModel = true;
  const staleStart = await configuredRole.start(stale.id, scope);
  assert.equal(staleStart.phase, "failed");
  assert.equal(staleStart.issue, "browser_role_model_changed");
  changedModel = false;
  const revoked = await configuredRole.prepare(draft);
  const revokedPid = configuredRole.slots.get(revoked.id).transport.pid;
  authorityReady = false;
  const cancellationLimit = Date.now() + 4000;
  while (configuredRole.status(revoked.id, scope).phase !== "cancelled" && Date.now() < cancellationLimit) await delay(45);
  const revokedResult = configuredRole.status(revoked.id, scope);
  assert.equal(revokedResult.phase, "cancelled");
  assert.equal(revokedResult.issue, "browser_role_scope_changed");
  assert.equal(revokedResult.report.result, "cancelled");
  assert.throws(() => process.kill(revokedPid, 0), { code: "ESRCH" });
  authorityReady = true;
  assert.equal(fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8"), inherited);
  assert.equal(report.modelRequests, 0);
  report.configuredRole = { workerPid: rolePid, systemPromptBytes: readyRole.systemPromptBytes,
    seededMessages: readyRole.seededMessages, activeTools: readyRole.tools, nativeSessionFile: false,
    selectedModel: readyRole.selection, transitions: roleTransitions, nativeProcessStopped: true, staleStartDenied: true,
    revokedScopeStoppedWorker: true };
  assert.equal(otherOriginRequests, 0);
  report.scope = { actualWorker: workerId, workerPid: tool.pid, hostPid: process.pid,
    ownerSession: scope.sessionId, projectAndTaskBound: true, wrongNativeRoleDenied: true,
    replayParametersOmitted: true, otherOriginRequests, newPartitionVisit: 1, actualApprovalChecks: requested.length };
  report.positive = successful;
  report.negative = unsuccessful;
  report.screenshot = { width: picture.width, height: picture.height, id: picture.id, changedPixelsVerified: true };
  report.ok = true;
}

void main().catch((error) => { report.ok = false; report.error = error.stack; }).finally(async () => {
  await Promise.all(workers.map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
    child.stdin.end();
    if (await Promise.race([exited, delay(1500, false)]) === false) child.kill();
  }));
  await configuredRole?.dispose();
  await service?.dispose();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
