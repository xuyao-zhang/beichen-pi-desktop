import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");
const { ArenaRunner, persistArenaOutcomeToSession } = require("../electron/arena/runner.cjs");
const { buildBranchDag, compareBranchTexts } = require("../electron/branch-dag/tree.cjs");

test("Arena streams dual loopback models in strict read-only snapshot mode, computes real metrics, and promotes winner while preserving runner-up in DAG", async () => {
  const localServer = createScriptedOpenAI({
    model: "qwen3-32b-local",
    plan: () => ({
      steps: [
        { delay: 15, text: "Option A (Local Qwen3):\n" },
        { delay: 15, text: "Use Ed25519 keys for fast stateless verification.\n" },
        { delay: 10, text: "Keep zero external dependencies." },
      ],
      usage: { prompt_tokens: 400, completion_tokens: 32, prompt_tokens_details: { cached_tokens: 360 } },
    }),
  });

  const cloudServer = createScriptedOpenAI({
    model: "claude-sonnet-mock",
    plan: () => ({
      steps: [
        { delay: 20, text: "Option B (Cloud Frontier):\n" },
        { delay: 20, text: "Support dual RS256 and Ed25519 during migration.\n" },
        { delay: 10, text: "Keep zero external dependencies." },
      ],
      usage: { prompt_tokens: 400, completion_tokens: 36 },
    }),
  });

  await localServer.start();
  await cloudServer.start();

  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "beichen-arena-unit-"));
  const sessionFile = path.join(tempRoot, "session.jsonl");
  const initialEntries = [
    {
      type: "message",
      id: "u0",
      parentId: null,
      timestamp: "2026-12-04T10:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "Background: auth refactor" }], timestamp: 1733306400000 },
    },
    {
      type: "message",
      id: "a0",
      parentId: "u0",
      timestamp: "2026-12-04T10:00:02.000Z",
      message: { role: "assistant", provider: "beichen-custom-local", model: "qwen3-32b-local", content: [{ type: "text", text: "Ready." }], stopReason: "stop", timestamp: 1733306402000 },
    },
  ];
  await fsp.writeFile(
    sessionFile,
    [
      JSON.stringify({ type: "session", version: 3, id: "sess-arena-1", timestamp: "2026-12-04T10:00:00.000Z", cwd: tempRoot }),
      ...initialEntries.map((e) => JSON.stringify(e)),
    ].join("\n") + "\n",
    "utf8",
  );

  const events = [];
  const owner = { id: "win-1" };
  let privacyMode = "hybrid";

  const runner = new ArenaRunner({
    getPrivacyMode: () => privacyMode,
    resolveTarget: (target) => ({ baseUrl: target.baseUrl, api: "openai-completions", cost: target.cost }),
    captureSnapshot: async () => ({
      cwd: tempRoot,
      sessionId: "sess-arena-1",
      sessionFile,
      timeline: { entries: initialEntries, leafId: "a0" },
    }),
    commitWinner: async (_owner, payload) =>
      persistArenaOutcomeToSession({
        sessionFile,
        sessionId: "sess-arena-1",
        cwd: tempRoot,
        existingEntryIds: new Set(["u0", "a0"]),
        parentLeafId: "a0",
        ...payload,
      }),
    sendEvent: (_owner, event) => events.push(event),
  });

  try {
    const started = await runner.start(owner, {
      prompt: "Which signing algorithm should we pick?",
      left: {
        provider: "beichen-custom-local",
        modelId: "qwen3-32b-local",
        label: "Qwen3-32B (Local)",
        baseUrl: localServer.baseUrl,
        runtimeKind: "local",
      },
      right: {
        provider: "cloud-frontier",
        modelId: "claude-sonnet-mock",
        label: "Claude Sonnet (Mock)",
        baseUrl: cloudServer.baseUrl,
        runtimeKind: "cloud",
        cost: { input: 3, output: 15 },
      },
      compareDiff: true,
    });

    assert.equal(started.isolationMode, "read-only-snapshot");
    assert.equal(started.writeToolsAllowed, false);

    // Wait for both contenders to finish streaming.
    const deadline = Date.now() + 5_000;
    while (runner.status(owner)?.state === "running" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const done = runner.status(owner);
    assert.equal(done.state, "completed");
    assert.equal(done.left.state, "completed");
    assert.equal(done.right.state, "completed");
    assert.match(done.left.text, /Ed25519/);
    assert.match(done.right.text, /dual RS256/);

    // Verify strict VETO-3: zero write tools sent to either provider boundary!
    assert.equal(localServer.requests.length, 1);
    assert.equal(cloudServer.requests.length, 1);
    assert.equal(localServer.requests[0].body.tools, undefined);
    assert.equal(cloudServer.requests[0].body.tools, undefined);
    // Verify snapshot history replayed into both requests.
    assert.ok(localServer.requests[0].body.messages.some((m) => m.content.includes("Background: auth refactor")));
    assert.ok(cloudServer.requests[0].body.messages.some((m) => m.content.includes("Background: auth refactor")));

    // Verify real metrics + $0 local vs >$0 cloud cost.
    assert.ok(done.left.metrics.ttftMs > 0);
    assert.ok(done.right.metrics.ttftMs > 0);
    assert.ok(done.left.metrics.decodeTokPerSec > 0);
    assert.ok(done.right.metrics.decodeTokPerSec > 0);
    assert.equal(done.left.metrics.inputTokens, 400);
    assert.equal(done.left.metrics.outputTokens, 32);
    assert.equal(done.left.metrics.estimatedCostUsd, 0);
    assert.ok(done.right.metrics.estimatedCostUsd > 0);

    // Promote left contender as winner and verify runner-up is preserved in the DAG!
    const picked = await runner.pickWinner(owner, { arenaId: done.arenaId, side: "left" });
    assert.equal(picked.ok, true);
    assert.ok(picked.winnerEntryId);
    assert.ok(picked.runnerUpEntryId);

    const rawLines = (await fsp.readFile(sessionFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    const entriesAfter = rawLines.filter((e) => e.type !== "session");
    const dag = buildBranchDag({
      sessionId: "sess-arena-1",
      sessionFile,
      entries: entriesAfter,
      leafId: entriesAfter.at(-1).id,
    });

    assert.equal(dag.linear, false);
    assert.equal(dag.branchCount, 2);
    assert.equal(dag.activeLeafId, picked.winnerEntryId);
    const winnerNode = dag.nodes.find((n) => n.id === picked.winnerEntryId);
    const runnerUpNode = dag.nodes.find((n) => n.id === picked.runnerUpEntryId);
    assert.equal(winnerNode.active, true);
    assert.equal(winnerNode.arenaRole, "winner");
    assert.equal(runnerUpNode.active, false);
    assert.equal(runnerUpNode.arenaRole, "runner-up");

    const diff = compareBranchTexts(dag, picked.winnerEntryId, picked.runnerUpEntryId);
    assert.ok(diff.stats.addedLines >= 1 && diff.stats.removedLines >= 1);
  } finally {
    await runner.dispose();
    await localServer.close();
    await cloudServer.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Air-gapped privacy mode strictly blocks cloud Arena contenders while allowing local loopback pairs", async () => {
  const localA = createScriptedOpenAI({
    model: "qwen3-8b",
    plan: () => ({ steps: [{ text: "Local A reply" }] }),
  });
  const localB = createScriptedOpenAI({
    model: "deepseek-r1-14b",
    plan: () => ({ steps: [{ text: "Local B reply" }] }),
  });
  await localA.start();
  await localB.start();

  const owner = { id: "win-airgap" };
  const runner = new ArenaRunner({
    getPrivacyMode: () => "air-gapped",
    resolveTarget: (target) => ({ baseUrl: target.baseUrl, api: "openai-completions" }),
    captureSnapshot: async () => ({ cwd: process.cwd(), sessionId: "s-airgap", timeline: { entries: [], leafId: null } }),
    commitWinner: async () => ({ winnerEntryId: "w", runnerUpEntryId: "r" }),
  });

  try {
    // Cloud contender in slot B MUST fail closed!
    await assert.rejects(
      () =>
        runner.start(owner, {
          prompt: "Compare securely",
          left: { provider: "ollama", modelId: "qwen3-8b", baseUrl: localA.baseUrl },
          right: { provider: "anthropic", modelId: "claude-sonnet-4-5", baseUrl: "https://api.anthropic.com/v1" },
        }),
      /arena_airgap_cloud_blocked/,
    );

    // Local vs Local loopback pair MUST succeed!
    const okRun = await runner.start(owner, {
      prompt: "Compare two local models",
      left: { provider: "ollama", modelId: "qwen3-8b", baseUrl: localA.baseUrl },
      right: { provider: "llama-cpp", modelId: "deepseek-r1-14b", baseUrl: localB.baseUrl },
    });
    assert.equal(okRun.left.runtimeKind, "local");
    assert.equal(okRun.right.runtimeKind, "local");

    const deadline = Date.now() + 5_000;
    while (runner.status(owner)?.state === "running" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const final = runner.status(owner);
    assert.equal(final.state, "completed");
    assert.equal(final.left.text, "Local A reply");
    assert.equal(final.right.text, "Local B reply");
  } finally {
    await runner.dispose();
    await localA.close();
    await localB.close();
  }
});

test("Arena cancel aborts in-flight streaming cleanly", async () => {
  const slowServer = createScriptedOpenAI({
    model: "slow-model",
    plan: () => ({ hold: true, holdInterval: 30, holdField: "content", holdText: "chunk " }),
  });
  await slowServer.start();
  const owner = { id: "win-cancel" };
  const runner = new ArenaRunner({
    getPrivacyMode: () => "cloud",
    resolveTarget: (target) => ({ baseUrl: target.baseUrl, api: "openai-completions" }),
    captureSnapshot: async () => ({ cwd: process.cwd(), sessionId: "s-cancel", timeline: { entries: [], leafId: null } }),
    commitWinner: async () => ({ winnerEntryId: "w", runnerUpEntryId: "r" }),
  });

  try {
    const started = await runner.start(owner, {
      prompt: "Stream indefinitely",
      left: { provider: "local-a", modelId: "slow-a", baseUrl: slowServer.baseUrl },
      right: { provider: "local-b", modelId: "slow-b", baseUrl: slowServer.baseUrl },
    });
    await new Promise((r) => setTimeout(r, 80));
    const cancelled = await runner.cancel(owner, started.arenaId);
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.cancelled, true);
    assert.equal(runner.status(owner).state, "cancelled");
  } finally {
    await runner.dispose();
    await slowServer.close();
  }
});

test("Arena extracts KV cache hit % from provider prompt_tokens_details.cached_tokens", async () => {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "Cached local reply" }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 450 } } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const owner = { id: "win-kv" };
  const runner = new ArenaRunner({
    getPrivacyMode: () => "air-gapped",
    resolveTarget: (t) => ({ baseUrl: t.baseUrl, api: "openai-completions" }),
    captureSnapshot: async () => ({ cwd: process.cwd(), sessionId: "s-kv", timeline: { entries: [], leafId: null } }),
    commitWinner: async () => ({ winnerEntryId: "w", runnerUpEntryId: "r" }),
  });
  try {
    await runner.start(owner, {
      prompt: "Check KV hit metric",
      left: { provider: "ollama", modelId: "qwen3-a", baseUrl },
      right: { provider: "ollama", modelId: "qwen3-b", baseUrl },
    });
    const deadline = Date.now() + 5_000;
    while (runner.status(owner)?.state === "running" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const done = runner.status(owner);
    assert.equal(done.state, "completed");
    assert.equal(done.left.metrics.kvCacheHitPct, 90);
    assert.equal(done.left.metrics.estimatedCostUsd, 0);
  } finally {
    await runner.dispose();
    await new Promise((resolve) => server.close(resolve));
  }
});
