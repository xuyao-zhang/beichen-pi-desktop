import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildSkillPack,
  distillTrajectory,
  evaluateTrajectoryEligibility,
  validateSkillMarkdown,
} = require("../electron/skill-distiller/distill.cjs");
const { installSkillDistillerDomain } = require("../electron/skill-distiller/desktop.cjs");
const { manifest, snapshot, importPack } = require("../electron/skill-library/format.cjs");
const { createSkillLibrary } = require("../electron/skill-library/library.cjs");

function scratch(t, prefix = "beichen-distill-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

function buildNoisy8StepTrajectory(cwd = "C:\\work\\acme-app") {
  const noisyFileDump = Array.from({ length: 180 }, (_, idx) =>
    `line ${idx + 1}: export function helper_${idx}(input: string) { return input.trim().toLowerCase() + "_v${idx}"; }`,
  ).join("\n");
  const noisyTestTrace = Array.from({ length: 120 }, (_, idx) =>
    `  at Runner.step_${idx} (${cwd}\\node_modules\\runner\\index.js:${idx + 10}:12)`,
  ).join("\n");

  const records = [
    { type: "session", id: "sess-distill-01", cwd },
    {
      type: "message",
      id: "m1",
      parentId: null,
      message: {
        role: "user",
        content: [{ type: "text", text: "Refactor src/auth/refresh.ts token expiry check and add unit tests in tests/auth.test.mjs" }],
      },
    },
    // Step 1: Read target file (large stdout)
    {
      type: "message",
      id: "m2",
      parentId: "m1",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: `${cwd}\\src\\auth\\refresh.ts` } }],
      },
    },
    {
      type: "message",
      id: "m3",
      parentId: "m2",
      message: {
        role: "toolResult",
        toolCallId: "c1",
        content: [{ type: "text", text: noisyFileDump }],
      },
    },
    // Step 2: Duplicate redundant read of the same file (should be pruned!)
    {
      type: "message",
      id: "m4",
      parentId: "m3",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c2", name: "read", arguments: { path: "src/auth/refresh.ts" } }],
      },
    },
    {
      type: "message",
      id: "m5",
      parentId: "m4",
      message: {
        role: "toolResult",
        toolCallId: "c2",
        content: [{ type: "text", text: noisyFileDump }],
      },
    },
    // Step 3: Failed edit retry #1 (CRLF / patch hunk mismatch)
    {
      type: "message",
      id: "m6",
      parentId: "m5",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c3", name: "edit", arguments: { path: "src/auth/refresh.ts", oldText: "return now > exp;" } }],
      },
    },
    {
      type: "message",
      id: "m7",
      parentId: "m6",
      message: {
        role: "toolResult",
        toolCallId: "c3",
        isError: true,
        content: [{ type: "text", text: `Error: patch hunk failed due to CRLF line ending mismatch in src/auth/refresh.ts\n${noisyTestTrace}` }],
      },
    },
    // Step 4: Successful edit of target file
    {
      type: "message",
      id: "m8",
      parentId: "m7",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c4", name: "edit", arguments: { path: "src/auth/refresh.ts", newText: "return now >= exp - 30_000;" } }],
      },
    },
    {
      type: "message",
      id: "m9",
      parentId: "m8",
      message: {
        role: "toolResult",
        toolCallId: "c4",
        content: [{ type: "text", text: "Applied 1 edit cleanly (+4 -2 lines)." }],
      },
    },
    // Step 5: Edit test file
    {
      type: "message",
      id: "m10",
      parentId: "m9",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c5", name: "edit", arguments: { path: "tests/auth.test.mjs" } }],
      },
    },
    {
      type: "message",
      id: "m11",
      parentId: "m10",
      message: {
        role: "toolResult",
        toolCallId: "c5",
        content: [{ type: "text", text: "Updated tests/auth.test.mjs (+24 -0 lines)." }],
      },
    },
    // Step 6: Failed test run retry #2 (AssertionError)
    {
      type: "message",
      id: "m12",
      parentId: "m11",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c6", name: "powershell", arguments: { command: "node --test tests/auth.test.mjs" } }],
      },
    },
    {
      type: "message",
      id: "m13",
      parentId: "m12",
      message: {
        role: "toolResult",
        toolCallId: "c6",
        isError: true,
        exitCode: 1,
        content: [{ type: "text", text: `AssertionError: Expected boundary skew 30000ms to refresh immediately\n${noisyTestTrace}` }],
      },
    },
    // Step 7: Fix edge case in target file
    {
      type: "message",
      id: "m14",
      parentId: "m13",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c7", name: "edit", arguments: { path: "src/auth/refresh.ts" } }],
      },
    },
    {
      type: "message",
      id: "m15",
      parentId: "m14",
      message: {
        role: "toolResult",
        toolCallId: "c7",
        content: [{ type: "text", text: "Updated boundary comparison (+1 -1 lines)." }],
      },
    },
    // Step 8: Passing verification command
    {
      type: "message",
      id: "m16",
      parentId: "m15",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c8", name: "powershell", arguments: { command: "node --test tests/auth.test.mjs" } }],
      },
    },
    {
      type: "message",
      id: "m17",
      parentId: "m16",
      message: {
        role: "toolResult",
        toolCallId: "c8",
        exitCode: 0,
        content: [{ type: "text", text: "TAP version 13\n# tests 6\n# pass 6\n# fail 0\nExit code 0" }],
      },
    },
    {
      type: "message",
      id: "m18",
      parentId: "m17",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Refactored token expiry skew handling in src/auth/refresh.ts and verified all 6 tests pass." }],
      },
    },
  ];
  return records.map((r) => JSON.stringify(r)).join("\n");
}

test("Stage 1 offline distiller prunes retries, extracts pitfalls, parameterizes paths, achieves >= 10x compression, and passes format.cjs with 0 errors", async () => {
  const jsonl = buildNoisy8StepTrajectory("C:\\work\\acme-app");

  const eligibility = evaluateTrajectoryEligibility(jsonl, { locale: "en" });
  assert.equal(eligibility.eligible, true);
  assert.equal(eligibility.verified, true);
  assert.equal(eligibility.stepCount, 8);
  assert.ok(eligibility.prunedRetries >= 2, `expected >=2 pruned retries, got ${eligibility.prunedRetries}`);
  assert.ok(eligibility.pitfallCount >= 2, `expected >=2 pitfalls, got ${eligibility.pitfallCount}`);

  const distilled = await distillTrajectory(jsonl, { locale: "en" });
  assert.equal(distilled.ok, true);
  assert.equal(distilled.validation.valid, true);
  assert.deepEqual(distilled.validation.errors, []);
  assert.ok(distilled.compressionRatio >= 10, `expected >= 10x compression, got ${distilled.compressionRatio}x`);
  assert.ok(distilled.prunedRetries >= 3, `expected >= 3 pruned retries/duplicates, got ${distilled.prunedRetries}`);
  assert.ok(distilled.pitfalls.length >= 2, "must extract root-cause pitfalls from failed retries");

  // Reusable placeholders parameterized cleanly.
  assert.match(distilled.markdown, /\{\{target_file\}\}/);
  assert.match(distilled.markdown, /\{\{test_file\}\}/);
  assert.match(distilled.markdown, /\{\{verify_cmd\}\}/);
  assert.match(distilled.markdown, /## Pitfalls to avoid/);
  assert.match(distilled.markdown, /CRLF|line ending/i);
  assert.match(distilled.markdown, /AssertionError/i);

  // Direct verification against electron/skill-library/format.cjs manifest() and snapshot().
  const bytes = Buffer.from(distilled.markdown, "utf8");
  const parsedManifest = await manifest(bytes, distilled.slug);
  assert.equal(parsedManifest.name, distilled.slug);
  assert.equal(parsedManifest.userInvocable, true);
  const snap = await snapshot(distilled.slug, [{ path: "SKILL.md", executable: false, data: bytes.toString("base64") }]);
  assert.equal(snap.name, distilled.slug);
  assert.ok(snap.version.length === 64);

  // Valid beichen-skill-pack-v1 export & round-trip importPack().
  const pack = await buildSkillPack(distilled.slug, distilled.markdown);
  assert.equal(pack.format, "beichen-skill-pack-v1");
  const imported = await importPack(pack.packBytes);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].name, distilled.slug);
});

test("Stage 1 offline distiller generates clean native Chinese SKILL.md passing format.cjs", async () => {
  const jsonl = buildNoisy8StepTrajectory("C:\\work\\acme-app");
  const distilled = await distillTrajectory(jsonl, { locale: "zh", slug: "auth-refresh-playbook" });
  assert.equal(distilled.ok, true);
  assert.equal(distilled.slug, "auth-refresh-playbook");
  assert.equal(distilled.validation.valid, true);
  assert.ok(distilled.compressionRatio >= 10, `zh compression ${distilled.compressionRatio}x >= 10x`);
  assert.match(distilled.markdown, /## 适用场景/);
  assert.match(distilled.markdown, /## 执行步骤/);
  assert.match(distilled.markdown, /## 避坑规则/);
  assert.match(distilled.markdown, /## 验证方式/);

  // Validation catches malformed frontmatter or invalid slug cleanly.
  const badSlug = await validateSkillMarkdown("INVALID SLUG!", distilled.markdown);
  assert.equal(badSlug.valid, false);
  const badFrontmatter = await validateSkillMarkdown("auth-refresh-playbook", "# No frontmatter");
  assert.equal(badFrontmatter.valid, false);
});

test("eligibility gate rejects trivial or failing trajectories", () => {
  const trivial = JSON.stringify({ type: "message", id: "1", message: { role: "user", content: "hi" } });
  assert.equal(evaluateTrajectoryEligibility(trivial).eligible, false);

  const unresolvedFail = [
    { type: "session", id: "s-fail", cwd: "C:\\work\\demo" },
    { type: "message", id: "1", message: { role: "user", content: "Fix build" } },
    { type: "message", id: "2", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }] } },
    { type: "message", id: "3", message: { role: "toolResult", toolCallId: "t1", content: "ok" } },
    { type: "message", id: "4", message: { role: "assistant", content: [{ type: "toolCall", id: "t2", name: "edit", arguments: { path: "a.ts" } }] } },
    { type: "message", id: "5", message: { role: "toolResult", toolCallId: "t2", content: "ok" } },
    { type: "message", id: "6", message: { role: "assistant", content: [{ type: "toolCall", id: "t3", name: "powershell", arguments: { command: "npm test" } }] } },
    { type: "message", id: "7", message: { role: "toolResult", toolCallId: "t3", isError: true, exitCode: 1, content: "FAIL: build broken" } },
  ].map((r) => JSON.stringify(r)).join("\n");
  const res = evaluateTrajectoryEligibility(unresolvedFail);
  assert.equal(res.eligible, false);
  assert.equal(res.reason, "unresolved_error");
});

test("installSkillDistillerDomain registers all frozen IPCs, emits eligible event once, saves to project & Customize > Skills store, and disposes cleanly", async (t) => {
  const dir = scratch(t);
  const projectDir = path.join(dir, "repo");
  const stateDir = path.join(dir, "state");
  const agentDir = path.join(dir, "agent");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const handlers = new Map();
  const sent = [];
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const fakeRecord = {
    closed: false,
    config: { cwd: projectDir, locale: "en" },
    window: {
      isDestroyed: () => false,
      webContents: {
        send(channel, payload) { sent.push({ channel, payload }); },
      },
    },
  };

  const domain = installSkillDistillerDomain({
    ipcMain,
    recordForEvent: () => fakeRecord,
    piAgentDir: agentDir,
    workspaceStateDirectory: () => stateDir,
  });

  for (const ch of [
    "skill-distiller:eligible",
    "skill-distiller:check-eligible",
    "skill-distiller:distill",
    "skill-distiller:save",
    "skill-distiller:dismiss",
    "skill-distiller:export-pack",
  ]) {
    assert.ok(handlers.has(ch), `handler registered: ${ch}`);
  }

  const jsonl = buildNoisy8StepTrajectory(projectDir);
  domain._setFixtureTrajectory(fakeRecord, jsonl, { cwd: projectDir, sessionId: "sess-distill-01" });

  // onTurnEnd emits eligible event once per session.
  const emitted1 = await domain.onTurnEnd(fakeRecord, { type: "turn_end" });
  assert.ok(emitted1 && emitted1.eligible === true);
  assert.ok(sent.some((m) => m.channel === "skill-distiller:eligible-event"));
  assert.ok(sent.some((m) => m.channel === "skill-distiller:eligible"));
  const sentCountAfterFirst = sent.length;
  const emitted2 = await domain.onTurnEnd(fakeRecord, { type: "turn_end" });
  assert.equal(emitted2, null, "must not re-emit banner for the same session");
  assert.equal(sent.length, sentCountAfterFirst);

  // Distill via IPC and save into project + Customize > Skills SQLite store.
  const distilled = await handlers.get("skill-distiller:distill")({}, { locale: "en" });
  assert.equal(distilled.ok, true);
  assert.ok(distilled.compressionRatio >= 10);

  const saved = await handlers.get("skill-distiller:save")({}, {
    slug: distilled.slug,
    title: distilled.title,
    markdown: distilled.markdown,
    scope: "project",
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.savedToLibrary, true);
  assert.ok(fs.existsSync(saved.filePath), "SKILL.md written to .agents/skills/<slug>/SKILL.md");

  // Confirm skill is immediately discoverable in Customize > Skills library view!
  const library = createSkillLibrary({ stateDir });
  const view = await library.view({ root: projectDir, cwd: projectDir });
  assert.ok(view.skills.some((s) => s.name === distilled.slug), "saved skill appears in Customize > Skills");

  // Export pack IPC returns valid beichen-skill-pack-v1 JSON.
  const exported = await handlers.get("skill-distiller:export-pack")({}, {
    slug: distilled.slug,
    markdown: distilled.markdown,
  });
  assert.equal(exported.ok, true);
  assert.equal(exported.format, "beichen-skill-pack-v1");
  const roundTrip = await importPack(Buffer.from(exported.packJson, "utf8"));
  assert.equal(roundTrip[0].name, distilled.slug);

  // Dismiss marks turn dismissed so check-eligible returns null.
  await handlers.get("skill-distiller:dismiss")({}, emitted1.turnId);
  const afterDismiss = await handlers.get("skill-distiller:eligible")({});
  assert.equal(afterDismiss, null);

  domain.dispose();
  assert.equal(handlers.size, 0);
});
