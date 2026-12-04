import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { applyContextDirectives, resetContextDirectivesCache } from "../resources/pi-extensions/context-directives-hook.ts";
import { contextXrayCopy } from "../src/contextXray/contextXrayCopy.ts";
import {
  estimateLocalCost,
  formatLocalCostDisplay,
  isLocalModelHost,
  resolveCustomApiBaseUrl,
} from "../src/sessionDetails/turnTelemetryMetrics.ts";

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const {
  OBSERVATION_MASK_MIN_CHARS,
  applyDirectiveToLedger,
  applyMaskOldOutputsToLedger,
  buildMaskedPlaceholder,
  directiveFilePath,
  readDirectiveLedger,
  restoreAllDirectives,
  transformMessagesWithDirectives,
} = require("../electron/context-xray/directives.cjs");
const { inspectContextSnapshot, parseSessionBranchFromFile } = require("../electron/context-xray/inspector.cjs");
const { installContextXrayDomain, IPC_CHANNELS } = require("../electron/context-xray/desktop.cjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function buildSampleSessionJsonl(sessionId) {
  const bigReadOutput = Array.from({ length: 120 }, (_, i) => `line ${i + 1}: export function helper_${i}(x: number) { return x * 2; }`).join("\n");
  const bigGrepOutput = Array.from({ length: 90 }, (_, i) => `src/module_${i}.ts:${i + 10}: const value_${i} = "sample";`).join("\n");
  const recentErrorStack = [
    "FAIL tests/auth.test.mjs",
    "TypeError: Cannot read properties of undefined (reading 'verifyToken')",
    "    at verifySession (src/auth/jwt.ts:48:19)",
    "    at runTests (tests/auth.test.mjs:19:5)",
    "Exited with code 1",
    "x".repeat(950),
  ].join("\n");

  const entries = [
    { type: "session", id: sessionId, version: 1, cwd: "/workspace/demo", timestamp: "2026-12-04T09:00:00.000Z" },
    {
      type: "message",
      id: "e1",
      parentId: null,
      timestamp: "2026-12-04T09:00:01.000Z",
      message: { role: "user", content: "Inspect App.tsx and grep for helper definitions", timestamp: 1001 },
    },
    {
      type: "message",
      id: "e2",
      parentId: "e1",
      timestamp: "2026-12-04T09:00:02.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: "tc_read_1", name: "read", arguments: { path: "src/App.tsx" } },
          { type: "toolCall", id: "tc_grep_1", name: "grep", arguments: { pattern: "helper_" } },
        ],
        timestamp: 1002,
      },
    },
    {
      type: "message",
      id: "e3",
      parentId: "e2",
      timestamp: "2026-12-04T09:00:03.000Z",
      message: {
        role: "toolResult",
        toolCallId: "tc_read_1",
        toolName: "read",
        content: [{ type: "text", text: bigReadOutput }],
        timestamp: 1003,
      },
    },
    {
      type: "message",
      id: "e4",
      parentId: "e3",
      timestamp: "2026-12-04T09:00:04.000Z",
      message: {
        role: "toolResult",
        toolCallId: "tc_grep_1",
        toolName: "grep",
        content: [{ type: "text", text: bigGrepOutput }],
        timestamp: 1004,
      },
    },
    {
      type: "message",
      id: "e5",
      parentId: "e4",
      timestamp: "2026-12-04T09:00:05.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "I inspected src/App.tsx and found the helpers." }], timestamp: 1005 },
    },
    {
      type: "message",
      id: "e6",
      parentId: "e5",
      timestamp: "2026-12-04T09:01:00.000Z",
      message: { role: "user", content: "Run the auth test suite", timestamp: 2001 },
    },
    {
      type: "message",
      id: "e7",
      parentId: "e6",
      timestamp: "2026-12-04T09:01:01.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc_bash_err", name: "bash", arguments: { command: "node --test tests/auth.test.mjs" } }],
        timestamp: 2002,
      },
    },
    {
      type: "message",
      id: "e8",
      parentId: "e7",
      timestamp: "2026-12-04T09:01:02.000Z",
      message: {
        role: "toolResult",
        toolCallId: "tc_bash_err",
        toolName: "bash",
        isError: true,
        content: [{ type: "text", text: recentErrorStack }],
        timestamp: 2003,
      },
    },
    {
      type: "message",
      id: "e9",
      parentId: "e8",
      timestamp: "2026-12-04T09:01:05.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Auth tests failed in verifySession." }], timestamp: 2005 },
    },
    {
      type: "message",
      id: "e10",
      parentId: "e9",
      timestamp: "2026-12-04T09:02:00.000Z",
      message: { role: "user", content: "Now check the login handler too", timestamp: 3001 },
    },
    {
      type: "message",
      id: "e11",
      parentId: "e10",
      timestamp: "2026-12-04T09:02:05.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Checking login handler next." }], timestamp: 3002 },
    },
    {
      type: "message",
      id: "e12",
      parentId: "e11",
      timestamp: "2026-12-04T09:03:00.000Z",
      message: { role: "user", content: "Fix verifySession and re-run", timestamp: 4001 },
    },
  ];
  return entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

test("Stage-1 Observation Masking cuts aged tool output tokens >= 50%, protects recent error stacks, keeps Zone 0 SHA-256 unchanged, and never mutates JSONL", () => {
  const dir = makeTempDir("beichen-xray-mask-");
  const xrayDir = path.join(dir, "xray");
  const sessionId = "sess-xray-001";
  const sessionFile = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(sessionFile, buildSampleSessionJsonl(sessionId), "utf8");
  const originalJsonlHash = sha256File(sessionFile);

  try {
    const { entries } = parseSessionBranchFromFile(sessionFile);
    assert.equal(entries.length, 12);

    const beforeSnap = inspectContextSnapshot({
      sessionId,
      entries,
      ledger: readDirectiveLedger(xrayDir, sessionId),
      systemPrompt: "You are Beichen Pi.",
      tools: [{ name: "read", description: "Read file" }, { name: "bash", description: "Run shell" }],
      contextWindow: 32_768,
    });
    assert.ok(beforeSnap.zone0Hash.length === 16);
    assert.equal(beforeSnap.maskableCount, 2, "only the 2 aged non-error verbose tool outputs are auto-maskable");
    assert.equal(beforeSnap.protectedErrorCount, 1, "recent failing error stack is protected");

    // Verify KV boundary guardrail flags Zone 0 / Zone 1 as kvInvalidationRisk and Zone 2 as safe
    const e3Block = beforeSnap.blocks.find((b) => b.entryId === "e3");
    const e8Block = beforeSnap.blocks.find((b) => b.entryId === "e8");
    const e12Block = beforeSnap.blocks.find((b) => b.entryId === "e12");
    assert.equal(e3Block?.zone, "zone1");
    assert.equal(e3Block?.kvInvalidationRisk, true);
    assert.equal(e8Block?.protectedError, true);
    assert.equal(e8Block?.canMask, false);
    assert.equal(e12Block?.zone, "zone2");
    assert.equal(e12Block?.kvInvalidationRisk, false);

    // Apply Stage-1 reversible observation masking
    const maskRes = applyMaskOldOutputsToLedger(xrayDir, sessionId, entries, { protectLastTurns: 2 });
    assert.equal(maskRes.maskedCount, 2);
    assert.deepEqual(maskRes.maskedEntryIds, ["e3", "e4"]);
    assert.equal(maskRes.skippedProtectedErrors, 1);

    // Verify directive ledger file persisted atomically as <sessionId>.xray.json
    const ledgerFile = directiveFilePath(xrayDir, sessionId);
    assert.ok(fs.existsSync(ledgerFile));
    assert.ok(ledgerFile.endsWith(`${sessionId}.xray.json`));

    // Verify >= 50% token savings on masked outputs & Zone 0 SHA-256 100% untouched
    const afterSnap = inspectContextSnapshot({
      sessionId,
      entries,
      ledger: maskRes.ledger,
      systemPrompt: "You are Beichen Pi.",
      tools: [{ name: "read", description: "Read file" }, { name: "bash", description: "Run shell" }],
      contextWindow: 32_768,
    });
    assert.equal(afterSnap.zone0Hash, beforeSnap.zone0Hash, "Zone 0 SHA-256 must remain 100% unchanged");
    const rawMaskedOutputs = e3Block.rawTokens + beforeSnap.blocks.find((b) => b.entryId === "e4").rawTokens;
    assert.ok(afterSnap.totalSavedTokens >= rawMaskedOutputs * 0.9, "masked outputs shrink by >= 90%");
    assert.ok(afterSnap.totalActiveTokens < beforeSnap.totalActiveTokens * 0.55, "overall history shrinks dramatically");

    // Verify transformed outgoing messages replace e3/e4 with compact 1-line placeholder while keeping e8 error stack 100% verbatim
    const rawMessages = entries.map((e) => e.message);
    const transformed = transformMessagesWithDirectives(rawMessages, entries, maskRes.ledger);
    assert.equal(transformed.length, rawMessages.length);
    const maskedE3Text = transformed[2].content[0].text;
    assert.ok(!maskedE3Text.includes("\n"), "masked placeholder must be 1 line");
    assert.ok(maskedE3Text.includes("tool:read"));
    assert.ok(maskedE3Text.includes("target:src/App.tsx"));
    assert.ok(maskedE3Text.includes("bytes"));
    assert.ok(maskedE3Text.includes("entry:e3"));
    assert.equal(transformed[7].content[0].text, rawMessages[7].content[0].text, "recent error stack is 100% verbatim");

    // Pin protects an entry from auto-masking
    restoreAllDirectives(xrayDir, sessionId);
    applyDirectiveToLedger(xrayDir, sessionId, { entryId: "e3", action: "pin" });
    const pinMaskRes = applyMaskOldOutputsToLedger(xrayDir, sessionId, entries, { protectLastTurns: 2 });
    assert.deepEqual(pinMaskRes.maskedEntryIds, ["e4"], "pinned e3 is skipped by auto-mask");
    assert.equal(pinMaskRes.skippedPinned, 1);

    // 100% lossless restore via restoreAllDirectives
    const restoredLedger = restoreAllDirectives(xrayDir, sessionId);
    assert.deepEqual(restoredLedger.directives, {});
    const restoredMessages = transformMessagesWithDirectives(rawMessages, entries, restoredLedger);
    assert.equal(restoredMessages, rawMessages, "restoring all directives returns original messages untouched");

    // Path traversal session IDs are rejected fail-closed
    assert.throws(() => directiveFilePath(xrayDir, "../escape"), /invalid_session_id/);
    assert.throws(() => applyDirectiveToLedger(xrayDir, "bad/id", { entryId: "e1", action: "mask" }), /invalid_session_id/);

    // Original JSONL file is 100% byte-identical (never mutated!)
    assert.equal(sha256File(sessionFile), originalJsonlHash);
    assert.equal(OBSERVATION_MASK_MIN_CHARS, 800);
    assert.ok(buildMaskedPlaceholder({ toolName: "read", targetPath: "a.ts", byteCount: 1200, entryId: "e1" }).includes("1200 bytes"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Pi context-directives-hook applies persisted mask/evict directives and restores cleanly", () => {
  const dir = makeTempDir("beichen-xray-hook-");
  const xrayDir = path.join(dir, "xray");
  const sessionId = "sess-hook-002";
  const sessionFile = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(sessionFile, buildSampleSessionJsonl(sessionId), "utf8");

  const prevXrayDir = process.env.BEICHEN_XRAY_DIR;
  process.env.BEICHEN_XRAY_DIR = xrayDir;
  resetContextDirectivesCache();

  try {
    const { entries } = parseSessionBranchFromFile(sessionFile);
    const messages = entries.map((e) => e.message);
    const fakeCtx = {
      sessionManager: {
        getSessionId: () => sessionId,
        getSessionFile: () => sessionFile,
        getBranch: () => entries,
      },
    };

    // No directives -> returns same reference untouched
    assert.equal(applyContextDirectives(messages, fakeCtx), messages);

    // Persist mask on e3 and evict on e11 (regular assistant message) and e4 (toolResult with surviving toolCall)
    applyDirectiveToLedger(xrayDir, sessionId, { entryId: "e3", action: "mask" });
    applyDirectiveToLedger(xrayDir, sessionId, { entryId: "e4", action: "evict" });
    applyDirectiveToLedger(xrayDir, sessionId, { entryId: "e11", action: "evict" });
    resetContextDirectivesCache();

    const out = applyContextDirectives(messages, fakeCtx);
    assert.notEqual(out, messages);
    assert.equal(out.length, messages.length - 1, "evicted standalone message e11 omitted");
    assert.ok(out[2].content[0].text.startsWith("[Masked tool output"), "e3 masked in hook");
    assert.ok(out[3].content[0].text.startsWith("[Evicted from active context"), "paired toolResult e4 evicted safely without breaking toolCall pairing");

    // Restore all -> back to original untouched reference
    restoreAllDirectives(xrayDir, sessionId);
    resetContextDirectivesCache();
    assert.equal(applyContextDirectives(messages, fakeCtx), messages);
  } finally {
    if (prevXrayDir === undefined) delete process.env.BEICHEN_XRAY_DIR;
    else process.env.BEICHEN_XRAY_DIR = prevXrayDir;
    resetContextDirectivesCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("installContextXrayDomain registers all 5 frozen IPC channels, emits change events, binds backend, and disposes cleanly", async () => {
  const dir = makeTempDir("beichen-xray-desktop-");
  const sessionId = "sess-ipc-003";
  const sessionFile = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(sessionFile, buildSampleSessionJsonl(sessionId), "utf8");

  const handlers = new Map();
  const sent = [];
  const ipcMain = {
    handle(ch, fn) { handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
  };
  const fakeRecord = {
    closed: false,
    config: { cwd: dir, provider: "beichen-custom-local", modelId: "qwen3:32b", sessionPath: sessionFile },
    window: {
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => sent.push({ ch, payload }) },
    },
  };
  const windows = new Map([[1, fakeRecord]]);

  try {
    const domain = installContextXrayDomain({
      ipcMain,
      userData: dir,
      recordForEvent: () => fakeRecord,
      windows,
      unpackedPath: (p) => p,
      rootDir: root,
      readAppSettings: () => ({
        customApis: [{ providerId: "beichen-custom-local", modelId: "qwen3:32b", baseUrl: "http://127.0.0.1:11434/v1" }],
      }),
      getWave2Domains: () => ({
        memory: {
          hybridSearch: async ({ query }) => [{ id: "mem_1", title: "Hit", content: query, retrievalMode: "bm25+tfidf" }],
        },
      }),
    });

    for (const ch of IPC_CHANNELS) {
      assert.ok(handlers.has(ch), `registered ${ch}`);
    }

    const inspect0 = await handlers.get("context-xray:inspect")({});
    assert.equal(inspect0.sessionId, sessionId);
    assert.equal(inspect0.isLocalModel, true, "detects local custom loopback endpoint");
    assert.equal(inspect0.maskableCount, 2);

    const masked = await handlers.get("context-xray:mask-old")({}, { protectLastTurns: 2 });
    assert.equal(masked.maskedCount, 2);
    assert.ok(masked.totalSavedTokens > 0);
    assert.equal(sent.at(-1)?.ch, "context-xray:changed");

    const pinned = await handlers.get("context-xray:directive")({}, { entryId: "e1", action: "pin" });
    assert.equal(pinned.blocks.find((b) => b.entryId === "e1")?.directive, "pin");

    const restored = await handlers.get("context-xray:restore-all")({});
    assert.equal(restored.activeDirectiveCount, 0);

    const memHits = await handlers.get("context-xray:hybrid-memory")({}, { query: "test query", limit: 5 });
    assert.equal(memHits.length, 1);
    assert.equal(memHits[0].retrievalMode, "bm25+tfidf");

    const binding = domain.bindBackend(fakeRecord, {});
    assert.equal(binding.environment.BEICHEN_XRAY_DIR, domain.xrayDir);
    assert.ok(binding.environment.BEICHEN_XRAY_DIRECTIVES_HOST.endsWith("directives.cjs"));

    domain.dispose();
    assert.equal(handlers.size, 0, "all IPC handlers removed on dispose");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VETO-4 forensic audit: TokenDrawer & ContextXRay have 0 hardcoded hex colors, 0 banned copy, zh/en parity, and accurate $0 local cost", () => {
  const tokenDrawerSrc = fs.readFileSync(path.join(root, "src", "app", "TokenDrawer.tsx"), "utf8");
  const xrayTsxSrc = fs.readFileSync(path.join(root, "src", "contextXray", "ContextXRayPopover.tsx"), "utf8");
  const xrayCssSrc = fs.readFileSync(path.join(root, "src", "contextXray", "contextXray.css"), "utf8");

  // 0 hardcoded hex literals across TokenDrawer & ContextXRay
  const hexPattern = /#[0-9a-f]{3,8}\b/gi;
  assert.deepEqual(tokenDrawerSrc.match(hexPattern) || [], [], "TokenDrawer.tsx must have 0 hardcoded hex colors");
  assert.deepEqual(xrayTsxSrc.match(hexPattern) || [], [], "ContextXRayPopover.tsx must have 0 hardcoded hex colors");
  assert.deepEqual(xrayCssSrc.match(hexPattern) || [], [], "contextXray.css must have 0 hardcoded hex colors");

  // 0 banned engineering copy in TokenDrawer.tsx
  assert.doesNotMatch(tokenDrawerSrc, /单回合性能遥测|Per-turn telemetry|thinkingLevel\.toUpperCase\(\)|sessionId\.slice\(0,\s*8\)/);

  // zh/en parity and language purity in contextXrayCopy
  const zh = contextXrayCopy("zh");
  const en = contextXrayCopy("en");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const [key, val] of Object.entries(en)) {
    const sample = typeof val === "function" ? val(3, "4.2K") : val;
    assert.doesNotMatch(String(sample), /[\u3400-\u9fff]/, `English copy key "${key}" must not contain CJK`);
  }

  // Local loopback custom API endpoints (qwen3 / deepseek-r1) MUST report Free local · $0 — NEVER fake cloud USD bills!
  const apis = [
    { providerId: "beichen-custom-1", modelId: "qwen3:32b", baseUrl: "http://127.0.0.1:11434/v1" },
    { providerId: "beichen-custom-2", modelId: "deepseek-r1:14b", baseUrl: "http://localhost:1234/v1" },
    { providerId: "beichen-custom-3", modelId: "deepseek-r1", baseUrl: "https://api.deepseek.com/v1" },
  ];
  const qwenBase = resolveCustomApiBaseUrl(apis, { provider: "beichen-custom-1", modelId: "qwen3:32b" });
  const r1LocalBase = resolveCustomApiBaseUrl(apis, { provider: "beichen-custom-2", modelId: "deepseek-r1:14b" });
  const r1CloudBase = resolveCustomApiBaseUrl(apis, { provider: "beichen-custom-3", modelId: "deepseek-r1" });

  assert.equal(isLocalModelHost({ provider: "beichen-custom-1", modelId: "qwen3:32b", baseUrl: qwenBase }), true);
  assert.equal(isLocalModelHost({ provider: "beichen-custom-2", modelId: "deepseek-r1:14b", baseUrl: r1LocalBase }), true);
  assert.equal(isLocalModelHost({ provider: "beichen-custom-3", modelId: "deepseek-r1", baseUrl: r1CloudBase }), false);

  const qwenCost = estimateLocalCost({
    provider: "beichen-custom-1",
    modelId: "qwen3:32b",
    baseUrl: qwenBase,
    usage: { input: 500_000, output: 100_000, cacheRead: 0, cacheWrite: 0, totalTokens: 600_000 },
  });
  assert.deepEqual(qwenCost, { usd: 0, isLocal: true, source: "local" });
  assert.equal(formatLocalCostDisplay(qwenCost, "zh"), "本地免费 · $0");
  assert.equal(formatLocalCostDisplay(qwenCost, "en"), "Free local · $0");

  const cloudR1Cost = estimateLocalCost({
    provider: "beichen-custom-3",
    modelId: "deepseek-r1",
    baseUrl: r1CloudBase,
    usage: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0, totalTokens: 1_100_000 },
  });
  assert.equal(cloudR1Cost.isLocal, false);
  assert.ok(cloudR1Cost.usd > 0, "cloud deepseek-r1 still estimates non-zero cloud USD");
});
