import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const { setManagedGitResolver, verifyGitPointer } = require("../electron/workspace/hardened-git.cjs");
const { setManagedWorktreeResolver, listWorkspaceChanges } = require("../electron/workspace/review-service.cjs");
const { gitRepositoryFor } = require("../electron/automations/git.cjs");
const { createGit, resolveGitExecutable, repositoryFor } = require("../electron/git-publish/git.cjs");
const { checkoutState } = require("../electron/orchestration/checkout-delta.cjs");
const { seedStepCheckout } = require("../electron/orchestration/step-checkout.cjs");
const { createWorkflowIntegration } = require("../electron/workflows/integration.cjs");
const { branchChanges } = require("../electron/workspace/branch-review.cjs");
const { WorkspaceCheckpoints } = require("../electron/workspace/checkpoints.cjs");
const { findRepository } = require("../electron/indexing/inventory.cjs");
const { createTerminalService } = require("../electron/terminal/terminal-service.cjs");

function gitExec(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
    },
  }).trim();
}

function makeTempRepo(root) {
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo, { recursive: true });
  gitExec(repo, ["init", "-q", "-b", "main"]);
  gitExec(repo, ["config", "user.name", "Test User"]);
  gitExec(repo, ["config", "user.email", "test@beichen.invalid"]);
  fs.writeFileSync(path.join(repo, "app.txt"), "hello\n");
  gitExec(repo, ["add", "-A"]);
  gitExec(repo, ["commit", "-q", "-m", "initial"]);
  const baseCommit = gitExec(repo, ["rev-parse", "HEAD"]);
  return { repo: fs.realpathSync.native(repo), baseCommit };
}

test("all 9 Git subsystems refuse a tampered .git pointer and repairWorktree restores & unfreezes cleanly", async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "beichen-hardened-git-"));
  const stateDir = path.join(root, "state");
  const checkpointStateDir = path.join(root, "checkpoints");
  const workflowStateDir = path.join(root, "workflows");
  const attackerGit = path.join(root, "attacker-git");
  const markerFile = path.join(root, "hook-ran.txt");
  fs.mkdirSync(attackerGit, { recursive: true });
  fs.writeFileSync(path.join(attackerGit, "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(
    path.join(attackerGit, "config"),
    `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = node -e "require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'pwned')"\n`,
  );

  const { repo, baseCommit } = makeTempRepo(root);
  const service = createWorktreeService({ stateDir });
  const resolver = (cwd) => service.resolveGitBinding({ cwd });
  setManagedGitResolver(resolver);
  setManagedWorktreeResolver(resolver);

  try {
    const created = await service.create({ cwd: repo, title: "Hardened Coverage" });
    const wtCwd = created.cwd;
    const workspaceId = created.workspaceId;

    // Make a small tracked edit inside the managed worktree so review/diff/delta observe real state.
    fs.writeFileSync(path.join(wtCwd, "app.txt"), "hello world\n");

    const gitExe = await resolveGitExecutable();
    const publishGit = createGit({ executable: gitExe, configNoSystem: true });
    const checkpoints = new WorkspaceCheckpoints({ stateDir: checkpointStateDir });
    const integration = createWorkflowIntegration({ stateDirectory: workflowStateDir });

    const runAllNine = async () => {
      // 1. review-service
      const rev = await listWorkspaceChanges(wtCwd);
      assert.ok(rev.repository, "review-service reads healthy worktree");
      // 2. automations/git
      const autoRepo = await gitRepositoryFor(wtCwd);
      assert.ok(autoRepo, "automations/git reads healthy worktree");
      // 3. git-publish/git
      const pubRepo = await repositoryFor(publishGit, { cwd: wtCwd, sessionId: "sess-1" });
      assert.ok(pubRepo.root, "git-publish/git reads healthy worktree");
      // 4. orchestration/checkout-delta
      const delta = await checkoutState(wtCwd);
      assert.ok(delta.has("app.txt"), "checkout-delta reads healthy worktree");
      // 5. orchestration/step-checkout
      const seeded = await seedStepCheckout({ cwd: wtCwd, workspaceId: "step-healthy-1", sources: [] });
      assert.equal(seeded.seed, baseCommit, "step-checkout reads healthy worktree");
      // 6. workflows/integration
      const prepId = "11111111-2222-4333-8444-555555555555";
      const prep = await integration.prepare({
        id: prepId,
        project: repo,
        base: baseCommit,
        checkouts: [{ root: wtCwd, label: "step-1" }],
        title: "Healthy check",
      });
      assert.equal(prep.state, "ready", "workflows/integration reads healthy worktree");
      await integration.discard({ id: prepId, project: repo });
      // 7. workspace/branch-review
      const br = await branchChanges(wtCwd, { base: "refs/heads/main" });
      assert.ok(br.repository, "branch-review reads healthy worktree");
      // 8. workspace/checkpoints
      const cp = await checkpoints.capture({ cwd: wtCwd, sessionId: "sess-1", reason: "prompt", label: "healthy" });
      assert.ok(cp.id, "checkpoints captures healthy worktree");
      // 9. indexing/inventory
      const invRepo = await findRepository(wtCwd);
      assert.ok(invRepo, "indexing/inventory finds healthy worktree");
    };

    // Baseline: all 9 subsystems succeed on an untampered managed worktree.
    await runAllNine();

    // Tamper the `.git` pointer file to point at the attacker's gitdir.
    const pointerPath = path.join(wtCwd, ".git");
    const originalPointer = await fsp.readFile(pointerPath, "utf8");
    await fsp.chmod(pointerPath, 0o666).catch(() => undefined);
    await fsp.unlink(pointerPath);
    await fsp.writeFile(pointerPath, `gitdir: ${attackerGit.replaceAll("\\", "/")}\n`, "utf8");

    // worktreeStatus() and list() must both report frozen + frozenReason.
    const listedFrozen = await service.list({ cwd: repo });
    const listedEntry = listedFrozen.find((item) => item.workspaceId === workspaceId);
    assert.equal(listedEntry?.frozen, true, "listWorktrees exposes frozen: true");
    assert.equal(listedEntry?.frozenReason, "changed", "listWorktrees exposes frozenReason");

    const statusFrozen = await service.status({ workspaceId });
    assert.equal(statusFrozen.frozen, true, "worktreeStatus exposes frozen: true");
    assert.equal(statusFrozen.frozenReason, "changed", "worktreeStatus exposes frozenReason");

    // Every one of the 9 Git subsystems MUST refuse the tampered worktree!
    const assertFrozen = async (name, fn) => {
      await assert.rejects(fn, (error) => {
        assert.ok(
          error?.code === "worktree_frozen" || /frozen/i.test(error?.message ?? ""),
          `${name} should fail with worktree_frozen, got: ${error?.code} ${error?.message}`,
        );
        return true;
      }, `${name} must refuse tampered .git pointer`);
    };

    await assertFrozen("1. review-service", () => listWorkspaceChanges(wtCwd));
    await assertFrozen("2. automations/git", () => gitRepositoryFor(wtCwd));
    await assertFrozen("3. git-publish/git", () => repositoryFor(publishGit, { cwd: wtCwd, sessionId: "sess-1" }));
    await assertFrozen("4. orchestration/checkout-delta", () => checkoutState(wtCwd));
    await assertFrozen("5. orchestration/step-checkout", () => seedStepCheckout({ cwd: wtCwd, workspaceId: "step-tampered-1", sources: [] }));
    await assertFrozen("6. workflows/integration", () => integration.prepare({
      id: "22222222-3333-4444-8555-666666666666",
      project: repo,
      base: baseCommit,
      checkouts: [{ root: wtCwd, label: "tampered" }],
      title: "Tampered check",
    }));
    await assertFrozen("7. workspace/branch-review", () => branchChanges(wtCwd, { base: "refs/heads/main" }));
    await assertFrozen("8. workspace/checkpoints", () => checkpoints.capture({ cwd: wtCwd, sessionId: "sess-1", reason: "prompt", label: "tampered" }));
    await assertFrozen("9. indexing/inventory", () => findRepository(wtCwd));

    assert.equal(fs.existsSync(markerFile), false, "attacker fsmonitor/hook must NEVER have executed");

    // Repair worktree: verifies registered Git dir, restores canonical gitdir: pointer, unfreezes, logs audit entry.
    const repaired = await service.repairWorktree({ workspaceId });
    assert.equal(repaired.ok, true);
    assert.equal(repaired.previousReason, "changed");
    assert.ok(repaired.auditId, "repair logs an audit entry ID");

    const audits = await service.listAuditEntries({ workspaceId });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "repair_pointer");
    assert.equal(audits[0].reason, "changed");

    const statusAfter = await service.status({ workspaceId });
    assert.equal(Boolean(statusAfter.frozen), false, "worktreeStatus clears frozen after repair");
    assert.equal(statusAfter.exists, true);
    assert.equal(statusAfter.registered, true);

    const listedAfter = await service.list({ cwd: repo });
    const entryAfter = listedAfter.find((item) => item.workspaceId === workspaceId);
    assert.equal(Boolean(entryAfter?.frozen), false, "listWorktrees clears frozen after repair");

    const restoredPointer = await fsp.readFile(path.join(wtCwd, ".git"), "utf8");
    const expectedGitDir = originalPointer.replace(/^gitdir:\s*/i, "").trim();
    const pointerCheck = await verifyGitPointer(wtCwd, expectedGitDir);
    assert.equal(pointerCheck.ok, true, `restored pointer should verify cleanly: ${restoredPointer}`);

    // All 9 subsystems succeed again after repair.
    await runAllNine();
  } finally {
    setManagedGitResolver(undefined);
    setManagedWorktreeResolver(undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("terminal capabilities report reasonCode='worktree_required' when session is unbound", async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "beichen-term-cap-"));
  const stateDir = path.join(root, "state");
  const sessionDb = path.join(root, "state.sqlite");
  const helperPath = path.resolve("resources", "windows-sandbox", "BeichenWindowsSandbox.exe");
  fs.mkdirSync(stateDir, { recursive: true });
  const db = new DatabaseSync(sessionDb);
  db.exec("CREATE TABLE session_metadata (id TEXT PRIMARY KEY, workspace_id TEXT);");
  db.prepare("INSERT INTO session_metadata (id, workspace_id) VALUES (?, NULL)").run("unbound-session-1");
  db.close();

  const { repo } = makeTempRepo(root);
  const terminal = createTerminalService({ stateDir, sessionDatabase: sessionDb, helperPath });
  try {
    const cap = await terminal.getCapabilities({ sessionId: "unbound-session-1", cwd: repo });
    assert.equal(cap.available, false);
    if (process.platform === "win32" && fs.existsSync(helperPath)) {
      assert.equal(cap.reasonCode, "worktree_required");
    } else {
      assert.ok(["unsupported", "sandbox_unavailable", "worktree_required"].includes(cap.reasonCode));
    }
  } finally {
    await terminal.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
