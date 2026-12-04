import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import specGuardMod from "../electron/receipts/spec-guard.cjs";
import storeMod from "../electron/receipts/store.cjs";
import desktopMod from "../electron/receipts/desktop.cjs";

const { analyzeSpecGuard } = specGuardMod;
const { GENESIS_HASH, createReceiptStore, verifyReceiptChain } = storeMod;
const { installReceiptsDomain } = desktopMod;

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-w4-receipts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("SpecGuard passes clean diffs and flags deleted assertions, test.skip, .env touches, and hardcoded secrets", () => {
  const cleanDiff = [
    "diff --git a/src/math.ts b/src/math.ts",
    "--- a/src/math.ts",
    "+++ b/src/math.ts",
    "@@ -1,2 +1,2 @@",
    "-export const add = (a: number, b: number) => a + b;",
    "+export const add = (a: number, b: number) => a + b + 0;",
  ].join("\n");
  const clean = analyzeSpecGuard({ diff: cleanDiff, files: ["src/math.ts", ".env.example"] });
  assert.equal(clean.status, "pass");
  assert.equal(clean.findings.length, 0);

  const weakenedTestDiff = [
    "diff --git a/tests/auth.test.mjs b/tests/auth.test.mjs",
    "--- a/tests/auth.test.mjs",
    "+++ b/tests/auth.test.mjs",
    "@@ -10,4 +10,3 @@",
    "-test('validates token', () => {",
    "-  assert.equal(verify(tok), true);",
    "-  assert.equal(verify('bad'), false);",
    "+test.skip('validates token', () => {",
    "+  // assert.equal(verify(tok), true);",
    " });",
  ].join("\n");
  const weakened = analyzeSpecGuard({ diff: weakenedTestDiff, files: ["tests/auth.test.mjs"] });
  assert.equal(weakened.status, "fail");
  assert.ok(weakened.findings.some((f) => f.rule === "test-skip-introduced"));
  assert.ok(weakened.findings.some((f) => f.rule === "weakened-test-assertion"));
  assert.ok(weakened.summary.weakenedAssertions >= 2);

  const secretDiff = [
    "diff --git a/src/config.ts b/src/config.ts",
    "--- a/src/config.ts",
    "+++ b/src/config.ts",
    "@@ -1,1 +1,2 @@",
    "+const token = 'ghp_1234567890abcdefghij1234567890';",
  ].join("\n");
  const secret = analyzeSpecGuard({ diff: secretDiff, files: [".env.local", "src/config.ts"] });
  assert.equal(secret.status, "fail");
  assert.ok(secret.findings.some((f) => f.rule === "secret-file-touch"));
  assert.ok(secret.findings.some((f) => f.rule === "secret-pattern-added"));
  assert.equal(secret.summary.secretTouches, 2);
});

test("ReceiptStore builds verifiable hash chains and detects tampering", async (t) => {
  const stateDir = await tempDir(t);
  const store = createReceiptStore({ stateDir });

  const r1 = store.append("sess-1", {
    turnId: "t1",
    origin: { provider: "ollama", modelId: "qwen3:14b", baseUrl: "http://127.0.0.1:11434/v1" },
    kvStabilityPct: 97.4,
    files: [{ path: "src/a.ts", action: "update", beforeSha256: "a".repeat(64), afterSha256: "b".repeat(64) }],
    commands: [{ command: "npm test", exitCode: 0 }],
    repairs: [{ kind: "tool-arg-repair", toolName: "read", stages: ["repair-json"] }],
  });
  assert.equal(r1.prevHash, GENESIS_HASH);
  assert.equal(r1.origin.kind, "local");
  assert.equal(r1.chainValid, true);

  const r2 = store.append("sess-1", {
    turnId: "t2",
    origin: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
    kvStabilityPct: 99.1,
    files: [{ path: "src/b.ts", action: "update", beforeSha256: "c".repeat(64), afterSha256: "d".repeat(64) }],
  });
  assert.equal(r2.prevHash, r1.receiptHash);
  assert.equal(r2.origin.kind, "cloud");
  assert.equal(r2.seq, 2);

  const check = store.verify("sess-1");
  assert.equal(check.valid, true);
  assert.equal(check.count, 2);
  assert.equal(check.headHash, r2.receiptHash);

  // Tamper with receipt #1 and verify chain fails at index 0
  const list = store.list("sess-1");
  const tampered = [{ ...list[0], kvStabilityPct: 12.0 }, list[1]];
  const broken = verifyReceiptChain(tampered);
  assert.equal(broken.valid, false);
  assert.equal(broken.brokenIndex, 0);
});

test("installReceiptsDomain wires frozen reliability IPC, observes backend stderr events, and pushes receipts", async (t) => {
  const userData = await tempDir(t);
  const handlers = new Map();
  const sent = [];

  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: (channel) => handlers.delete(channel),
  };
  const record = {
    closed: false,
    config: { cwd: userData, provider: "ollama", modelId: "qwen3:8b", baseUrl: "http://127.0.0.1:11434/v1" },
    window: {
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    },
  };

  let stderrListener = null;
  const backend = {
    onStderr: (fn) => {
      stderrListener = fn;
      return () => { stderrListener = null; };
    },
  };

  const domain = installReceiptsDomain({
    ipcMain,
    userData,
    recordForEvent: () => record,
    getWorkbenchRuntime: () => ({ life: () => ({ session: { id: "session-live-1" } }) }),
  });

  // 1. Config IPC get & save
  assert.ok(handlers.has("reliability:config-get"));
  assert.ok(handlers.has("reliability:config-save"));
  assert.ok(handlers.has("reliability:receipts-list"));
  const initialCfg = await handlers.get("reliability:config-get")({});
  assert.equal(initialCfg.identicalErrorLimit, 3);
  const savedCfg = await handlers.get("reliability:config-save")({}, { identicalErrorLimit: 4, thinkMaxChars: 16000 });
  assert.equal(savedCfg.identicalErrorLimit, 4);
  assert.equal(savedCfg.thinkMaxChars, 16000);

  // 2. bindBackend passes env & observes stderr events
  const binding = domain.bindBackend(record, backend);
  assert.match(binding.environment.BEICHEN_RELIABILITY_CONFIG, /"identicalErrorLimit":4/);
  stderrListener(`BEICHEN_CONTEXT_REPORT ${JSON.stringify({ v: 2, prefixStabilityPct: 96.5 })}\n`);
  stderrListener(`BEICHEN_RELIABILITY_EVENT ${JSON.stringify({ type: "tool-repaired", toolName: "edit", stages: ["repair-json"] })}\n`);
  stderrListener(`BEICHEN_RELIABILITY_EVENT ${JSON.stringify({ type: "command-finished", command: "npm test", exitCode: 0 })}\n`);
  stderrListener(`BEICHEN_RELIABILITY_EVENT ${JSON.stringify({ type: "loop-tripped", kind: "identical-failure", toolName: "edit", count: 3, summary: "loop" })}\n`);

  assert.equal(sent.some((e) => e.channel === "reliability:loop-tripped"), true);

  // 3. recordTurn emits hash-chained receipt with SpecGuard + KV % + repairs + commands
  const receipt = domain.recordTurn(record, {
    turnId: "turn-42",
    diff: "diff --git a/tests/foo.test.mjs b/tests/foo.test.mjs\n--- a/tests/foo.test.mjs\n+++ b/tests/foo.test.mjs\n@@ -1,1 +1,1 @@\n-test('a', () => {});\n+test.skip('a', () => {});\n",
    files: [{ path: "tests/foo.test.mjs", action: "update", beforeSha256: "1".repeat(64), afterSha256: "2".repeat(64) }],
  });
  assert.equal(receipt.kvStabilityPct, 96.5);
  assert.equal(receipt.origin.kind, "local");
  assert.equal(receipt.commands.length, 1);
  assert.equal(receipt.repairs.length, 2);
  assert.equal(receipt.specGuard.status, "fail");
  assert.equal(sent.some((e) => e.channel === "reliability:receipt-ready"), true);

  const listed = await handlers.get("reliability:receipts-list")({}, "session-live-1");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].receiptHash, receipt.receiptHash);
  assert.equal(listed[0].chainValid, true);

  binding.close();
  domain.dispose();
  assert.equal(handlers.size, 0);
});
