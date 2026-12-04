import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  createModelRouter,
  isRetryableRouteError,
  isLocalEndpoint,
} = require("../electron/workbench/model-router.cjs");
const { installModelRouterDomain } = require("../electron/workbench/model-router-desktop.cjs");
const { SideChatService } = require("../electron/side-chat/runtime.cjs");

test("ModelRouter persists atomically, resolves purpose routes + title_gen alias, and handles inherit/disabled", async (t) => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-model-router-"));
  const filePath = path.join(dir, "model-router.json");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const router1 = createModelRouter({ filePath });
  const primary = { provider: "anthropic", modelId: "claude-sonnet-4-5", thinkingLevel: "high", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" };

  // Disabled by default: inherits primary.
  const disabledRoute = router1.resolveRoute("side_chat", primary);
  assert.equal(disabledRoute.source, "primary");
  assert.equal(disabledRoute.target.modelId, "claude-sonnet-4-5");
  assert.deepEqual(disabledRoute.fallbacks, []);

  // Save enabled config with Fast/Local routes and ordered fallback chain.
  const saved = router1.saveConfig({
    enabled: true,
    routes: {
      side_chat: { provider: "ollama", modelId: "qwen2.5-coder:7b" },
      title_gen: { provider: "ollama", modelId: "llama3.2:3b" },
      compaction: null,
      fast_query: { provider: "openai", modelId: "gpt-4.1-mini" },
    },
    fallbacks: [
      { provider: "openai", modelId: "gpt-4.1-mini" },
      { provider: "google", modelId: "gemini-2.5-flash" },
      { provider: "openai", modelId: "gpt-4.1-mini" }, // duplicate should be deduped
    ],
    timeoutMs: 8_000,
  });
  assert.equal(saved.enabled, true);
  assert.equal(saved.routes.title.modelId, "llama3.2:3b");
  assert.equal(saved.fallbacks.length, 2);
  assert.equal(saved.timeoutMs, 8_000);

  // Reload from disk in a fresh instance to prove durability.
  const router2 = createModelRouter({ filePath });
  const sideRoute = router2.resolveRoute("side_chat", primary);
  assert.equal(sideRoute.source, "rule");
  assert.equal(sideRoute.target.provider, "ollama");
  assert.equal(sideRoute.target.modelId, "qwen2.5-coder:7b");
  assert.deepEqual(
    sideRoute.fallbacks.map((m) => `${m.provider}/${m.modelId}`),
    ["openai/gpt-4.1-mini", "google/gemini-2.5-flash", "anthropic/claude-sonnet-4-5"],
  );

  const titleRoute = router2.resolveRoute("title_gen", primary);
  assert.equal(titleRoute.purpose, "title");
  assert.equal(titleRoute.target.modelId, "llama3.2:3b");

  // Compaction set to null -> inherits primary.
  const compactionRoute = router2.resolveRoute("compaction", primary);
  assert.equal(compactionRoute.source, "primary");
  assert.equal(compactionRoute.target.modelId, "claude-sonnet-4-5");
  assert.equal(compactionRoute.fallbacks.length, 2);

  // Local endpoint detection helper.
  assert.equal(isLocalEndpoint("http://127.0.0.1:11434/v1"), true);
  assert.equal(isLocalEndpoint("http://localhost:8080"), true);
  assert.equal(isLocalEndpoint("ollama"), true);
  assert.equal(isLocalEndpoint("https://api.openai.com/v1"), false);
});

test("executeWithFallback fails over on 5xx, 429 rate-limit, and timeout, but stops on non-retryable 400", async () => {
  const router = createModelRouter();
  router.saveConfig({
    enabled: true,
    routes: { fast_query: { provider: "ollama", modelId: "local-fast" } },
    fallbacks: [
      { provider: "openai", modelId: "gpt-4.1-mini" },
      { provider: "google", modelId: "gemini-2.5-flash" },
    ],
    timeoutMs: 1_000,
  });
  const primary = { provider: "anthropic", modelId: "claude-sonnet-4-5" };

  // 1. Fails on 503 -> 429 -> succeeds on 3rd candidate.
  const tried = [];
  const res = await router.executeWithFallback({ purpose: "fast_query", primary }, async (target) => {
    tried.push(`${target.provider}/${target.modelId}`);
    if (tried.length === 1) {
      const err = new Error("Upstream 503 Service Unavailable");
      err.status = 503;
      throw err;
    }
    if (tried.length === 2) {
      const err = new Error("Rate limit exceeded");
      err.status = 429;
      throw err;
    }
    return "ok-from-flash";
  });
  assert.equal(res.value, "ok-from-flash");
  assert.equal(res.target.modelId, "gemini-2.5-flash");
  assert.equal(res.source, "fallback");
  assert.deepEqual(tried, ["ollama/local-fast", "openai/gpt-4.1-mini", "google/gemini-2.5-flash"]);

  // 2. Timeout fails over cleanly to next candidate.
  const timedTried = [];
  const resTimeout = await router.executeWithFallback({ purpose: "fast_query", primary, timeoutMs: 1_000 }, async (target) => {
    timedTried.push(target.modelId);
    if (timedTried.length === 1) {
      const err = new Error("Request timed out");
      err.code = "ETIMEDOUT";
      throw err;
    }
    return "recovered-after-timeout";
  });
  assert.equal(resTimeout.value, "recovered-after-timeout");
  assert.deepEqual(timedTried, ["local-fast", "gpt-4.1-mini"]);

  // 3. Non-retryable 400 stops immediately without traversing fallback chain.
  const badTried = [];
  await assert.rejects(
    router.executeWithFallback({ purpose: "fast_query", primary }, async (target) => {
      badTried.push(target.modelId);
      const err = new Error("Bad request: invalid schema");
      err.status = 400;
      throw err;
    }),
    /invalid schema/,
  );
  assert.deepEqual(badTried, ["local-fast"]);
  assert.equal(isRetryableRouteError({ status: 502 }), true);
  assert.equal(isRetryableRouteError({ status: 429 }), true);
  assert.equal(isRetryableRouteError({ status: 401 }), false);
});

test("installModelRouterDomain wires IPC handlers, broadcasts changes, and disposes cleanly", async (t) => {
  const userData = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-router-desktop-"));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));

  const handlers = new Map();
  const sent = [];
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const fakeWindow = {
    closed: false,
    window: {
      isDestroyed: () => false,
      webContents: { send: (ch) => sent.push(ch) },
    },
  };
  const domain = installModelRouterDomain({ ipcMain, userData, windows: new Map([[1, fakeWindow]]) });
  assert.ok(handlers.has("model-router:get"));
  assert.ok(handlers.has("model-router:save"));
  assert.ok(handlers.has("model-router:resolve"));

  await handlers.get("model-router:save")({}, {
    enabled: true,
    routes: { side_chat: { provider: "ollama", modelId: "qwen2.5:7b" } },
    fallbacks: [],
    timeoutMs: 10_000,
  });
  assert.deepEqual(sent, ["model-router:changed"]);

  const resolved = await handlers.get("model-router:resolve")({}, {
    purpose: "side_chat",
    primary: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
  });
  assert.equal(resolved.target.provider, "ollama");
  assert.equal(resolved.target.modelId, "qwen2.5:7b");
  assert.equal(resolved.source, "rule");

  domain.dispose();
  assert.equal(handlers.size, 0);
});

test("SideChatService routes /btw via modelRouter and falls back automatically on transport failure", async (t) => {
  const cwd = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-sidechat-route-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));

  const router = createModelRouter();
  router.saveConfig({
    enabled: true,
    routes: { side_chat: { provider: "ollama", modelId: "local-fast" } },
    fallbacks: [{ provider: "openai", modelId: "gpt-4.1-mini" }],
  });

  const parentState = {
    sessionId: "parent-session-1",
    thinkingLevel: "high",
    isStreaming: false,
    isCompacting: false,
    model: { provider: "anthropic", id: "claude-sonnet-4-5", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" },
  };
  const parentBackend = {
    async command(cmd) {
      if (cmd.type === "get_state") return parentState;
      if (cmd.type === "get_entries") return { leafId: null, entries: [] };
      return {};
    },
  };
  const record = {
    closed: false,
    window: { isDestroyed: () => false },
    config: { surface: "codex", routeTier: "full", cwd },
    backend: parentBackend,
  };

  // Case 1: Fast/Local route succeeds directly.
  const openedModels1 = [];
  const service1 = new SideChatService({
    modelRouter: router,
    async openTransport(seeded) {
      openedModels1.push(`${seeded.selection.provider}/${seeded.selection.modelId}`);
      return {
        id: "side-1",
        seededMessages: 0,
        onEvent: () => () => {},
        async command() { return {}; },
        async close() {},
      };
    },
  });
  const status1 = await service1.open(record);
  assert.deepEqual(openedModels1, ["ollama/local-fast"]);
  assert.equal(status1.model.provider, "ollama");
  assert.equal(status1.model.modelId, "local-fast");
  assert.equal(status1.routeSource, "rule");
  await service1.dispose();

  // Case 2: Fast/Local route fails (503 / unavailable), automatically falls back to fallback chain!
  const openedModels2 = [];
  const service2 = new SideChatService({
    modelRouter: router,
    async openTransport(seeded) {
      openedModels2.push(`${seeded.selection.provider}/${seeded.selection.modelId}`);
      if (seeded.selection.provider === "ollama") {
        throw new Error("side_chat_model_unavailable");
      }
      return {
        id: "side-2",
        seededMessages: 0,
        onEvent: () => () => {},
        async command() { return {}; },
        async close() {},
      };
    },
  });
  const status2 = await service2.open(record);
  assert.deepEqual(openedModels2, ["ollama/local-fast", "openai/gpt-4.1-mini"]);
  assert.equal(status2.model.provider, "openai");
  assert.equal(status2.model.modelId, "gpt-4.1-mini");
  assert.equal(status2.routeSource, "fallback");
  await service2.dispose();
});
