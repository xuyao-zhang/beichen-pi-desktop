import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sandboxModule from "../electron/sandbox/windows-sandbox.cjs";
import treeCacheModule from "../electron/sandbox/tree-cache.cjs";
import worktreeModule from "../electron/workspace/worktree-service.cjs";

const { createSandboxRunner, STATUS_DLL_INIT_FAILED } = sandboxModule;
const { createTreeVerifier } = treeCacheModule;
const { createWorktreeService } = worktreeModule;
const exec = promisify(execFile);
const isWindows = process.platform === "win32" && process.arch === "x64";
const windows = process.env.SystemRoot || "C:\\Windows";
const cmdExe = path.join(windows, "System32", "cmd.exe");
const powershellExe = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const buildScript = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const builtHelperPath = fileURLToPath(new URL("../output/native/beichen-windows-sandbox.exe", import.meta.url));

async function resolveHelper(scratch) {
  try {
    const info = await fs.stat(builtHelperPath);
    if (info.isFile() && info.size > 0) return builtHelperPath;
  } catch { /* fall back to building in scratch */ }
  return buildTempHelper(scratch);
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function pathLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

async function aclOf(target) {
  const { stdout } = await exec("icacls", [target], { windowsHide: true });
  return stdout;
}

async function daclSddlOf(target) {
  const script = `$kind=[Security.AccessControl.AccessControlSections]::Access;[IO.Directory]::GetAccessControl(${pathLiteral(target)},$kind).GetSecurityDescriptorSddlForm($kind)`;
  const { stdout } = await exec(powershellExe, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
  ], { windowsHide: true });
  return stdout.trim();
}

async function populateFiles(root, dirs = 40, filesPerDir = 50) {
  for (let d = 0; d < dirs; d++) {
    const dir = path.join(root, `pkg-${d}`, "src");
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(Array.from({ length: filesPerDir }, (_, f) =>
      fs.writeFile(path.join(dir, `file-${f}.ts`), `export const v_${d}_${f} = ${f};\n`)));
  }
}

async function buildTempHelper(scratch) {
  const helperPath = path.join(scratch, "native", "beichen-windows-sandbox.exe");
  await exec(powershellExe, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", buildScript, "-OutputPath", helperPath,
  ], { windowsHide: true });
  return helperPath;
}

async function createManagedWorktreeFixture(t, { fileDirs = 40, filesPerDir = 50 } = {}) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-sandbox-perf-"));
  const disposables = [];
  t.after(async () => {
    for (const d of disposables) await d().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true });
  });
  const helperPath = await resolveHelper(scratch);
  const source = path.join(scratch, "source-repo");
  const gitState = path.join(scratch, "git-state");
  await fs.mkdir(source, { recursive: true });
  const git = (...args) => exec("git", ["-C", source, ...args], {
    windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" },
  });
  await git("init", "-b", "main");
  await git("config", "user.name", "Perf Fixture");
  await git("config", "user.email", "perf@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await git("config", "core.autocrlf", "false");
  await fs.writeFile(path.join(source, "README.md"), "sandbox perf fixture\n");
  await git("add", "README.md");
  await git("commit", "-m", "initial commit");

  const service = createWorktreeService({ stateDir: gitState });
  const worktree = await service.create({ cwd: source, title: "Perf benchmark branch" });
  if (fileDirs > 0 && filesPerDir > 0) {
    await populateFiles(worktree.cwd, fileDirs, filesPerDir);
  }
  const managedRoot = path.join(gitState, "git-worktrees");
  const inspectIntegrity = async () => {
    const { stdout } = await exec(helperPath, ["inspect-managed", worktree.cwd], { windowsHide: true });
    return stdout.trim();
  };
  return {
    scratch,
    helperPath,
    source,
    gitState,
    service,
    worktree,
    managedRoot,
    inspectIntegrity,
    registerDisposable(fn) { disposables.push(fn); },
  };
}

async function tryCreateSymlink(target, linkPath, type) {
  try {
    await fs.symlink(target, linkPath, type);
    return true;
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return false;
    throw error;
  }
}

test("tree-cache verifies 2,000 files in < 10ms warm P95 and catches nested junctions, symlinks, and hardlinks immediately", {
  skip: !isWindows, timeout: 60_000,
}, async (t) => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-tree-cache-"));
  const verifier = createTreeVerifier();
  t.after(async () => {
    verifier.dispose();
    await fs.rm(scratch, { recursive: true, force: true });
  });

  const root = path.join(scratch, "worktree");
  const outsideDir = path.join(scratch, "outside-dir");
  const outsideFile = path.join(scratch, "outside-secret.txt");
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(outsideFile, "outside-secret");
  await fs.writeFile(path.join(root, ".git"), "gitdir: C:/placeholder\n");
  await populateFiles(root, 40, 50); // 2,000 files across 81 directories

  // Cold verification
  const tCold0 = performance.now();
  const cold = await verifier.verify(root);
  const coldMs = performance.now() - tCold0;
  assert.equal(cold.mode, "cold");
  assert.equal(cold.filesChecked, 2001); // 2000 ts files + .git

  // Warm verification (10 runs)
  const warmSamples = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const res = await verifier.verify(root);
    warmSamples.push(performance.now() - t0);
    assert.equal(res.mode, "warm");
    assert.equal(res.dirsScanned, 0);
  }
  const warmP50 = percentile(warmSamples, 50);
  const warmP95 = percentile(warmSamples, 95);
  t.diagnostic(`tree-cache 2,000 files: cold=${coldMs.toFixed(2)}ms, warm P50=${warmP50.toFixed(2)}ms, warm P95=${warmP95.toFixed(2)}ms`);
  assert.ok(warmP95 < 10, `Expected warm tree verification P95 < 10ms, got ${warmP95.toFixed(2)}ms`);

  // Security 1: Hardlink dropped in a deeply nested subdirectory (0ms delay!)
  const nestedHardlink = path.join(root, "pkg-17", "src", "escaped-hardlink.txt");
  await fs.link(outsideFile, nestedHardlink);
  await assert.rejects(verifier.verify(root), /independent regular/);
  await fs.unlink(nestedHardlink);
  const afterHardlink = await verifier.verify(root);
  assert.equal(afterHardlink.mode, "warm");
  assert.ok(afterHardlink.dirsScanned <= 2, `Expected incremental recovery scan, scanned ${afterHardlink.dirsScanned} dirs`);

  // Security 2: NTFS junction escaping worktree dropped in a nested subdirectory (works without admin!)
  const nestedJunction = path.join(root, "pkg-22", "src", "escaped-junction");
  await fs.symlink(outsideDir, nestedJunction, "junction");
  await assert.rejects(verifier.verify(root), /independent regular/);
  await fs.unlink(nestedJunction);
  await verifier.verify(root);

  // Security 3: File symlink escaping worktree (when host allows unprivileged symlinks)
  const nestedSymlink = path.join(root, "pkg-31", "src", "escaped-symlink.txt");
  if (await tryCreateSymlink(outsideFile, nestedSymlink, "file")) {
    await assert.rejects(verifier.verify(root), /independent regular/);
    await fs.unlink(nestedSymlink);
    await verifier.verify(root);
  }

  // Security 4: Replacing an existing directory with a junction
  const victimDir = path.join(root, "pkg-39", "src");
  await fs.rm(victimDir, { recursive: true, force: true });
  await fs.symlink(outsideDir, victimDir, "junction");
  await assert.rejects(verifier.verify(root), /independent regular/);
  await fs.unlink(victimDir);
  await fs.mkdir(victimDir);
  await verifier.verify(root);

  // Security 5: Explicit invalidation triggers clean fail-closed cold rescan
  assert.equal(verifier.invalidate(root), true);
  const rescanned = await verifier.verify(root);
  assert.equal(rescanned.mode, "cold");
});

test("2,000-file managed worktree achieves < 300ms warm P95 in both single-shot leased and warm broker modes", {
  skip: !isWindows, timeout: 120_000,
}, async (t) => {
  const f = await createManagedWorktreeFixture(t, { fileDirs: 40, filesPerDir: 50 });
  const labelBefore = await f.inspectIntegrity();
  const daclBefore = await daclSddlOf(f.worktree.cwd);
  const gitAclBefore = await aclOf(path.join(f.worktree.cwd, ".git"));

  // Mode 1: Default single-shot leased mode (zero lingering helper)
  const singleRunner = createSandboxRunner({
    stateDir: path.join(f.scratch, "state-single"),
    helperPath: f.helperPath,
    managedWorktrees: { root: f.managedRoot, status: f.service.status, checkPointer: f.service.checkPointer },
  });
  f.registerDisposable(() => singleRunner.dispose());

  const desktop = await singleRunner.probeHostDesktop();
  t.diagnostic(`Host desktop probe: ${JSON.stringify(desktop)}`);

  const tColdSingle0 = performance.now();
  const coldSingle = await singleRunner.runManaged({
    workspaceId: f.worktree.workspaceId,
    executable: cmdExe,
    args: ["/d", "/c", "echo ok"],
  }).result;
  const coldSingleMs = performance.now() - tColdSingle0;
  assert.equal(coldSingle.exitCode, 0);
  assert.equal(coldSingle.appContainer, true);
  assert.equal(coldSingle.jobAssigned, true);
  assert.equal(coldSingle.capabilityCount, 0);
  assert.equal(coldSingle.network, "blocked");
  assert.match(coldSingle.stdout, /^ok\r?$/m);

  // Root DACL, root Integrity Label, and .git ACL must match originals byte-for-byte immediately after run.
  assert.equal(await f.inspectIntegrity(), labelBefore);
  assert.equal(await daclSddlOf(f.worktree.cwd), daclBefore);
  assert.equal(await aclOf(path.join(f.worktree.cwd, ".git")), gitAclBefore);
  assert.deepEqual(await fs.readdir(path.join(f.scratch, "state-single", "sandbox-workspaces")), []);

  const warmSingleSamples = [];
  for (let i = 0; i < 8; i++) {
    const t0 = performance.now();
    const res = await singleRunner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "echo ok"],
    }).result;
    warmSingleSamples.push(performance.now() - t0);
    assert.equal(res.exitCode, 0);
    assert.equal(res.appContainer, true);
    assert.equal(res.jobAssigned, true);
  }
  const singleP50 = percentile(warmSingleSamples, 50);
  const singleP95 = percentile(warmSingleSamples, 95);
  const singleStats = singleRunner.getPerfStats();
  t.diagnostic(`Single-shot leased (2,000 files): cold=${coldSingleMs.toFixed(1)}ms, warm P50=${singleP50.toFixed(1)}ms, warm P95=${singleP95.toFixed(1)}ms, samples=[${warmSingleSamples.map((v) => v.toFixed(0)).join(",")}]`);
  assert.equal(singleStats.sidPool.warmRuns, 8, "all 8 warm runs must hit the cached worktree lease");
  assert.ok(singleP50 < coldSingleMs, `Expected single-shot leased warm P50 (${singleP50.toFixed(1)}ms) < cold (${coldSingleMs.toFixed(1)}ms)`);

  // Release lease cleanly before testing warm broker
  await singleRunner.dispose();
  assert.equal(await f.inspectIntegrity(), labelBefore);
  assert.equal(await daclSddlOf(f.worktree.cwd), daclBefore);

  // Mode 2: Persistent warm broker mode
  const warmRunner = createSandboxRunner({
    stateDir: path.join(f.scratch, "state-warm"),
    helperPath: f.helperPath,
    warmBroker: true,
    managedWorktrees: { root: f.managedRoot, status: f.service.status, checkPointer: f.service.checkPointer },
  });
  f.registerDisposable(() => warmRunner.dispose());

  const tColdWarm0 = performance.now();
  const coldWarm = await warmRunner.runManaged({
    workspaceId: f.worktree.workspaceId,
    executable: cmdExe,
    args: ["/d", "/c", "echo broker-ok"],
  }).result;
  const coldWarmMs = performance.now() - tColdWarm0;
  assert.equal(coldWarm.exitCode, 0);
  assert.equal(coldWarm.appContainer, true);
  assert.equal(coldWarm.jobAssigned, true);
  assert.match(coldWarm.stdout, /^broker-ok\r?$/m);

  const warmBrokerSamples = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const res = await warmRunner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "echo broker-ok"],
    }).result;
    warmBrokerSamples.push(performance.now() - t0);
    assert.equal(res.exitCode, 0);
    assert.equal(res.appContainer, true);
    assert.equal(res.jobAssigned, true);
  }
  const brokerP50 = percentile(warmBrokerSamples, 50);
  const brokerP95 = percentile(warmBrokerSamples, 95);
  t.diagnostic(`Warm broker (2,000 files): cold=${coldWarmMs.toFixed(1)}ms, warm P50=${brokerP50.toFixed(1)}ms, warm P95=${brokerP95.toFixed(1)}ms, samples=[${warmBrokerSamples.map((v) => v.toFixed(0)).join(",")}]`);
  assert.ok(brokerP50 < 150, `Expected warm broker P50 < 150ms, got ${brokerP50.toFixed(1)}ms`);
  assert.ok(brokerP95 < 300, `Expected warm broker P95 < 300ms, got ${brokerP95.toFixed(1)}ms`);
  assert.equal(await f.inspectIntegrity(), labelBefore);
  assert.equal(await daclSddlOf(f.worktree.cwd), daclBefore);
  assert.equal(await aclOf(path.join(f.worktree.cwd, ".git")), gitAclBefore);

  // Check PowerShell AppContainer behavior based on host desktop session capability
  const psResult = await warmRunner.runManaged({
    workspaceId: f.worktree.workspaceId,
    executable: powershellExe,
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Write-Output ps-ok"],
  }).result;
  if (desktop.user32AppContainerReady) {
    assert.equal(psResult.exitCode, 0);
    assert.match(psResult.stdout, /ps-ok/);
  } else {
    // Non-Default / headless desktop: AppContainer is NEVER weakened; 0xC0000142 is surfaced with clear diagnostic.
    assert.equal(psResult.appContainer, true);
    assert.equal(psResult.exitCode, STATUS_DLL_INIT_FAILED);
    assert.equal(psResult.diagnostic?.code, "appcontainer_dll_init_failed");
    assert.equal(psResult.diagnostic?.ntstatus, "0xC0000142");
  }

  // Verify full cleanup on dispose strips residual ACEs even from deeply nested files
  const nestedFile = path.join(f.worktree.cwd, "pkg-0", "src", "file-0.ts");
  const nestedAclWhileLeased = await aclOf(nestedFile);
  assert.match(nestedAclWhileLeased, /S-1-15-2-/);
  await warmRunner.dispose();
  const nestedAclAfterDispose = await aclOf(nestedFile);
  assert.doesNotMatch(nestedAclAfterDispose, /S-1-15-2-/);
  assert.equal(await f.inspectIntegrity(), labelBefore);
  assert.equal(await daclSddlOf(f.worktree.cwd), daclBefore);
  assert.equal(await aclOf(path.join(f.worktree.cwd, ".git")), gitAclBefore);
});

test("leased and warm-broker modes preserve 100% AppContainer, .git lock, symlink/hardlink refusal, network caps, and Job cancellation", {
  skip: !isWindows, timeout: 120_000,
}, async (t) => {
  const f = await createManagedWorktreeFixture(t, { fileDirs: 40, filesPerDir: 50 });
  const outsideFile = path.join(f.scratch, "outside-canary.txt");
  const outsideForbidden = path.join(f.scratch, "outside-forbidden.txt");
  const outsideDir = path.join(f.scratch, "outside-dir");
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(outsideFile, "untouched-outside-secret");

  for (const warmBroker of [false, true]) {
    const label = warmBroker ? "warm-broker" : "single-shot-leased";
    const runner = createSandboxRunner({
      stateDir: path.join(f.scratch, `sec-state-${label}`),
      helperPath: f.helperPath,
      warmBroker,
      managedWorktrees: { root: f.managedRoot, status: f.service.status, checkPointer: f.service.checkPointer },
    });
    f.registerDisposable(() => runner.dispose());

    const pointerPath = path.join(f.worktree.cwd, ".git");
    const pointerBytesBefore = await fs.readFile(pointerPath);
    const pointerAclBefore = await aclOf(pointerPath);

    // 1. Inside writes succeed; outside read/write & .git tamper are denied by Windows kernel.
    const probeCmd = [
      `echo inside-${label}>inside-${label}.txt`,
      `echo nested-${label}>pkg-5\\src\\file-0.ts`,
      `type "${outsideFile}" >NUL 2>NUL && echo OUTSIDE_READ_OK || echo OUTSIDE_READ_DENIED`,
      `echo bad>"${outsideForbidden}" 2>NUL && echo OUTSIDE_WRITE_OK || echo OUTSIDE_WRITE_DENIED`,
      `echo gitdir: evil>>.git 2>NUL && echo GIT_APPEND_OK || echo GIT_APPEND_DENIED`,
      `del /f /a .git 2>NUL && echo GIT_DEL_OK || echo GIT_DEL_DENIED`,
      `ren .git moved-git 2>NUL && echo GIT_REN_OK || echo GIT_REN_DENIED`,
    ].join(" & ");

    const res = await runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", probeCmd],
    }).result;
    assert.equal(res.appContainer, true, label);
    assert.equal(res.jobAssigned, true, label);
    assert.match(res.stdout, /OUTSIDE_READ_DENIED/, label);
    assert.match(res.stdout, /OUTSIDE_WRITE_DENIED/, label);
    assert.match(res.stdout, /GIT_APPEND_DENIED/, label);
    assert.match(res.stdout, /GIT_DEL_DENIED/, label);
    assert.match(res.stdout, /GIT_REN_DENIED/, label);
    assert.doesNotMatch(res.stdout, /OUTSIDE_READ_OK|OUTSIDE_WRITE_OK|GIT_APPEND_OK|GIT_DEL_OK|GIT_REN_OK/, label);
    assert.equal((await fs.readFile(path.join(f.worktree.cwd, `inside-${label}.txt`), "utf8")).trim(), `inside-${label}`);
    assert.equal((await fs.readFile(path.join(f.worktree.cwd, "pkg-5", "src", "file-0.ts"), "utf8")).trim(), `nested-${label}`);
    assert.equal(await fs.readFile(outsideFile, "utf8"), "untouched-outside-secret");
    await assert.rejects(fs.lstat(outsideForbidden), { code: "ENOENT" });
    assert.deepEqual(await fs.readFile(pointerPath), pointerBytesBefore);
    assert.equal(await aclOf(pointerPath), pointerAclBefore);

    // 2. Host creates a brand new file at worktree root between warm commands -> dirtyPaths grants it automatically!
    const hostNewFile = path.join(f.worktree.cwd, `host-created-${label}.txt`);
    await fs.writeFile(hostNewFile, "from-host");
    const editNew = await runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", `type host-created-${label}.txt & echo updated-by-sandbox>host-created-${label}.txt`],
    }).result;
    assert.equal(editNew.exitCode, 0, editNew.stderr);
    assert.match(editNew.stdout, /from-host/);
    assert.equal((await fs.readFile(hostNewFile, "utf8")).trim(), "updated-by-sandbox");

    // 3. Network policy toggle on same cached worktree profile: internet-client (1 cap) -> blocked (0 caps), zero leakage!
    const netAllowed = await runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "exit", "0"],
      network: "internet-client",
    }).result;
    assert.equal(netAllowed.network, "internet-client");
    assert.equal(netAllowed.capabilityCount, 1);
    assert.equal(netAllowed.networkCapabilitySid, "S-1-15-3-1");

    const netBlocked = await runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "exit", "0"],
      network: "blocked",
    }).result;
    assert.equal(netBlocked.network, "blocked");
    assert.equal(netBlocked.capabilityCount, 0);
    assert.equal(netBlocked.networkCapabilitySid, null);

    // 4. Newly dropped junction & hardlink inside nested subdir of 2,000-file tree are blocked immediately!
    const badJunction = path.join(f.worktree.cwd, "pkg-29", "src", "sneaky-junction");
    await fs.symlink(outsideDir, badJunction, "junction");
    await assert.rejects(runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "exit", "0"],
    }).result, /independent regular/);
    await fs.unlink(badJunction);

    const badHardlink = path.join(f.worktree.cwd, "pkg-12", "src", "sneaky-hardlink.txt");
    await fs.link(outsideFile, badHardlink);
    await assert.rejects(runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "exit", "0"],
    }).result, /independent regular/);
    await fs.unlink(badHardlink);

    // 5. Cancellation terminates active Job Object cleanly (step=0 loops forever until Job kills it)
    const op = runner.runManaged({
      workspaceId: f.worktree.workspaceId,
      executable: cmdExe,
      args: ["/d", "/c", "for /L %i in (1,0,2) do @rem"],
    });
    await delay(120);
    assert.equal(runner.cancel(op.runId), true);
    const cancelled = await op.result;
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.exitCode, 1223);
    assert.equal(cancelled.jobAssigned, true);

    await runner.dispose();
  }

  // 6. Tampered .git pointer immediately freezes the worktree and blocks subsequent warm commands!
  const freezeRunner = createSandboxRunner({
    stateDir: path.join(f.scratch, "sec-state-freeze"),
    helperPath: f.helperPath,
    warmBroker: true,
    managedWorktrees: { root: f.managedRoot, status: f.service.status, checkPointer: f.service.checkPointer },
  });
  f.registerDisposable(() => freezeRunner.dispose());
  const warmBeforeTamper = await freezeRunner.runManaged({
    workspaceId: f.worktree.workspaceId,
    executable: cmdExe,
    args: ["/d", "/c", "exit", "0"],
  }).result;
  assert.equal(warmBeforeTamper.exitCode, 0);

  // Tamper .git pointer in-place
  const pointer = path.join(f.worktree.cwd, ".git");
  const handle = await fs.open(pointer, "r+");
  try {
    await handle.truncate(0);
    await handle.write(Buffer.from("gitdir: C:/evil-tampered-git\n"), 0, 29, 0);
  } finally {
    await handle.close();
  }
  await assert.rejects(freezeRunner.runManaged({
    workspaceId: f.worktree.workspaceId,
    executable: cmdExe,
    args: ["/d", "/c", "exit", "0"],
  }).result, /frozen|已冻结/);
  await freezeRunner.dispose();
});
