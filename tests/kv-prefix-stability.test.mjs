import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import contextModes from "../resources/pi-extensions/context-modes.ts";
import {
  appendEphemeralZone2Tail,
  buildCompactToolProfile,
  canonicalizeTools,
  clearZone2Session,
  computePrefixProbe,
  createPrefixProbeState,
  hashCanonicalTools,
  hashSystemPrompt,
  isZone2Message,
  setZone2Segment,
  setZone2TailActive,
} from "../resources/pi-extensions/kv-prefix-probe.ts";
import { clearFrozenToolExcerpts, compactToolEvidence } from "../resources/pi-extensions/tool-evidence-context.ts";
import { estimateToolTokens } from "../resources/pi-extensions/context-budget.ts";
import memoryTools from "../resources/pi-extensions/memory-tools.ts";
import composerSuggestion from "../resources/pi-extensions/composer-suggestion.ts";
import { tagForSession } from "../resources/pi-extensions/composer-suggestion-key.mjs";

const require = createRequire(import.meta.url);
const { PiStderrReader, parseContextReport } = require("../electron/context-report.cjs");
const { MemoryStore } = require("../electron/memory/store.cjs");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

function sampleTools() {
  return [
    {
      name: "write",
      description: "Write UTF-8 text content to a workspace file. Always verify paths before writing. Creates parent directories if missing and replaces existing file contents completely.",
      parameters: {
        type: "object",
        required: ["path", "content"],
        properties: {
          content: { type: "string", description: "Complete UTF-8 content to write to the target file path inside the repository." },
          path: { type: "string", description: "Relative or absolute path within the active project workspace directory." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "read",
      description: "Read a UTF-8 text file or line range from the workspace. Supports optional offset and limit parameters for paging large source files safely.",
      parameters: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "Path to the file to inspect inside the workspace root." },
          offset: { type: "integer", description: "Optional 1-based starting line number to begin reading from." },
          limit: { type: "integer", description: "Optional maximum number of lines to read from the file." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "powershell",
      description: "Run a controlled PowerShell command inside the sandboxed workspace environment with audit logging and explicit network isolation policy.",
      parameters: {
        type: "object",
        required: ["command"],
        properties: {
          command: { type: "string", description: "Single PowerShell command string to execute inside the workspace directory." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "grep",
      description: "Search across workspace text files using ripgrep with regular expression support, optional file globs, and bounded result limits.",
      parameters: {
        type: "object",
        required: ["pattern"],
        properties: {
          pattern: { type: "string", description: "Regular expression or literal string pattern to search for across project files." },
          glob: { type: "string", description: "Optional file glob filter such as *.ts or src/**/*.cjs to narrow search scope." },
        },
        additionalProperties: false,
      },
    },
  ];
}

test("10-turn loopback KV-Cache prefix stability: 100% byte-identical Zone 0, >=95% prefix stability, prefixBrokenAt === none, and Zone 2 never mutates systemPrompt or JSONL", async (t) => {
  clearZone2Session();
  clearFrozenToolExcerpts();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-kv-10turn-"));
  const dbPath = path.join(tmpDir, "memory.sqlite");
  t.after(() => {
    clearZone2Session();
    clearFrozenToolExcerpts();
    setZone2TailActive(false);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Seed durable memories with distinct topics so FTS5 recall changes EVERY turn!
  const seedStore = new MemoryStore(dbPath);
  for (let i = 1; i <= 10; i++) {
    seedStore.save({
      cwd: tmpDir,
      scope: "project",
      kind: "decision",
      tier: "semantic",
      title: `Topic ${i} invariant`,
      content: `Turn ${i} unique keyword alpha${i} beta${i} requires strict zero-drift cache behavior.`,
      tags: [`topic${i}`],
      pinned: i === 1,
    });
  }
  seedStore.close();

  const prevEnv = {
    BEICHEN_MEMORY_DATABASE: process.env.BEICHEN_MEMORY_DATABASE,
    BEICHEN_MEMORY_STORE_HOST: process.env.BEICHEN_MEMORY_STORE_HOST,
    BEICHEN_MEMORY_INJECTOR_HOST: process.env.BEICHEN_MEMORY_INJECTOR_HOST,
    BEICHEN_CONTEXT_POLICY: process.env.BEICHEN_CONTEXT_POLICY,
    BEICHEN_CONTEXT_MODE: process.env.BEICHEN_CONTEXT_MODE,
    BEICHEN_CONTEXT_TARGET_TOKENS: process.env.BEICHEN_CONTEXT_TARGET_TOKENS,
  };
  process.env.BEICHEN_MEMORY_DATABASE = dbPath;
  process.env.BEICHEN_MEMORY_STORE_HOST = path.join(ROOT, "electron", "memory", "store.cjs");
  process.env.BEICHEN_MEMORY_INJECTOR_HOST = path.join(ROOT, "electron", "memory", "injector.cjs");
  process.env.BEICHEN_CONTEXT_POLICY = "on";
  process.env.BEICHEN_CONTEXT_MODE = "standard";
  process.env.BEICHEN_CONTEXT_TARGET_TOKENS = "16000";
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const handlers = new Map();
  const registeredTools = new Map();
  for (const tool of sampleTools()) registeredTools.set(tool.name, tool);
  let activeTools = [...registeredTools.keys()];

  const pi = {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    registerTool(tool) {
      registeredTools.set(tool.name, tool);
      if (!activeTools.includes(tool.name)) activeTools.push(tool.name);
    },
    registerCommand() {},
    getAllTools() {
      return [...registeredTools.values()];
    },
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(next) {
      activeTools = [...next];
    },
  };

  // Mount BOTH context-modes (Zone 2 consumer + probe) AND memory-tools (Zone 2 producer).
  contextModes(pi);
  memoryTools(pi);

  const manager = SessionManager.inMemory();
  const baseSystemPrompt = "You are Beichen Pi local engineering assistant. ".repeat(40);
  const localModel = { baseUrl: "http://127.0.0.1:11434/v1", contextWindow: 32_768, maxTokens: 4_096 };
  const ctx = {
    mode: "rpc",
    cwd: tmpDir,
    model: localModel,
    sessionManager: manager,
    getSystemPrompt: () => baseSystemPrompt,
    ui: { notify() {} },
  };

  for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);

  const stderrLines = [];
  t.mock.method(process.stderr, "write", (chunk) => {
    stderrLines.push(String(chunk));
    return true;
  });

  const reports = [];
  const reader = new PiStderrReader();
  const systemHashes = [];
  const toolsHashes = [];

  for (let turn = 1; turn <= 10; turn++) {
    const prompt = `Investigate topic ${turn} with keyword alpha${turn} beta${turn}`;
    manager.appendMessage({ role: "user", content: prompt, timestamp: turn * 100 });

    // Run before_agent_start hooks (memory-tools MUST NOT mutate systemPrompt!)
    let currentSystemPrompt = baseSystemPrompt;
    for (const fn of handlers.get("before_agent_start") ?? []) {
      const res = await fn({ type: "before_agent_start", prompt, systemPrompt: currentSystemPrompt, systemPromptOptions: {} }, ctx);
      assert.equal(res?.systemPrompt, undefined, `Turn ${turn}: VETO-2 forbids mutating systemPrompt for Zone 2 memory`);
      assert.equal(res?.message, undefined, `Turn ${turn}: VETO-2 forbids persisting Zone 2 into JSONL`);
    }

    // Also inject dynamic per-turn Zone 2 segments (e.g. grill-me / rules-delta / plan-mode)
    setZone2Segment(manager.getSessionId(), "grill-me", turn % 2 === 0 ? `Decision interview turn ${turn}` : null);
    setZone2Segment(manager.getSessionId(), "rules-delta", turn >= 5 ? `<beichen_rules_delta>Rule for turn ${turn}</beichen_rules_delta>` : null);

    for (const fn of handlers.get("agent_start") ?? []) await fn({}, ctx);

    const historyMessages = manager.buildSessionContext().messages;
    const historyLengthBefore = historyMessages.length;

    let outgoingMessages = historyMessages;
    for (const fn of handlers.get("context") ?? []) {
      const res = await fn({ messages: outgoingMessages }, ctx);
      if (res?.messages) outgoingMessages = res.messages;
    }

    // VETO-2 proof: Zone 2 MUST be strictly after messages[last] and NEVER persisted in SessionManager!
    assert.equal(outgoingMessages.length, historyLengthBefore + 1, `Turn ${turn}: Zone 2 appended as single tail message`);
    assert.equal(isZone2Message(outgoingMessages[outgoingMessages.length - 1]), true);
    assert.equal(outgoingMessages.slice(0, -1).some((m) => isZone2Message(m)), false, "No Zone 2 message may ever enter Zone 1");
    assert.equal(manager.buildSessionContext().messages.length, historyLengthBefore, "JSONL history remains untouched by Zone 2");

    // Record Zone 0 hashes
    systemHashes.push(hashSystemPrompt(currentSystemPrompt));
    const currentTools = pi.getAllTools().filter((tool) => pi.getActiveTools().includes(tool.name));
    toolsHashes.push(hashCanonicalTools(currentTools));

    // Parse emitted BEICHEN_CONTEXT_REPORT v2 through PiStderrReader
    const lastStderr = stderrLines.at(-1);
    assert.ok(lastStderr?.startsWith("BEICHEN_CONTEXT_REPORT "), `Turn ${turn} emitted context report`);
    reader.consume(lastStderr, (report) => reports.push(report), () => {});

    // Append deterministic assistant reply into Zone 1 history for next turn
    manager.appendMessage({
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: `Completed analysis for topic ${turn} (${"evidence ".repeat(20)}).` }],
      timestamp: turn * 100 + 50,
    });
  }

  for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);

  assert.equal(reports.length, 10, "All 10 turns emitted valid BEICHEN_CONTEXT_REPORT v2 parsed by context-report.cjs");

  // Turns 1..10 share 100% byte-identical Zone 0 systemPrompt & canonical tools[] SHA-256
  assert.equal(new Set(systemHashes).size, 1, "Zone 0 systemPrompt SHA-256 must be 100% identical across all 10 turns");
  assert.equal(new Set(toolsHashes).size, 1, "Zone 0 canonical tools[] SHA-256 must be 100% identical across all 10 turns");

  // Turns 2..10 MUST have prefixStabilityPct >= 95% and prefixBrokenAt === "none"
  for (let i = 1; i < reports.length; i++) {
    const r = reports[i];
    assert.equal(r.v, 2, `Turn ${i + 1} report version is v2`);
    assert.equal(r.prefixBrokenAt, "none", `Turn ${i + 1} must never break KV prefix`);
    assert.ok(r.prefixStabilityPct >= 95, `Turn ${i + 1} prefixStabilityPct=${r.prefixStabilityPct}% must be >= 95%`);
    assert.ok(r.zone0Tokens > 0, "zone0Tokens populated");
    assert.ok(r.zone1Tokens > 0, "zone1Tokens populated");
    assert.ok(r.zone2Tokens > 0, "zone2Tokens populated");
  }
});

test("tool-evidence-context.ts produces query-independent excerpts frozen per EntryID with 0 byte drift across turns", () => {
  clearFrozenToolExcerpts();
  const filler = "Generated log line without diagnostic match.\n".repeat(320);
  const bigOutput = `START LOG\n${filler}src/engine.ts:42 ERROR cache invariant broken\n${filler}PASS 18 tests\nEND LOG`;

  const turn1Messages = [
    { role: "user", content: "Inspect alphaModule and betaQueue failures", timestamp: 1 },
    {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "call-1", name: "powershell", arguments: { command: "npm test" } }],
    },
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "powershell",
      content: [{ type: "text", text: bigOutput }],
      isError: false,
      timestamp: 2,
    },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Analyzed." }] },
    { role: "user", content: "Now focus on alphaModule specifically", timestamp: 3 },
  ];

  const turn1View = compactToolEvidence(turn1Messages, 500, 1_500, () => "entry_frozen_1");
  assert.equal(turn1View.compactedResults, 1);
  const excerptTurn1 = turn1View.messages[2].content[0].text;
  assert.match(excerptTurn1, /entry_id "entry_frozen_1"/);

  // Turn 2 arrives with a COMPLETELY DIFFERENT user query — old compacted toolResult MUST stay 100% byte-identical!
  const turn2Messages = [
    ...turn1Messages,
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done alphaModule." }] },
    { role: "user", content: "Completely unrelated topic zetaWidget deltaParser", timestamp: 4 },
  ];
  const turn2View = compactToolEvidence(turn2Messages, 500, 1_500, () => "entry_frozen_1");
  const excerptTurn2 = turn2View.messages[2].content[0].text;

  assert.equal(excerptTurn2, excerptTurn1, "Compacted toolResult must have 0 byte drift when Turn N+1 changes user query");
});

test("Compact Tool Profile shrinks tool schemas >= 50% on n_ctx <= 32768 while preserving names and required fields", () => {
  const verboseTools = sampleTools().map((tool) => ({
    ...tool,
    description: `${tool.description} Additional extended guidance explaining edge cases, formatting conventions, retry expectations, and workspace safety boundaries in full prose detail.`,
  }));
  const fullCanonical = canonicalizeTools(verboseTools);
  const compact = buildCompactToolProfile(verboseTools, 16_384);

  assert.deepEqual(compact.map((t) => t.name), fullCanonical.map((t) => t.name));
  for (let i = 0; i < compact.length; i++) {
    assert.deepEqual(compact[i].parameters.required, fullCanonical[i].parameters.required);
  }
  const fullTokens = estimateToolTokens(fullCanonical);
  const compactTokens = estimateToolTokens(compact);
  const reductionPct = ((fullTokens - compactTokens) / fullTokens) * 100;
  assert.ok(reductionPct >= 50, `Expected >= 50% tool schema reduction, got ${reductionPct.toFixed(1)}% (${fullTokens} -> ${compactTokens})`);
});

test("computePrefixProbe accurately classifies system, tools, history, and compaction breaks", () => {
  const state = createPrefixProbeState();
  const tools = sampleTools();
  const baseSys = "System prompt v1";
  const m1 = { role: "user", content: "hello" };
  const m2 = { role: "assistant", content: [{ type: "text", text: "hi there" }] };
  const m3 = { role: "user", content: "next question" };

  // Cold Turn 1
  const r1 = computePrefixProbe(baseSys, tools, [m1], state);
  assert.equal(r1.prefixBrokenAt, "none");

  // Monotonic Turn 2
  const r2 = computePrefixProbe(baseSys, tools, [m1, m2, m3], state);
  assert.equal(r2.prefixBrokenAt, "none");
  assert.equal(r2.prefixStabilityPct, 100);

  // Break at history (mutating m2 in place)
  const m2Mutated = { role: "assistant", content: [{ type: "text", text: "MUTATED" }] };
  const rHist = computePrefixProbe(baseSys, tools, [m1, m2Mutated, m3], state);
  assert.equal(rHist.prefixBrokenAt, "history");

  // Break at compaction (history shrinks)
  const rComp = computePrefixProbe(baseSys, tools, [{ role: "user", content: "summary" }], state);
  assert.equal(rComp.prefixBrokenAt, "compaction");

  // Break at tools
  const rTools = computePrefixProbe(baseSys, tools.slice(0, 2), [{ role: "user", content: "summary" }], state);
  assert.equal(rTools.prefixBrokenAt, "tools");

  // Break at system
  const rSys = computePrefixProbe("System prompt v2 CHANGED", tools.slice(0, 2), [{ role: "user", content: "summary" }], state);
  assert.equal(rSys.prefixBrokenAt, "system");
  assert.equal(rSys.prefixStableTokens, 0);

  // Verify parseContextReport accepts valid v2 and rejects invalid v2
  const validLine = `BEICHEN_CONTEXT_REPORT ${JSON.stringify({
    v: 2,
    run: 1,
    estimatedBefore: 5000,
    estimatedAfter: 4000,
    targetTokens: 16000,
    contextWindow: 32768,
    compactedResults: 1,
    omittedThinkingBlocks: 0,
    overBudget: false,
    ...r2,
  })}`;
  const parsed = parseContextReport(validLine);
  assert.equal(parsed?.v, 2);
  assert.equal(parsed?.prefixStabilityPct, 100);
  assert.equal(parsed?.prefixBrokenAt, "none");
});

test("composer-suggestion.ts disables retroactive assistant-text truncation on local endpoints", () => {
  const prevKey = process.env.BEICHEN_COMPOSER_SUGGESTION_KEY;
  const prevOn = process.env.BEICHEN_COMPOSER_SUGGESTIONS;
  process.env.BEICHEN_COMPOSER_SUGGESTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  process.env.BEICHEN_COMPOSER_SUGGESTIONS = "1";
  try {
    const handlers = new Map();
    const pi = {
      on(name, fn) { handlers.set(name, fn); },
      registerCommand() {},
    };
    composerSuggestion(pi);
    const sessionId = "sess-local-composer";
    const tag = tagForSession(process.env.BEICHEN_COMPOSER_SUGGESTION_KEY, sessionId);
    const localCtx = {
      mode: "rpc",
      model: { baseUrl: "http://127.0.0.1:11434/v1" },
      sessionManager: { getSessionId: () => sessionId },
    };
    const msgWithSuggestion = {
      role: "assistant",
      content: [{ type: "text", text: `Answer body.\n<${tag}>Next step</${tag}>` }],
    };

    // Local endpoint MUST skip both before_agent_start injection and context retroactive truncation!
    assert.equal(handlers.get("before_agent_start")({ systemPrompt: "BASE" }, localCtx), undefined);
    assert.equal(handlers.get("context")({ messages: [msgWithSuggestion] }, localCtx), undefined);
  } finally {
    if (prevKey === undefined) delete process.env.BEICHEN_COMPOSER_SUGGESTION_KEY; else process.env.BEICHEN_COMPOSER_SUGGESTION_KEY = prevKey;
    if (prevOn === undefined) delete process.env.BEICHEN_COMPOSER_SUGGESTIONS; else process.env.BEICHEN_COMPOSER_SUGGESTIONS = prevOn;
  }
});
