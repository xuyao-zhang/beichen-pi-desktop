import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { AutomationService } from "../electron/automations/runtime.cjs";
import { createManagedAutomationRunner } from "../electron/automations/managed-runner.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";
import { createProcessTaskAdapter } from "../electron/orchestration/process-adapter.cjs";

// W06: an Automation's Inbox item shows its diff and verification report, is
// reviewed, and only then merges into the project through Git (one change on
// the run's base commit, applied all or nothing, the index untouched).
const require = createRequire(import.meta.url);
const { createWorkflowIntegration } = require("../electron/workflows/integration.cjs");
const exercise = promisify(execFile);
const MiB = 1024 * 1024;
const model = { provider: "offline-fixture", modelId: "verification-only", thinkingLevel: "off" };

async function git(cwd, ...args) {
  return (await exercise("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail("Expected automation state was not observed");
}

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-automation-merge-"));
  const project = path.join(root, "project");
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert(path.basename(resolved).startsWith("beichen-automation-merge-"));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await fs.mkdir(project);
  await git(project, "init", "-b", "main");
  await git(project, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(project, "tracked.txt"), "base\n");
  await git(project, "add", "--", "tracked.txt");
  await git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");
  const script = path.join(root, "verification.cjs");
  await fs.writeFile(script, 'const fs = require("node:fs");\nfs.writeFileSync("tracked.txt", "updated by the automation\\n");\n' +
    'fs.writeFileSync("evidence.txt", "verification evidence\\n");\nprocess.stdout.write("passed fixture");\n');
  const workspace = createWorkspaceBridge(path.join(root, "app", "workspace"));
  const scheduler = new MissionScheduler({ databasePath: path.join(root, "app", "missions.sqlite"), adapters: {
    fixture: createProcessTaskAdapter({ executables: [process.execPath] }),
  }, pollMs: 20, reserveBytes: 0, memoryBudgetBytes: 2048 * MiB, freeMemory: () => 2048 * MiB });
  const runner = createManagedAutomationRunner({ scheduler, workspace, kind: "fixture",
    resolveConfiguredModel: (job) => ({ id: job.selection.modelId, provider: job.selection.provider, reasoning: false, baseUrl: "https://fixture.invalid" }),
    taskPayload: (job) => ({ executable: process.execPath, args: [script, job.instructions] }) });
  const writes = [];
  const service = new AutomationService({ databasePath: path.join(root, "app", "automation.sqlite"), runner, pollMs: 80,
    integration: { service: createWorkflowIntegration({ stateDirectory: path.join(root, "app", "workspace") }),
      // The app wraps this in its workspace mutation fences after a Rewind checkpoint.
      projectWrite: async (record, label, operation) => { writes.push({ record, label }); return operation(); } } });
  closers.push(() => scheduler.close(), () => service.close());
  scheduler.start();
  service.start();
  const runOnce = async (requestId) => {
    const job = service.list(project).jobs[0] ?? service.create(project, { title: "Nightly verification", role: "executor",
      instructions: "Run the configured verification", selection: model, triggers: {} });
    const enabled = job.enabled ? job : await service.setEnabled(project, { id: job.id, revision: job.revision, enabled: true });
    const { receipt } = service.run(project, { id: enabled.id, revision: enabled.revision, requestId });
    return until(() => service.list(project).triage.find((item) => item.receipt.id === receipt.id));
  };
  return { root, project, service, writes, runOnce };
}

test("an approved Inbox report merges its unchanged diff into the project through Git, all or nothing", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const item = await f.runOnce("first");
  // The Inbox item carries the diff and the verification report.
  assert.equal(item.state, "pending");
  assert.equal(item.report.result.exitCode, 0);
  assert.equal(item.diff.changes, 2);
  assert.match(item.diff.preview, /\+updated by the automation/);
  const record = { id: "window" };
  // Only an approved report merges, and only while its diff is the reviewed one.
  await assert.rejects(f.service.merge(f.project, { receiptId: item.receipt.id, revision: item.revision }, record), /stale_automation_review/);
  const approved = await f.service.review(f.project, { receiptId: item.receipt.id, revision: item.revision, decision: "approved" });
  const worktreeFile = path.join(item.receipt.binding.cwd, "tracked.txt");
  await fs.writeFile(worktreeFile, "changed after review\n");
  await assert.rejects(f.service.merge(f.project, { receiptId: item.receipt.id, revision: approved.revision }, record), /automation_diff_changed/);
  await fs.writeFile(worktreeFile, "updated by the automation\n");
  assert.equal(await git(f.project, "status", "--porcelain"), "");

  const merged = await f.service.merge(f.project, { receiptId: item.receipt.id, revision: approved.revision }, record);
  assert.equal(merged.state, "merged");
  assert.equal(merged.report.merge.applied, true);
  assert.deepEqual(merged.report.merge.files.map(({ path: file, added, removed }) => [file, added, removed]),
    [["evidence.txt", 1, 0], ["tracked.txt", 1, 1]]);
  assert.deepEqual(f.writes, [{ record, label: "Automation · Nightly verification" }], "one project write, through the app's fence");
  assert.equal(await fs.readFile(path.join(f.project, "tracked.txt"), "utf8"), "updated by the automation\n");
  assert.equal(await fs.readFile(path.join(f.project, "evidence.txt"), "utf8"), "verification evidence\n");
  assert.equal(await git(f.project, "diff", "--cached", "--name-only"), "", "the project index is untouched");
  assert.equal(await git(f.project, "for-each-ref", "refs/beichen/workflow-integrations/"), "", "no integration refs remain");
  await assert.rejects(f.service.merge(f.project, { receiptId: item.receipt.id, revision: merged.revision }, record), /stale_automation_review/);

  // A project that changed the same files meanwhile refuses the merge and stays exactly as it was.
  const second = await f.runOnce("second");
  const secondApproved = await f.service.review(f.project, { receiptId: second.receipt.id, revision: second.revision, decision: "approved" });
  await fs.writeFile(path.join(f.project, "tracked.txt"), "a local edit the owner made meanwhile\n");
  const blocked = await f.service.merge(f.project, { receiptId: second.receipt.id, revision: secondApproved.revision }, record);
  assert.equal(blocked.state, "approved");
  assert.equal(blocked.report.merge.applied, false);
  assert(blocked.report.merge.blocked.includes("tracked.txt"), JSON.stringify(blocked.report.merge));
  assert.equal(await fs.readFile(path.join(f.project, "tracked.txt"), "utf8"), "a local edit the owner made meanwhile\n");
});
