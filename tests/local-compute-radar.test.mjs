import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { scanLocalRadar, candidateToCustomApiInput } = require("../electron/local-compute/radar.cjs");
const { buildProviderConfig, normalizeCustomApiInput } = require("../electron/custom-api.cjs");
const {
  createGpuTelemetryMonitor,
  evaluateContextCliff,
  readGpuSnapshot,
} = require("../electron/local-compute/gpu-telemetry.cjs");
const { createModelRouter, DEFAULT_LOCAL_TIMEOUT_MS } = require("../electron/workbench/model-router.cjs");

function startMockServer(routes) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const key = `${req.method} ${req.url}`;
      const handler = routes[key] || routes[req.url];
      if (!handler) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      const payload = typeof handler === "function" ? handler(req) : handler;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(payload));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
    server.on("error", reject);
  });
}

test("5-engine loopback radar completes < 500ms, detects real n_ctx, Ollama 4096 silent truncation & size_vram < size CPU spillover", async (t) => {
  const ollama = await startMockServer({
    "GET /api/tags": {
      models: [
        { name: "qwen3:32b", size: 20_000_000_000, details: { quantization_level: "Q4_K_M" } },
      ],
    },
    "GET /api/ps": {
      models: [
        // Real n_ctx = 4096 (silent truncation risk!) AND size_vram < size (CPU spillover!)
        { name: "qwen3:32b", size: 20_000_000_000, size_vram: 14_000_000_000, context_length: 4096 },
      ],
    },
    "POST /api/show": {
      model_info: { "qwen3.context_length": 32768 },
      details: { quantization_level: "Q4_K_M" },
    },
  });

  const lmstudio = await startMockServer({
    "GET /api/v0/models": {
      data: [
        { id: "deepseek-r1-distill-qwen-14b", state: "loaded", loaded_context_length: 16384, max_context_length: 65536, quantization: "Q6_K" },
      ],
    },
  });

  const llamacpp = await startMockServer({
    "GET /props": { default_generation_settings: { n_ctx: 24576 }, total_slots: 2, model_alias: "qwen2.5-coder-32b" },
    "GET /slots": [{ id: 0, n_ctx: 24576 }],
    "GET /v1/models": { data: [{ id: "qwen2.5-coder-32b-instruct" }] },
  });

  const vllm = await startMockServer({
    "GET /v1/models": { data: [{ id: "Qwen/Qwen3-Coder-30B-A3B", max_model_len: 65536 }] },
  });

  const sglang = await startMockServer({
    "GET /v1/models": { data: [{ id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B" }] },
    "GET /get_model_info": { context_length: 32768 },
  });

  t.after(async () => {
    await Promise.all([ollama.close(), lmstudio.close(), llamacpp.close(), vllm.close(), sglang.close()]);
  });

  const started = performance.now();
  const candidates = await scanLocalRadar({
    endpoints: {
      ollama: ollama.url,
      lmstudio: lmstudio.url,
      llamacpp: llamacpp.url,
      vllm: vllm.url,
      sglang: sglang.url,
    },
  });
  const elapsedMs = performance.now() - started;

  assert.ok(elapsedMs < 500, `5-engine loopback radar took ${elapsedMs.toFixed(1)}ms, expected < 500ms`);
  assert.equal(candidates.length, 5, "All 5 engines discovered concurrently");

  const byEngine = Object.fromEntries(candidates.map((c) => [c.engine, c]));
  assert.equal(byEngine.ollama.contextWindow, 4096);
  assert.equal(byEngine.ollama.maxContextWindow, 32768);
  assert.equal(byEngine.ollama.cpuSpillover, true, "size_vram < size detected as CPU spillover");
  assert.equal(byEngine.ollama.silentTruncationRisk, true, "Ollama 4096 default flagged for silent truncation");
  assert.equal(byEngine.ollama.quantization, "Q4_K_M");

  assert.equal(byEngine.lmstudio.contextWindow, 16384);
  assert.equal(byEngine.lmstudio.quantization, "Q6_K");
  assert.equal(byEngine.lmstudio.loaded, true);

  assert.equal(byEngine.llamacpp.contextWindow, 24576);
  assert.equal(byEngine.llamacpp.totalSlots, 2);
  assert.equal(byEngine.llamacpp.compat.cachePrompt, true);
  assert.equal(byEngine.llamacpp.compat.idSlot, 0);

  assert.equal(byEngine.vllm.contextWindow, 65536);
  assert.equal(byEngine.sglang.contextWindow, 32768);

  // Adopt Ollama candidate -> realistic n_ctx & optimal local compat defaults
  const input = candidateToCustomApiInput(byEngine.ollama);
  assert.equal(input.useApiKey, false);
  assert.equal(input.contextWindow, 4096);
  const normalized = normalizeCustomApiInput(input, { providerId: "beichen-custom-ollama1" });
  const provider = buildProviderConfig(normalized);
  assert.equal(provider.compat.maxTokensField, "max_tokens");
  assert.equal(provider.compat.supportsStore, false);
  assert.equal(provider.compat.supportsStrictMode, false);
  assert.deepEqual(provider.compat.chatTemplateKwargs, { enable_thinking: true });
});

test("radar strictly refuses non-loopback endpoints", async () => {
  await assert.rejects(
    () => scanLocalRadar({ endpoints: { ollama: "https://api.openai.com/v1" } }),
    /loopback/i,
  );
  await assert.rejects(
    () => scanLocalRadar({ endpoints: { vllm: "http://192.168.1.99:8000" } }),
    /loopback/i,
  );
});

test("GPU telemetry uses execFile(shell:false), polls 0 Hz when idle or cloud-only, and triggers all 4 Context-Cliff alerts", async (t) => {
  const execCalls = [];
  const fakeExecFile = (file, args, options, cb) => {
    execCalls.push({ file, args, options });
    cb(null, "0, NVIDIA GeForce RTX 4090, 23400, 24576, 1176, 88, 72\n", "");
  };

  // 1. Direct snapshot verifies shell: false & CSV parsing
  const snap = await readGpuSnapshot({ execFileFn: fakeExecFile });
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].file, "nvidia-smi");
  assert.equal(execCalls[0].options.shell, false, "MUST strictly set shell: false");
  assert.equal(snap.available, true);
  assert.equal(snap.primary.usedMb, 23400);
  assert.equal(snap.primary.freeMb, 1176);

  // 2. Graceful fallback when nvidia-smi is unavailable
  const fallbackSnap = await readGpuSnapshot({
    execFileFn: (_f, _a, _o, cb) => cb(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
  });
  assert.equal(fallbackSnap.available, false);
  assert.equal(fallbackSnap.primary, null);

  // 3. Zero-Idle & Cloud-Only 0 Hz guarantee
  const alertsReceived = [];
  const monitor = createGpuTelemetryMonitor({
    pollIntervalMs: 40,
    execFileFn: fakeExecFile,
    onCliffAlert: (payload) => alertsReceived.push(payload),
  });
  t.after(() => monitor.dispose());

  // Idle: 0 Hz
  assert.equal(monitor.isPolling(), false);
  assert.equal(monitor.getPollCount(), 0);

  // Cloud-only even when watched: STILL 0 Hz!
  monitor.setLocalActive(false);
  monitor.setWatch(true);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(monitor.isPolling(), false, "Cloud-only profile must stay strictly 0 Hz");
  assert.equal(monitor.getPollCount(), 0);

  // Switch to local + watched -> polls!
  monitor.setLocalActive(true);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(monitor.isPolling(), true);
  assert.ok(monitor.getPollCount() >= 1);

  // Stop watching while not streaming -> returns to 0 Hz immediately!
  monitor.setWatch(false);
  assert.equal(monitor.isPolling(), false);
  const countAfterStop = monitor.getPollCount();
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(monitor.getPollCount(), countAfterStop, "Idle monitor must return strictly to 0 Hz");

  // 4. All 4 Context-Cliff signals detected cleanly
  const cliffAlerts = evaluateContextCliff({
    gpuSnapshot: snap, // freeMb = 1176 < 1228 MB
    activeContextTokens: 14_000,
    realContextWindow: 16_384, // 85% >= 80%
    sizeBytes: 20_000_000_000,
    sizeVramBytes: 15_000_000_000, // size_vram < size spillover
    decodeTokPerSec: 12,
    baselineDecodeTokPerSec: 40, // 30% < 45% baseline
  });
  const kinds = new Set(cliffAlerts.map((a) => a.kind));
  assert.ok(kinds.has("context_pressure"), "Detects >=80% real n_ctx pressure");
  assert.ok(kinds.has("vram_low"), "Detects <1.2 GB free VRAM");
  assert.ok(kinds.has("cpu_spillover"), "Detects size_vram < size CPU spillover");
  assert.ok(kinds.has("decode_drop"), "Detects decode tok/s drop below 45% baseline");
});

test("model-router raises local loopback cold-load timeout to 60s instead of 12s/5s", async () => {
  assert.equal(DEFAULT_LOCAL_TIMEOUT_MS, 60_000);
  const router = createModelRouter();
  router.saveConfig({
    enabled: true,
    routes: { side_chat: { provider: "ollama", modelId: "qwen3:32b" } },
    fallbacks: [],
    timeoutMs: 12_000,
  });

  let observedLocalTimeout = 0;
  await router.executeWithFallback(
    { purpose: "side_chat", primary: { provider: "anthropic", modelId: "claude-sonnet-4-5" } },
    async (_target, meta) => {
      observedLocalTimeout = meta.timeoutMs;
      return "ok";
    },
  );
  assert.equal(observedLocalTimeout, 60_000, "Local loopback target receives 60s cold-load timeout");
});
