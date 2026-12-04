import assert from "node:assert/strict";
import test from "node:test";
import {
  getTurnTelemetrySnapshot,
  recordFirstToken,
  recordTurnSettled,
  recordTurnStart,
  resetTurnTelemetry,
} from "../src/sessionDetails/turnTelemetryStore.ts";
import {
  estimateLocalCost,
  estimateTokenCategoryBreakdown,
  formatLocalCost,
  formatTtft,
  isLocalModelHost,
  summarizeTurnTelemetry,
} from "../src/sessionDetails/turnTelemetryMetrics.ts";
import { sessionTelemetry } from "../src/sessionDetails/sessionTelemetry.ts";

test("turnTelemetryStore records per-turn TTFT, decode tok/s, cache-hit %, categories, and cost", () => {
  resetTurnTelemetry();

  // Turn 1: cloud Claude Sonnet with cache hits and provider-reported cost object.
  recordTurnStart({ sessionId: "s-1", at: 1_000, provider: "anthropic", modelId: "claude-sonnet-4-5" });
  recordFirstToken(1_320);
  // Second first-token call must be ignored (TTFT stays locked to first token).
  recordFirstToken(1_900);
  const mid = getTurnTelemetrySnapshot();
  assert.equal(mid.active?.ttftMs, 320);

  recordTurnSettled({
    at: 3_320,
    outputTokens: 200,
    usage: {
      input: 1_000,
      output: 200,
      cacheRead: 3_000,
      cacheWrite: 0,
      totalTokens: 4_200,
      cost: { input: 0.003, output: 0.003, cacheRead: 0.0009, cacheWrite: 0, total: 0.0069 },
    },
  });

  const snap1 = getTurnTelemetrySnapshot();
  assert.equal(snap1.active, null);
  assert.equal(snap1.last?.ttftMs, 320);
  assert.equal(snap1.last?.durationMs, 2_320);
  assert.equal(snap1.last?.tokensPerSecond, 100); // 200 tokens over 2000ms decode window
  assert.equal(snap1.last?.cacheHitRate, 75); // 3000 / (1000 + 3000) * 100
  const cost1 = estimateLocalCost({ usage: snap1.last?.usage, provider: snap1.last?.provider, modelId: snap1.last?.modelId });
  assert.equal(cost1.source, "reported");
  assert.equal(cost1.usd, 0.0069);
  const cats1 = estimateTokenCategoryBreakdown({
    input: snap1.last?.usage?.input,
    output: snap1.last?.usage?.output,
    cacheRead: snap1.last?.usage?.cacheRead,
    cacheWrite: snap1.last?.usage?.cacheWrite,
  });
  assert.equal(cats1.system + cats1.memory + cats1.tools + cats1.transcript + cats1.output, 4_200);

  // Turn 2: local Ollama model -> $0 local cost.
  recordTurnStart({ sessionId: "s-1", at: 5_000, provider: "ollama", modelId: "qwen2.5-coder:7b", baseUrl: "http://127.0.0.1:11434/v1" });
  recordFirstToken(5_180);
  recordTurnSettled({
    at: 6_180,
    outputTokens: 80,
    usage: { input: 500, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 580 },
  });

  const snap2 = getTurnTelemetrySnapshot();
  assert.equal(snap2.history.length, 2);
  assert.equal(snap2.last?.ttftMs, 180);
  assert.equal(snap2.last?.tokensPerSecond, 80);
  const cost2 = estimateLocalCost({
    usage: snap2.last?.usage,
    provider: snap2.last?.provider,
    modelId: snap2.last?.modelId,
    baseUrl: snap2.last?.baseUrl,
  });
  assert.equal(cost2.isLocal, true);
  assert.equal(cost2.usd, 0);
  assert.equal(formatLocalCost(cost2, "zh"), "本地 · $0");
  assert.equal(formatLocalCost(cost2, "en"), "Local · $0");

  const summary = summarizeTurnTelemetry(snap2);
  assert.equal(summary.totalTurns, 2);
  assert.equal(summary.avgTtftMs, 250); // (320 + 180) / 2
  assert.equal(summary.avgTokensPerSecond, 90); // (100 + 80) / 2
  assert.equal(summary.totalOutputTokens, 280);
});

test("estimateLocalCost handles local endpoints, known rates, custom rates, and unknown models", () => {
  assert.equal(isLocalModelHost({ provider: "ollama" }), true);
  assert.equal(isLocalModelHost({ baseUrl: "http://localhost:8080/v1" }), true);
  assert.equal(isLocalModelHost({ baseUrl: "http://127.0.0.1:11434/v1" }), true);
  assert.equal(isLocalModelHost({ provider: "openai", baseUrl: "https://api.openai.com/v1" }), false);

  const localEst = estimateLocalCost({
    provider: "custom-local",
    modelId: "llama3",
    baseUrl: "http://127.0.0.1:11434/v1",
    usage: { input: 100_000, output: 50_000, cacheRead: 0, cacheWrite: 0, totalTokens: 150_000 },
  });
  assert.deepEqual(localEst, { usd: 0, isLocal: true, source: "local" });

  // Known cloud rate estimation (claude-sonnet: $3/M in, $15/M out, $0.3/M cacheRead).
  const cloudEst = estimateLocalCost({
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    usage: { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, totalTokens: 2_100_000 },
  });
  assert.equal(cloudEst.source, "estimated");
  assert.equal(cloudEst.isLocal, false);
  assert.equal(cloudEst.usd, 4.8); // 3 + 1.5 + 0.3

  // Custom rate overrides known table.
  const customEst = estimateLocalCost({
    provider: "acme",
    modelId: "my-model",
    customRates: { "acme/my-model": { input: 1, output: 2 } },
    usage: { input: 500_000, output: 500_000, cacheRead: 0, cacheWrite: 0, totalTokens: 1_000_000 },
  });
  assert.equal(customEst.source, "estimated");
  assert.equal(customEst.usd, 1.5);

  // Unknown non-local model with no reported cost.
  const unknownEst = estimateLocalCost({
    provider: "unknown-cloud",
    modelId: "mystery-99b",
    usage: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200 },
  });
  assert.deepEqual(unknownEst, { usd: null, isLocal: false, source: "unknown" });

  assert.equal(formatTtft(420), "420 ms");
  assert.equal(formatTtft(1540), "1.54 s");
  assert.equal(formatTtft(null), "—");
});

test("estimateTokenCategoryBreakdown and sessionTelemetry conserve total tokens across system/memory/tools/transcript/output", () => {
  const b = estimateTokenCategoryBreakdown({
    input: 2_000,
    cacheRead: 1_000,
    cacheWrite: 500,
    output: 400,
    memoryTokens: 300,
    toolTokens: 600,
  });
  assert.equal(b.memory, 300);
  assert.equal(b.tools, 600);
  assert.equal(b.output, 400);
  assert.equal(b.system + b.memory + b.tools + b.transcript + b.output, 3_900);
  assert.equal(b.total, 3_900);
  assert.ok(b.system > 0 && b.transcript > 0);

  const tel = sessionTelemetry(
    [
      { role: "user", content: "<beichen-memory>Project uses strict TypeScript</beichen-memory>\nFix bug" },
      { role: "assistant", content: [{ type: "toolCall", id: "1", name: "read", arguments: { path: "src/index.ts" } }] },
      { role: "toolResult", toolName: "read", content: "export const ok = true;".repeat(20) },
    ],
    {
      sessionId: "s-2",
      userMessages: 1,
      assistantMessages: 1,
      toolCalls: 1,
      toolResults: 1,
      totalMessages: 3,
      tokens: { input: 1_000, output: 250, cacheRead: 500, cacheWrite: 0, total: 1_750 },
      cost: 0.005,
    },
  );
  assert.ok((tel.observedMemoryTokens ?? 0) > 0, "memory tag should be accounted for in observed memory tokens");
  assert.ok((tel.observedToolTokens ?? 0) > 0, "tool calls/results should be accounted for in observed tool tokens");
  const telBreakdown = estimateTokenCategoryBreakdown({
    input: tel.tokens.input,
    output: tel.tokens.output,
    cacheRead: tel.tokens.cacheRead,
    cacheWrite: tel.tokens.cacheWrite,
    memoryTokens: tel.observedMemoryTokens,
    toolTokens: tel.observedToolTokens,
    toolCalls: tel.toolCalls,
  });
  assert.ok(telBreakdown.memory > 0);
  assert.ok(telBreakdown.tools > 0);
  assert.equal(
    telBreakdown.system
      + telBreakdown.memory
      + telBreakdown.tools
      + telBreakdown.transcript
      + telBreakdown.output,
    1_750,
  );
});
