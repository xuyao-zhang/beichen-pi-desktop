import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

import { extractInlineThinkText } from "../resources/pi-extensions/think-normalizer.ts";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");

const { PiStderrReader } = require("../electron/context-report.cjs");
const { createPiBackendClass } = require("../electron/ipc/pi-backend.cjs");
const { installReceiptsDomain } = require("../electron/receipts/desktop.cjs");
const { installWave4Domains } = require("../electron/wave4-registry.cjs");
const { createPrivacyGate, setActivePrivacyGate, getActivePrivacyGate } = require("../electron/local-compute/privacy-gate.cjs");
const { createAuthAndModelsService } = require("../electron/ipc/auth-and-models.cjs");
const { createModelRouter } = require("../electron/workbench/model-router.cjs");
const { GitHubPublicationService } = require("../electron/git-publish/github.cjs");
const { registerDocumentIpc } = require("../electron/documents/ipc.cjs");
const { DocumentService } = require("../electron/documents/document-service.cjs");
const { installAmbientDesktopDomain } = require("../electron/ambient/desktop.cjs");
const { createQuickChatController } = require("../electron/ambient/quick-chat.cjs");
const { buildEditorArgs } = require("../electron/ambient/external-editors.cjs");
const { installSkillDistillerDomain } = require("../electron/skill-distiller/desktop.cjs");
const { installBranchDagDomain } = require("../electron/branch-dag/desktop.cjs");
const { inspectContextSnapshot } = require("../electron/context-xray/inspector.cjs");
const { installContextXrayDomain } = require("../electron/context-xray/desktop.cjs");
const { installLocalComputeDomain } = require("../electron/local-compute/desktop.cjs");
const { createCanvasProtocolRegistry } = require("../electron/artifacts/canvas-bridge.cjs");
const { registerWindowAndShellIpc } = require("../electron/ipc/window-ipc.cjs");
const { installMemoryDomain } = require("../electron/memory/desktop.cjs");
const { registerReviewIpc } = require("../electron/workbench/review-ipc.cjs");

async function tempDir(t, prefix = "beichen-v2-sec-") {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    for (let i = 0; i < 4; i++) {
      try {
        await fsp.rm(dir, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  });
  return dir;
}

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.stdin = new EventEmitter();
  child.stdin.write = (_data, cb) => { cb?.(null); return true; };
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => true;
  return child;
}

function createTestPiBackendClass({ spawnImpl, readAppSettings, piAgentDir } = {}) {
  return createPiBackendClass({
    app: { isPackaged: false },
    path,
    process,
    spawn: spawnImpl || (() => makeFakeChild()),
    EventEmitter,
    setTimeout,
    clearTimeout,
    ROOT_DIR: ROOT,
    PI_BASE_RPC_ARGS: ["--mode", "rpc", "--no-approve"],
    CONTEXT_SCOPE_COMMANDS: new Set(["switch_session"]),
    GOVERNED_RUN_COMMANDS: new Set(["prompt"]),
    POLICY_COMMAND: "beichen-policy",
    POLICY_REQUIRED: "policy_required",
    POWERSHELL_TOOL: "beichen_powershell",
    RULES_COMMAND: "beichen-rules",
    RULES_REQUIRED: "rules_required",
    OPERATOR_COMMAND: "beichen-operator",
    COMPOSER_COMMAND: "beichen-composer",
    DIAGNOSTIC_TAIL_LINES: 10,
    PiStderrReader,
    allowsContextReports: () => true,
    normalizeContextPolicy: (v) => v || "auto",
    normalizeContextTarget: () => 0,
    normalizePermissionMode: (v) => v || "auto",
    hasNativePermissionPolicy: () => true,
    workspaceToolsEnabled: (cfg) => cfg.surface === "codex" && cfg.routeTier === "full",
    createRendererEventCoalescer: (send) => ({ send }),
    searchToolsEnvironment: (env) => ({ ...env }),
    buildSystemPrompt: () => "sys",
    getProfile: () => ({ contextMode: "standard", recommendedThinking: "off" }),
    pathsEqual: (a, b) => a === b,
    stopChild: async () => {},
    unpackedPath: (p) => p,
    applyCustomApiEnvironment: () => {},
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => "pi-cli.js",
    resolveContextExtension: () => "ctx.ts",
    resolveWorkspaceExtension: () => "ws.ts",
    resolvePermissionExtension: () => "perm.ts",
    resolveRulesExtension: () => "rules.ts",
    resolveArtifactExtension: () => "art.ts",
    resolveMcpExtension: () => "mcp.ts",
    resolveOperatorExtension: () => "op.ts",
    resolveComposerExtension: () => "comp.ts",
    workspaceStateDirectory: () => os.tmpdir(),
    rulesRuntimeOptions: () => ({ stateDir: os.tmpdir() }),
    sessionDatabasePath: () => path.join(os.tmpdir(), "sessions.db"),
    artifactDatabasePath: () => path.join(os.tmpdir(), "artifacts.db"),
    resolveSandboxHelper: () => "",
    pluginPiContributions: () => ({ key: "", tools: [], args: [] }),
    getProjectEnvironment: () => ({ trustArgs: () => [] }),
    getWorktreeArchiveIpc: () => ({ wake() {} }),
    readAppSettings,
    PI_AGENT_DIR: piAgentDir,
  });
}

test("1. Review Comments IPC wiring passes getDatabasePath and executes cleanly", async (t) => {
  const src = fs.readFileSync(path.join(ROOT, "electron", "ipc", "domain-wiring.cjs"), "utf8");
  assert.match(src, /registerReviewIpc\(\{[\s\S]*?getDatabasePath:\s*\(\)\s*=>\s*path\.join\(app\.getPath\("userData"\),\s*"workbench",\s*"review-comments\.sqlite"\)/);

  const dir = await tempDir(t);
  const dbPath = path.join(dir, "sessions.sqlite");
  const handlers = new Map();
  const dispose = registerReviewIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    recordForEvent: () => ({
      closed: false,
      window: { isDestroyed: () => false },
      config: { cwd: dir, surface: "codex", routeTier: "full" },
    }),
    getDatabasePath: () => dbPath,
  });
  t.after(() => dispose());

  const comments = await handlers.get("workbench:review-comments-all")({}, {});
  assert.ok(Array.isArray(comments));
});

test("2. PiBackend.onStderr streams complete lines, wave4 deduplicates receipts, and local/failed/aborted statuses are accurate", async (t) => {
  const dir = await tempDir(t);
  const child = makeFakeChild();
  const PiBackend = createTestPiBackendClass({ spawnImpl: () => child });
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, payload) => sent.push({ ch, payload }) } };
  const record = {
    closed: false,
    window: win,
    config: { cwd: dir, surface: "codex", routeTier: "full", provider: "beichen-custom-local1", modelId: "qwen3-32b" },
  };
  const backend = new PiBackend(win, record.config);
  record.backend = backend;

  const receipts = installReceiptsDomain({
    userData: dir,
    readAppSettings: () => ({
      customApis: [{ providerId: "beichen-custom-local1", modelId: "qwen3-32b", baseUrl: "http://127.0.0.1:18080/v1" }],
    }),
  });
  t.after(() => receipts.dispose());

  const binding = receipts.bindBackend(record, backend);
  t.after(() => binding.close());
  backend.start();

  // Emit split chunks across line boundaries
  child.stderr.emit("data", "BEICHEN_CONTEXT_REPORT {\"v\":2,\"prefix");
  child.stderr.emit("data", "StabilityPct\":94.5}\nBEICHEN_RELIABILITY_EVENT {\"type\":\"tool-repaired\",\"toolName\":\"edit\",\"stages\":[\"json\"]}\n");
  child.stderr.emit("data", "BEICHEN_RELIABILITY_EVENT {\"type\":\"loop-tripped\",\"kind\":\"identical\",\"toolName\":\"edit\",\"summary\":\"loop\"}\n");
  assert.equal(sent.some((e) => e.ch === "reliability:loop-tripped"), true);

  // Successful local loopback turn
  const okReceipt = receipts.recordTurn(record, { turnId: "t-ok" });
  assert.equal(okReceipt.origin.kind, "local");
  assert.equal(okReceipt.origin.isLocal, true);
  assert.equal(okReceipt.status, "passed");
  assert.equal(okReceipt.kvStabilityPct, 94.5);
  assert.equal(okReceipt.repairs.length, 2);

  // HTTP 500 error turn
  receipts.observeEvent(record, { type: "agent_start" });
  receipts.observeEvent(record, { type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "HTTP 500 Internal Server Error" } });
  const failReceipt = receipts.recordTurn(record, { turnId: "t-500" });
  assert.equal(failReceipt.status, "failed");
  assert.equal(failReceipt.specGuard.status, "fail");
  assert.equal(failReceipt.origin.isLocal, true);

  // Aborted turn
  receipts.observeEvent(record, { type: "agent_start" });
  receipts.observeEvent(record, { type: "message_end", message: { role: "assistant", stopReason: "aborted" } });
  const abortReceipt = receipts.recordTurn(record, { turnId: "t-abort" });
  assert.equal(abortReceipt.status, "aborted");
  assert.equal(abortReceipt.specGuard.status, "warn");

  // Wave4 registry deduplication: turn_end must NOT record a receipt; only agent_settled records one
  const wave4Dir = await tempDir(t, "beichen-w4-dedup-");
  const w4 = installWave4Domains({
    ipcMain: { handle() {}, removeHandler() {} },
    userData: wave4Dir,
    readAppSettings: () => ({ customApis: [{ providerId: "beichen-custom-local1", baseUrl: "http://localhost:11434/v1" }] }),
    rootDir: ROOT,
  });
  t.after(() => w4.dispose());
  w4.observeEvent(record, backend, "pi:event", { type: "agent_start" });
  w4.observeEvent(record, backend, "pi:event", { type: "turn_end", message: { role: "assistant", stopReason: "stop" } });
  assert.equal(w4.receipts.getReceipts(`cwd:${require("node:crypto").createHash("sha256").update(dir).digest("hex").slice(0, 12)}`).length, 0);
  w4.observeEvent(record, backend, "pi:event", { type: "agent_settled" });
  assert.equal(w4.receipts.getReceipts(`cwd:${require("node:crypto").createHash("sha256").update(dir).digest("hex").slice(0, 12)}`).length, 1);
});

test("3. 5-Way Air-Gapped mode blocks cloud models, injects env on Chat/Light, filters router, locks sandbox, and blocks GitHub/OAuth", async (t) => {
  const dir = await tempDir(t);
  const prevGate = getActivePrivacyGate();
  const gate = createPrivacyGate({
    filePath: path.join(dir, "privacy.json"),
    modeFilePath: path.join(dir, "privacy-live.json"),
    initialMode: "air-gapped",
    registerGlobal: true,
  });
  t.after(() => {
    gate.dispose();
    if (prevGate) setActivePrivacyGate(prevGate);
  });

  // 3a. PiBackend.start() blocks cloud models & allows local loopback models + injects BEICHEN_PRIVACY_MODE* on Chat & Light
  const spawnedEnvs = [];
  const PiBackend = createTestPiBackendClass({
    spawnImpl: (_exe, _args, opts) => {
      spawnedEnvs.push(opts.env);
      return makeFakeChild();
    },
    readAppSettings: () => ({
      customApis: [
        { providerId: "beichen-custom-local", modelId: "qwen3", baseUrl: "http://127.0.0.1:11434/v1" },
        { providerId: "beichen-custom-cloud", modelId: "gpt-5", baseUrl: "https://api.openai.com/v1" },
      ],
    }),
  });
  const win = { isDestroyed: () => false, webContents: { send() {} } };

  const cloudBackend = new PiBackend(win, { cwd: dir, surface: "codex", routeTier: "full", provider: "anthropic", modelId: "claude-sonnet-4-5" });
  assert.throws(() => cloudBackend.start(), (err) => err.code === "airgap_cloud_model_blocked");

  const cloudCustomBackend = new PiBackend(win, { cwd: dir, surface: "codex", routeTier: "full", provider: "beichen-custom-cloud", modelId: "gpt-5" });
  assert.throws(() => cloudCustomBackend.start(), (err) => err.code === "airgap_cloud_model_blocked");

  // Chat surface & Light route must still receive BEICHEN_PRIVACY_MODE & BEICHEN_PRIVACY_MODE_FILE
  const chatBackend = new PiBackend(win, { cwd: dir, surface: "chatgpt", routeTier: "full", provider: "beichen-custom-local", modelId: "qwen3" });
  chatBackend.start();
  const lightBackend = new PiBackend(win, { cwd: dir, surface: "codex", routeTier: "light", provider: "ollama", modelId: "qwen3:8b" });
  lightBackend.start();
  assert.equal(spawnedEnvs.length, 2);
  for (const env of spawnedEnvs) {
    assert.equal(env.BEICHEN_PRIVACY_MODE, "air-gapped");
    assert.equal(env.BEICHEN_PRIVACY_MODE_FILE, path.join(dir, "privacy-live.json"));
  }

  // Switching to cloud model after start must block prompt/steer/follow_up
  chatBackend.config.provider = "openai";
  chatBackend.config.modelId = "gpt-5";
  await assert.rejects(() => chatBackend.command({ type: "prompt", message: "hello" }), (err) => err.code === "airgap_cloud_model_blocked");
  await assert.rejects(() => chatBackend.command({ type: "steer", message: "hi" }), (err) => err.code === "airgap_cloud_model_blocked");
  await assert.rejects(() => chatBackend.command({ type: "follow_up", message: "next" }), (err) => err.code === "airgap_cloud_model_blocked");

  // 3b. auth-and-models blocks setRuntimeModel, performBackendRestart, and auth:login for cloud models
  const authHandlers = new Map();
  const authService = createAuthAndModelsService({
    ipcMain: { handle: (ch, fn) => authHandlers.set(ch, fn) },
    crypto: require("node:crypto"),
    AbortController,
    AbortSignal,
    CUSTOM_PROVIDER_PREFIX: "beichen-custom-",
    normalizeCustomApiInput: (v) => v,
    normalizeContextPolicy: (v) => v,
    normalizeContextTarget: (v) => v,
    permissionPreferences: { requireSelectableMode: (_s, m) => m, resolveStartupMode: () => ({ mode: "auto" }), rememberMode: (s) => s },
    selectModelKeepingThinking: async () => ({ state: {}, levels: [] }),
    selectThinkingLevel: async () => ({ state: {}, levels: [] }),
    isActiveTask: () => false,
    pathsEqual: (a, b) => a === b,
    windows: new Map(),
    pendingAuthPrompts: new Map(),
    recordForEvent: () => ({ config: { cwd: dir, provider: "ollama", modelId: "qwen3" }, window: win }),
    isShuttingDown: () => false,
    getWorkbenchRuntime: () => null,
    getPluginHost: () => null,
    ensureBackend: () => chatBackend,
    makeBackend: () => chatBackend,
    getModelRuntime: async () => { throw new Error("should not reach runtime in air-gap"); },
    clearModelRuntime: () => {},
    readAppSettings: () => ({ customApis: [] }),
    writeAppSettings: (fn) => fn({}),
    customApiEntries: () => [],
    publicCustomApi: (x) => x,
    encryptCustomApiKey: (x) => x,
    syncCustomModelsFile: () => {},
    applyCustomApiEnvironment: () => {},
    getPiDefaults: () => ({ provider: "ollama", modelId: "qwen3" }),
    visibleProfileId: (p) => p,
    openExternalSafely: () => false,
    closeSideChatForRecord: () => {},
    revokeAssistScope: () => {},
    revokeRecordDomains: async () => {},
  });
  authService.registerAuthIpc();

  const rec = { closed: false, config: { cwd: dir, provider: "ollama", modelId: "qwen3" }, window: win };
  await assert.rejects(() => authService.setRuntimeModel(rec, "anthropic", "claude-sonnet-4-5"), (err) => err.code === "airgap_cloud_model_blocked");
  await assert.rejects(() => authService.performBackendRestart(rec, { provider: "openai", modelId: "gpt-5" }), (err) => err.code === "airgap_cloud_model_blocked");
  await assert.rejects(() => authHandlers.get("auth:login")({}, "anthropic", "oauth"), (err) => err.code === "airgap_auth_blocked");

  // 3c. Model router calls filterRouteCandidates
  let filterCalls = 0;
  const spyGate = {
    isAirGapped: () => true,
    filterRouteCandidates: (list) => {
      filterCalls += 1;
      return gate.filterRouteCandidates(list);
    },
  };
  const router = createModelRouter({ getPrivacyGate: () => spyGate });
  router.saveConfig({
    enabled: true,
    routes: { main: { provider: "anthropic", modelId: "claude-sonnet-4-5" } },
    fallbacks: [{ provider: "ollama", modelId: "qwen3:8b" }],
  });
  const routed = router.resolveRoute({ purpose: "main", primary: { provider: "openai", modelId: "gpt-5" } });
  assert.ok(filterCalls >= 1);
  assert.equal(routed.target?.provider, "ollama");

  // 3d. GitHub REST rejects in Air-Gapped mode
  const gh = new GitHubPublicationService({ store: {}, credentials: {} });
  await assert.rejects(() => gh.rest.request({ owner: "xuyao-zhang", repo: "beichen-pi-desktop" }, "/pulls", "tok"), /airgap_network_blocked/);

  // 3e. Sandbox network policy locked in project-env/desktop.cjs & powershell-host.cjs
  assert.equal(gate.resolveSandboxNetwork("internet-client"), "blocked");
  const projectEnvSrc = fs.readFileSync(path.join(ROOT, "electron", "project-env", "desktop.cjs"), "utf8");
  assert.match(projectEnvSrc, /resolveSandboxNetwork\(input\.policy\)/);
  const psHostSrc = fs.readFileSync(path.join(ROOT, "electron", "workbench", "powershell-host.cjs"), "utf8");
  assert.match(psHostSrc, /resolveSandboxNetwork\(grant\.policy\)/);
  assert.match(psHostSrc, /resolveSandboxNetwork\(network\)/);
});

test("4. documents:attach-universal rejects ungranted external paths and UNC paths, allows picker-granted paths", async (t) => {
  const root = await tempDir(t, "beichen-doc-ws-");
  const outside = await tempDir(t, "beichen-doc-out-");
  const insideFile = path.join(root, "inside.txt");
  const outsideFile = path.join(outside, "secret.txt");
  await fsp.writeFile(insideFile, "inside content\n", "utf8");
  await fsp.writeFile(outsideFile, "outside secret\n", "utf8");

  const service = new DocumentService();
  t.after(() => service.close());

  const handles = new Map();
  const dispose = registerDocumentIpc({
    ipcMain: { handle: (name, fn) => handles.set(name, fn), removeHandler: (name) => handles.delete(name) },
    dialog: {
      async showOpenDialog() {
        return { canceled: false, filePaths: [outsideFile] };
      },
    },
    recordForEvent: () => ({
      closed: false,
      config: { cwd: root, surface: "codex", routeTier: "full" },
      window: { isDestroyed: () => false, webContents: { id: 42 } },
    }),
    createService: () => service,
  });
  t.after(() => dispose());

  // Inside workspace works
  const okInside = await handles.get("documents:attach-universal")({ sender: { id: 42 } }, { paths: [insideFile] });
  assert.equal(okInside.items.length, 1);

  // Ungranted outside file MUST fail
  await assert.rejects(
    () => handles.get("documents:attach-universal")({ sender: { id: 42 } }, { paths: [outsideFile] }),
    /document_path_outside_workspace/,
  );

  // UNC path MUST fail
  await assert.rejects(
    () => handles.get("documents:attach-universal")({ sender: { id: 42 } }, { paths: ["\\\\evil.local\\share\\leak.txt"] }),
    /document_path_invalid/,
  );

  // After user explicitly picks the outside file, attach succeeds for that sender
  const picked = await handles.get("documents:pick-files")({ sender: { id: 42 } });
  assert.deepEqual(picked, [outsideFile]);
  const okPicked = await handles.get("documents:attach-universal")({ sender: { id: 42 } }, { paths: [outsideFile] });
  assert.equal(okPicked.items.length, 1);
  assert.match(okPicked.items[0].content, /outside secret/);
});

test("5. Cold-start beichen:// deep links skip about:blank priming and flush on real app load", async (t) => {
  const dir = await tempDir(t);
  const wc = new EventEmitter();
  let currentUrl = "about:blank";
  let loading = true;
  const delivered = [];
  wc.getURL = () => currentUrl;
  wc.isLoading = () => loading;
  wc.send = (ch, payload) => delivered.push({ ch, payload });

  const win = { isDestroyed: () => false, webContents: wc };
  const domain = installAmbientDesktopDomain({
    app: { setAsDefaultProtocolClient: () => true, on() {}, removeListener() {} },
    BrowserWindow: null,
    globalShortcut: null,
    ipcMain: null,
    userData: dir,
    windows: new Map([[1, { closed: false, window: win }]]),
  });
  t.after(() => domain.dispose());

  assert.equal(domain.handleDeepLink("beichen://settings/models"), true);
  assert.equal(delivered.length, 0);

  // Priming about:blank finishes -> must NOT flush or detach!
  loading = false;
  wc.emit("did-finish-load");
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(delivered.length, 0);
  assert.equal(wc.listenerCount("did-finish-load"), 1);

  // Real app URL finishes loading -> flushes and detaches!
  currentUrl = "file:///app/dist/index.html";
  wc.emit("did-finish-load");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].ch, "ambient:deep-link");
  assert.equal(wc.listenerCount("did-finish-load"), 0);
});

test("6. <think> parser handles unclosed inline backticks and unclosed code fences without losing final reply", () => {
  const backtickRes = extractInlineThinkText("<think>check `foo\n\ndone</think>\nFinal answer here.");
  const thinking = backtickRes.segments.filter((s) => s.type === "thinking").map((s) => s.text).join("");
  const text = backtickRes.segments.filter((s) => s.type === "text").map((s) => s.text).join("");
  assert.match(thinking, /check `foo/);
  assert.match(thinking, /done/);
  assert.equal(text, "Final answer here.");

  const fenceRes = extractInlineThinkText("<think>inspect:\n```ts\nconst x = 1;\n</think>\nFinal fence answer.");
  const fThink = fenceRes.segments.filter((s) => s.type === "thinking").map((s) => s.text).join("");
  const fText = fenceRes.segments.filter((s) => s.type === "text").map((s) => s.text).join("");
  assert.match(fThink, /const x = 1;/);
  assert.equal(fText, "Final fence answer.");
});

test("7. Quick-Chat BrowserWindow installs will-navigate guard and primes about:blank", async (t) => {
  const dir = await tempDir(t);
  const loadCalls = [];
  let willNavigateHandler = null;

  class FakeQuickWin extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.visible = false;
      this.webContents = {
        setWindowOpenHandler: () => {},
        on: (ev, fn) => { if (ev === "will-navigate") willNavigateHandler = fn; },
        getURL: () => "file:///app/dist/index.html?mode=quick-chat",
      };
    }
    loadURL(url) { loadCalls.push(["loadURL", url]); return Promise.resolve(); }
    loadFile(file, opts) { loadCalls.push(["loadFile", file, opts]); return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    setAlwaysOnTop() {}
    destroy() { this.destroyed = true; }
  }

  const ctrl = createQuickChatController({
    app: { isReady: () => true, isPackaged: false },
    BrowserWindow: FakeQuickWin,
    globalShortcut: { register: () => true, unregister() {} },
    userData: dir,
    preloadPath: path.join(dir, "preload.cjs"),
    distIndexPath: path.join(dir, "index.html"),
  });
  t.after(() => ctrl.dispose());

  ctrl.toggle();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(typeof willNavigateHandler, "function");
  assert.equal(loadCalls[0][0], "loadURL");
  assert.equal(loadCalls[0][1], "about:blank");
  assert.equal(loadCalls[1][0], "loadFile");

  let prevented = false;
  willNavigateHandler({ preventDefault() { prevented = true; } }, "https://evil.example/phish");
  assert.equal(prevented, true);
});

test("8. Skill Distiller respects record.uiLocale (zh) for distilled skills", async (t) => {
  const dir = await tempDir(t);
  const handlers = new Map();
  const record = {
    uiLocale: "zh",
    config: { cwd: dir },
    window: { isDestroyed: () => false, webContents: { send() {} } },
  };
  const domain = installSkillDistillerDomain({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    recordForEvent: () => record,
    piAgentDir: dir,
  });
  t.after(() => domain.dispose());

  const distilled = await handlers.get("skill-distiller:distill")({}, {
    entries: [
      { id: "1", type: "message", message: { role: "user", content: [{ type: "text", text: "修复构建脚本并运行测试" }] } },
      { id: "2", type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "package.json" } }] } },
      { id: "3", type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "{}" }] } },
      { id: "4", type: "message", message: { role: "assistant", content: [{ type: "text", text: "已完成修复并验证通过。" }] } },
    ],
  });
  assert.match(distilled.markdown, /适用场景|执行步骤|工作流/);
});

test("9. branch-dag:prune rejects when session is streaming or compacting and routes through workbench.replace", async (t) => {
  const dir = await tempDir(t);
  const sessionFile = path.join(dir, "session.jsonl");
  const entries = [
    { type: "message", id: "m1", parentId: null, timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }] } },
    { type: "message", id: "m2", parentId: "m1", timestamp: "2026-12-04T10:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "branch a" }] } },
    { type: "message", id: "m3", parentId: "m1", timestamp: "2026-12-04T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "branch b" }] } },
  ];
  await fsp.writeFile(
    sessionFile,
    [JSON.stringify({ type: "session", id: "s1", cwd: dir }), ...entries.map((e) => JSON.stringify(e))].join("\n") + "\n",
    "utf8",
  );

  let isStreaming = true;
  let replaceCalls = 0;
  const handlers = new Map();
  const backend = {
    command: async (cmd) => {
      if (cmd.type === "get_state") return { sessionId: "s1", sessionFile, isStreaming, isCompacting: false };
      if (cmd.type === "get_entries") return { entries, leafId: "m3" };
      return {};
    },
  };
  const record = { closed: false, backend, config: { cwd: dir }, window: { isDestroyed: () => false, webContents: { send() {} } } };
  const domain = installBranchDagDomain({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    recordForEvent: () => record,
    getWorkbench: () => ({
      life: () => ({ session: { id: "s1", path: sessionFile } }),
      readState: async () => ({ sessionId: "s1", sessionFile, isStreaming, isCompacting: false }),
      replace: async (_rec, op) => { replaceCalls += 1; return op(); },
    }),
  });
  t.after(() => domain.dispose());

  const inspected = await handlers.get("branch-dag:inspect")({});
  const inactiveNode = inspected.nodes.find((n) => !n.active);
  assert.ok(inactiveNode, "expected an inactive sibling branch node");

  await assert.rejects(() => handlers.get("branch-dag:prune")({}, inactiveNode.id), /branch_dag_session_busy/);
  assert.equal(replaceCalls, 0);

  isStreaming = false;
  const pruned = await handlers.get("branch-dag:prune")({}, inactiveNode.id);
  assert.equal(pruned.ok, true);
  assert.equal(replaceCalls, 1);
});

test("10. main.cjs keeps line budget, defers wave domains to whenReady, disposes wave2/4 in release, and avoids will-quit exit masking", () => {
  const src = fs.readFileSync(path.join(ROOT, "electron", "main.cjs"), "utf8");
  const lines = src.split(/\r?\n/).length;
  assert.ok(lines < 1500, `main.cjs line count ${lines} must stay < 1500`);
  assert.match(src, /app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!primaryInstance\) return;\s*installWaveDomains\(\);/);
  assert.doesNotMatch(src, /app\.on\("will-quit",\s*\(\)\s*=>\s*\{[\s\S]*?app\.exit/);
  assert.match(src, /app\.on\("quit",\s*\(_event,\s*exitCode\)\s*=>\s*\{[\s\S]*?app\.exit/);
  const releaseBlock = src.slice(src.indexOf("release: ["), src.indexOf("quit: () =>"));
  assert.match(releaseBlock, /wave2Domains\?\.dispose\(\)/);
  assert.match(releaseBlock, /wave4Domains\?\.dispose\(\)/);
});

test("11. Context X-Ray localizes Zone 0 and Zone 1 assistant reply for zh locale", () => {
  const entries = [
    { id: "u1", type: "message", message: { role: "user", content: [{ type: "text", text: "你好" }] } },
    { id: "a1", type: "message", message: { role: "assistant", content: [] } },
  ];
  const zh = inspectContextSnapshot({ sessionId: "s1", entries, locale: "zh" });
  assert.equal(zh.blocks[0].title, "系统规则与排序后的工具定义");
  assert.equal(zh.blocks[2].title, "助手回复");

  const en = inspectContextSnapshot({ sessionId: "s1", entries, locale: "en" });
  assert.equal(en.blocks[0].title, "System rules & sorted tool schemas");
  assert.equal(en.blocks[2].title, "Assistant reply");
});

test("12. P2 hygiene: radar-adopt tracks managedCustomProviderIds + clearModelRuntime, canvas-bridge 400, UNC show-item, explorer arg, memory/xray cwd, package.json version", async (t) => {
  const dir = await tempDir(t);
  const piDir = path.join(dir, "pi-agent");
  let settings = { customApis: [], managedCustomProviderIds: [] };
  let clearedRuntime = 0;

  // 12a. local-compute:radar-adopt
  const lc = installLocalComputeDomain({
    userData: dir,
    piAgentDir: piDir,
    readAppSettings: () => settings,
    writeAppSettings: (fn) => { settings = fn(settings); return settings; },
    clearModelRuntime: () => { clearedRuntime += 1; },
  });
  t.after(() => lc.dispose());
  const adopted = await lc.radar.adopt({
    engine: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelId: "qwen3:8b",
    name: "Qwen3 8B",
    contextWindow: 32768,
  });
  assert.equal(adopted.ok, true);
  assert.ok(settings.managedCustomProviderIds.includes(adopted.providerId));
  assert.equal(clearedRuntime, 1);

  // 12b. canvas-bridge malformed URI -> HTTP 400
  const bridge = createCanvasProtocolRegistry();
  const res = await bridge.handleRequest(new Request("beichen-canvas://local/artifact/%E0%A4%A/1?cid=c1&nonce=abcdef1234567890"));
  assert.equal(res.status, 400);

  // 12c. shell:show-item rejects UNC paths
  const winHandlers = new Map();
  let shown = null;
  registerWindowAndShellIpc({
    app: { getVersion: () => "2.0.0" },
    dialog: {},
    ipcMain: { handle: (ch, fn) => winHandlers.set(ch, fn) },
    powerSaveBlocker: { start: () => 1, stop() {} },
    shell: { showItemInFolder: (p) => { shown = p; } },
    fs,
    path,
    process,
    PI_AGENT_DIR: piDir,
    SECURITY_NOTICE_VERSION: 1,
    OVERLAY_COLOR: {},
    windows: new Map(),
    recordForEvent: () => ({}),
    logsDirectory: () => dir,
    scratchFolder: () => dir,
    readAppSettings: () => ({}),
    writeAppSettings: () => {},
  });
  assert.equal(winHandlers.get("shell:show-item")({}, "\\\\evil.host\\share\\file.txt"), false);
  assert.equal(winHandlers.get("shell:show-item")({}, "//evil.host/share/file.txt"), false);
  assert.equal(shown, null);
  assert.equal(winHandlers.get("shell:show-item")({}, dir), true);
  assert.equal(shown, dir);

  // 12d. external-editors Explorer single /select,<path> arg
  assert.deepEqual(buildEditorArgs("explorer", { realPath: "C:\\My Folder\\a,b.ts", isDirectory: false }), ["/select,C:\\My Folder\\a,b.ts"]);

  // 12e. memory & context-xray ignore forged input.cwd
  const memHandlers = new Map();
  const memDomain = installMemoryDomain({
    ipcMain: { handle: (ch, fn) => memHandlers.set(ch, fn), removeHandler: (ch) => memHandlers.delete(ch) },
    userData: dir,
    rootDir: ROOT,
    recordForEvent: () => ({ config: { cwd: dir } }),
  });
  t.after(() => memDomain.dispose());
  const savedMem = memHandlers.get("memory:save")({}, {
    scope: "project",
    cwd: path.join(os.tmpdir(), "forged-other-repo"),
    title: "Real CWD",
    content: "Must bind to record cwd",
  });
  assert.equal(savedMem.projectKey.length > 0, true);
  const listedForged = memHandlers.get("memory:list")({}, { scope: "project", cwd: path.join(os.tmpdir(), "forged-other-repo") });
  const listedItems = Array.isArray(listedForged) ? listedForged : listedForged?.nodes;
  assert.equal(listedItems.length, 1);

  const xrayHandlers = new Map();
  let seenHybridCwd = null;
  const xrayDomain = installContextXrayDomain({
    ipcMain: { handle: (ch, fn) => xrayHandlers.set(ch, fn), removeHandler: (ch) => xrayHandlers.delete(ch) },
    userData: dir,
    recordForEvent: () => ({ config: { cwd: dir }, uiLocale: "zh" }),
    getWave2Domains: () => ({ memory: { hybridSearch: ({ cwd }) => { seenHybridCwd = cwd; return []; } } }),
  });
  t.after(() => xrayDomain.dispose());
  await xrayHandlers.get("context-xray:hybrid-memory")({}, { cwd: path.join(os.tmpdir(), "forged-cwd"), query: "test" });
  assert.equal(seenHybridCwd, dir);

  // 12f. Version references read 2.0.0 from package.json (no hardcoded 1.9.0)
  for (const rel of [
    "electron/ecosystem/mcp-connection.cjs",
    "electron/plugins/scaffold-ipc.cjs",
    "electron/plugins/scaffold.cjs",
  ]) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(content, /["']1\.9\.0["']/, `${rel} should not hardcode 1.9.0`);
  }

  // 12g. composer-suggestion.ts keeps KV-7 local skip by default and allows explicit BEICHEN_COMPOSER_SUGGESTION_FORCE=1 opt-in
  const composerSuggestionSrc = fs.readFileSync(path.join(ROOT, "resources", "pi-extensions", "composer-suggestion.ts"), "utf8");
  assert.equal((composerSuggestionSrc.match(/BEICHEN_COMPOSER_SUGGESTION_FORCE !== "1" && isLocalModelEndpoint/g) || []).length, 2);
  const { createComposerAssist } = require("../electron/composer-assist/service.cjs");
  const prevForce = process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE;
  try {
    delete process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE;
    const assist = createComposerAssist({ stateDir: dir, resolveScope: () => null, readTimeline: async () => null });
    assert.equal(Object.hasOwn(assist.suggestionEnvironment(true), "BEICHEN_COMPOSER_SUGGESTION_FORCE"), false);
    process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE = "1";
    assert.equal(assist.suggestionEnvironment(true).BEICHEN_COMPOSER_SUGGESTION_FORCE, "1");
  } finally {
    if (prevForce === undefined) delete process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE;
    else process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE = prevForce;
  }
});
