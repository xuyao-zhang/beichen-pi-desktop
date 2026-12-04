import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createPrivacyGate, setActivePrivacyGate } = require("../electron/local-compute/privacy-gate.cjs");
const { installLocalComputeDomain } = require("../electron/local-compute/desktop.cjs");
const { buildCloudEscalationPreview, distillLocalContextChunk } = require("../electron/local-compute/cascade.cjs");
const { normalizeCustomApiInput } = require("../electron/custom-api.cjs");
const { createModelRouter } = require("../electron/workbench/model-router.cjs");
const { SideChatService } = require("../electron/side-chat/runtime.cjs");
const { createWebToolsService } = require("../electron/web-tools/service.cjs");
const { McpGateway } = require("../electron/ecosystem/mcp-gateway.cjs");
const { createModeChannels } = require("../electron/workbench/permission-mode-channel.cjs");
const { POWERSHELL_TOOL } = require("../electron/workbench/permissions.cjs");
import workbenchPermissions from "../resources/pi-extensions/workbench-permissions.ts";

test("5-Way Fail-Closed Air-Gapped Privacy Shield penetration test (VETO-4)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-airgap-"));
  const modeFile = path.join(dir, "privacy-mode-live.json");
  const gate = createPrivacyGate({
    filePath: path.join(dir, "privacy-mode.json"),
    modeFilePath: modeFile,
    initialMode: "air-gapped",
    registerGlobal: true,
  });
  t.after(() => {
    gate.dispose();
    setActivePrivacyGate(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(gate.getMode(), "air-gapped");
  assert.equal(gate.isAirGapped(), true);

  // =========================================================================
  // PENETRATION LOCK 1: Non-loopback model requests & silent cloud fallback
  // =========================================================================
  assert.equal(
    gate.assertModelAllowed({ provider: "anthropic", modelId: "claude-sonnet-4-5", baseUrl: "https://api.anthropic.com" }).allowed,
    false,
  );
  assert.equal(
    gate.assertModelAllowed({ provider: "beichen-custom-1", modelId: "qwen3:32b", baseUrl: "http://127.0.0.1:11434/v1" }).allowed,
    true,
  );

  // ModelRouter MUST strip cloud fallbacks & refuse cloud primary in Air-Gapped mode!
  const router = createModelRouter({ getPrivacyGate: () => gate });
  router.saveConfig({
    enabled: true,
    routes: { fast_query: { provider: "openai", modelId: "gpt-4.1-mini" } },
    fallbacks: [{ provider: "anthropic", modelId: "claude-sonnet-4-5" }],
  });
  await assert.rejects(
    () => router.executeWithFallback(
      { purpose: "fast_query", primary: { provider: "anthropic", modelId: "claude-sonnet-4-5", baseUrl: "https://api.anthropic.com" } },
      async () => "MUST_NOT_RUN",
    ),
    (err) => err?.code === "airgap_cloud_model_blocked",
  );

  // SideChatService MUST fail closed when parent & routes are cloud-only in Air-Gapped mode!
  const sideChat = new SideChatService({
    modelRouter: router,
    async openTransport() {
      throw new Error("MUST_NOT_OPEN_CLOUD_TRANSPORT");
    },
  });
  t.after(() => sideChat.dispose());
  const cloudRecord = {
    closed: false,
    window: { isDestroyed: () => false },
    config: { surface: "codex", routeTier: "full", cwd: dir },
    backend: {
      async command(cmd) {
        if (cmd.type === "get_state") {
          return {
            sessionId: "s-airgap-1",
            thinkingLevel: "off",
            model: { provider: "anthropic", id: "claude-sonnet-4-5", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" },
          };
        }
        return { leafId: null, entries: [] };
      },
    },
  };
  await assert.rejects(() => sideChat.open(cloudRecord), /side_chat_airgap_blocked/);

  // =========================================================================
  // PENETRATION LOCK 2: web_search & web_fetch disabled at service + Pi boundary
  // =========================================================================
  const webService = createWebToolsService({
    assertScope: () => true,
    readPolicy: () => ({
      fetch: [{ origin: "https://docs.example.com", pathPrefix: "/", loopback: false }],
      search: { provider: "searxng", endpoint: "https://search.example.com/search", origin: "https://search.example.com", loopback: false },
    }),
    privacyGate: gate,
  });
  t.after(() => webService.dispose());

  const validScope = { root: dir, sessionId: "s-airgap-1" };
  const fetchRes = await webService.fetch(validScope, { url: "https://docs.example.com/guide" });
  assert.equal(fetchRes.ok, false, "web_fetch must fail closed in Air-Gapped mode");
  assert.equal(fetchRes.issue, "airgap_blocked");

  const searchRes = await webService.search(validScope, { query: "beichen pi" });
  assert.equal(searchRes.ok, false, "web_search must fail closed in Air-Gapped mode");
  assert.equal(searchRes.issue, "airgap_blocked");

  // =========================================================================
  // PENETRATION LOCK 3: AppContainer network: blocked + Pi tool_call gate
  // =========================================================================
  assert.equal(gate.resolveSandboxNetwork("internet-client"), "blocked");
  assert.equal(gate.resolveSandboxNetwork("blocked"), "blocked");

  // Also test Pi extension `workbench-permissions.ts` live air-gap enforcement!
  const channels = createModeChannels(path.join(dir, "modes"));
  const modeCh = channels.open("auto");
  t.after(() => modeCh.close());
  modeCh.write({ mode: "auto", sessionId: "s-airgap-ext" });

  const prevEnv = {
    ws: process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE,
    db: process.env.BEICHEN_WORKBENCH_SESSION_DATABASE,
    helper: process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER,
    mode: process.env.BEICHEN_WORKBENCH_PERMISSION_MODE,
    ch: process.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL,
    pm: process.env.BEICHEN_PRIVACY_MODE,
    pmf: process.env.BEICHEN_PRIVACY_MODE_FILE,
  };
  process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE = path.join(dir, "ws-state");
  process.env.BEICHEN_WORKBENCH_SESSION_DATABASE = path.join(dir, "sessions.sqlite");
  process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER = path.join(dir, "helper.exe");
  process.env.BEICHEN_WORKBENCH_PERMISSION_MODE = "auto";
  process.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL = modeCh.file;
  process.env.BEICHEN_PRIVACY_MODE = "air-gapped";
  process.env.BEICHEN_PRIVACY_MODE_FILE = modeFile;
  t.after(() => {
    for (const [key, envName] of [
      ["ws", "BEICHEN_WORKBENCH_WORKSPACE_STATE"],
      ["db", "BEICHEN_WORKBENCH_SESSION_DATABASE"],
      ["helper", "BEICHEN_WORKBENCH_SANDBOX_HELPER"],
      ["mode", "BEICHEN_WORKBENCH_PERMISSION_MODE"],
      ["ch", "BEICHEN_WORKBENCH_PERMISSION_CHANNEL"],
      ["pm", "BEICHEN_PRIVACY_MODE"],
      ["pmf", "BEICHEN_PRIVACY_MODE_FILE"],
    ]) {
      if (prevEnv[key] === undefined) delete process.env[envName];
      else process.env[envName] = prevEnv[key];
    }
  });

  const extHandlers = new Map();
  let activeTools = ["read", "web_search", "web_fetch", POWERSHELL_TOOL];
  await workbenchPermissions({
    on(name, fn) {
      if (!extHandlers.has(name)) extHandlers.set(name, []);
      extHandlers.get(name).push(fn);
    },
    registerTool() {},
    registerCommand() {},
    getActiveTools: () => [...activeTools],
    setActiveTools: (next) => { activeTools = [...next]; },
  });

  const toolCallHandler = extHandlers.get("tool_call")[0];
  const extCtx = {
    mode: "rpc",
    hasUI: true,
    cwd: dir,
    sessionManager: { getSessionId: () => "s-airgap-ext", getBranch: () => [] },
    ui: { confirm: async () => true, setStatus() {} },
  };
  const webBlock1 = await toolCallHandler({ toolCallId: "tc-1", toolName: "web_search", input: { query: "test" } }, extCtx);
  assert.equal(webBlock1?.block, true, "Pi tool_call gate blocks web_search in Air-Gapped mode");
  const webBlock2 = await toolCallHandler({ toolCallId: "tc-2", toolName: "web_fetch", input: { url: "https://example.com" } }, extCtx);
  assert.equal(webBlock2?.block, true, "Pi tool_call gate blocks web_fetch in Air-Gapped mode");

  // =========================================================================
  // PENETRATION LOCK 4: Remote HTTP MCP servers blocked (stdio & loopback OK)
  // =========================================================================
  const remoteItem = {
    id: "mcp-remote-1",
    kind: "mcp",
    transport: "streamable-http",
    endpointOrigin: "https://mcp.remote.example.com",
    enabled: true,
    revision: 1,
  };
  const loopbackItem = {
    id: "mcp-local-1",
    kind: "mcp",
    transport: "streamable-http",
    endpointOrigin: "http://127.0.0.1:9001",
    enabled: true,
    revision: 1,
  };
  const stdioItem = {
    id: "mcp-stdio-1",
    kind: "mcp",
    transport: "stdio",
    enabled: true,
    revision: 1,
  };

  assert.equal(gate.assertMcpServerAllowed(remoteItem).allowed, false);
  assert.equal(gate.assertMcpServerAllowed(loopbackItem).allowed, true);
  assert.equal(gate.assertMcpServerAllowed(stdioItem).allowed, true);

  const fakeStore = {
    item(id) {
      if (id === "mcp-remote-1") return remoteItem;
      if (id === "mcp-local-1") return loopbackItem;
      return stdioItem;
    },
    server(id) {
      const item = this.item(id);
      return {
        item,
        config: {
          transport: item.transport,
          url: item.endpointOrigin ? `${item.endpointOrigin}/mcp` : undefined,
          connectTimeoutMs: 1000,
          callTimeoutMs: 1000,
          toolPolicy: { allow: null, deny: [] },
        },
        toolGrants: new Map([["ping", "fp1"]]),
      };
    },
    setServerEnabled() {
      throw new Error("MUST_NOT_ENABLE_REMOTE_MCP");
    },
    list: () => [remoteItem, loopbackItem, stdioItem],
    toolGrants: () => new Map(),
  };

  const gateway = new McpGateway({ store: fakeStore, credentials: {}, privacyGate: gate });
  t.after(() => gateway.close());

  await assert.rejects(
    () => gateway.setServerEnabled("mcp-remote-1", { enabled: true }, {}),
    /airgap_remote_mcp_blocked/,
  );
  assert.throws(
    () => gateway.open(fakeStore.server("mcp-remote-1"), {}),
    /airgap_remote_mcp_blocked/,
  );

  // =========================================================================
  // PENETRATION LOCK 5: Cloud/relay presets hidden & remote custom APIs blocked
  // =========================================================================
  assert.equal(gate.shouldHideCloudPresets(), true);
  assert.throws(
    () => normalizeCustomApiInput({
      name: "Cloud Relay",
      baseUrl: "https://api.baimeow.icu/v1",
      api: "openai-completions",
      modelId: "kimi-k3-max",
    }, { privacyGate: gate }),
    /Air-Gapped|loopback/i,
  );
  // Loopback custom API still succeeds in Air-Gapped mode!
  const localCustom = normalizeCustomApiInput({
    name: "Local Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    api: "openai-completions",
    modelId: "qwen3:14b",
  }, { privacyGate: gate });
  assert.equal(localCustom.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(localCustom.useApiKey, false);

  // Cloud escalation preview MUST fail closed in Air-Gapped mode!
  const blockedPreview = buildCloudEscalationPreview({
    privacyMode: "air-gapped",
    targetModel: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
    files: [{ path: "src/secret.ts", content: "const key = 123;" }],
  });
  assert.equal(blockedPreview.allowed, false);
  assert.equal(blockedPreview.blockedReason, "airgap_escalation_blocked");

  // Hybrid mode produces transparent outbound file/token/cost preview + MinionS local pre-distill!
  const hybridPreview = buildCloudEscalationPreview({
    privacyMode: "hybrid",
    targetModel: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
    files: [{ path: "src/app.ts", content: "export function main() { return 1; }\n".repeat(40) }],
    prompt: "Review concurrency safety",
  });
  assert.equal(hybridPreview.allowed, true);
  assert.equal(hybridPreview.outboundFiles.length, 1);
  assert.ok(hybridPreview.estimatedTokens > 0);
  assert.ok(hybridPreview.estimatedCostUsd > 0);

  const bigCode = Array.from({ length: 120 }, (_, i) => i % 10 === 0 ? `export function fn${i}() {` : `  const v${i} = ${i};`).join("\n");
  const distilled = distillLocalContextChunk(bigCode, 120);
  assert.ok(distilled.distilledTokens < distilled.originalTokens);
  assert.ok(distilled.ratio > 1);
});

test("installLocalComputeDomain registers all frozen Wave 4 IPC channels, binds Pi env, and disposes cleanly", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-lc-domain-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));

  const handlers = new Map();
  const broadcasts = [];
  const ipcMain = {
    handle(ch, fn) { handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
  };
  const fakeWindow = {
    closed: false,
    window: {
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => broadcasts.push({ ch, payload }) },
    },
  };

  let appSettings = { customApis: [] };
  const domain = installLocalComputeDomain({
    ipcMain,
    userData,
    piAgentDir: path.join(userData, "pi-agent"),
    windows: new Map([[1, fakeWindow]]),
    readAppSettings: () => appSettings,
    writeAppSettings: (fn) => { appSettings = fn(appSettings); },
  });

  for (const ch of [
    "local-compute:radar-scan",
    "local-compute:radar-adopt",
    "local-compute:gpu-snapshot",
    "local-compute:gpu-watch",
    "local-compute:privacy-get",
    "local-compute:privacy-set",
  ]) {
    assert.ok(handlers.has(ch), `IPC channel ${ch} registered`);
  }

  assert.equal(await handlers.get("local-compute:privacy-get")(), "cloud");
  const next = await handlers.get("local-compute:privacy-set")({}, "air-gapped");
  assert.equal(next.mode, "air-gapped");
  assert.equal(next.airGapped, true);
  assert.ok(broadcasts.some((b) => b.ch === "local-compute:privacy-changed" && b.payload.mode === "air-gapped"));

  const binding = domain.bindBackend({}, { config: { provider: "ollama", modelId: "qwen3:14b" } });
  assert.equal(binding.environment.BEICHEN_PRIVACY_MODE, "air-gapped");
  assert.ok(binding.environment.BEICHEN_PRIVACY_MODE_FILE);
  binding.close();

  domain.dispose();
  assert.equal(handlers.size, 0, "All IPC handlers cleaned up on dispose");
});
