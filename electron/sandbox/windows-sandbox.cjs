"use strict";

const { spawn, execFile } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { inspectWorkspacePath, isInside, pathKey, relativePath, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { decodeConsoleText } = require("./console-text.cjs");
const { createTreeVerifier, verifyTreeDirect } = require("./tree-cache.cjs");
const { createWorktreeSidPool } = require("./sid-pool.cjs");

const STATUS_DLL_INIT_FAILED = 0xC0000142;

const NATIVE_ID = /^[a-f0-9]{32}$/;
const WORKTREE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const RECEIPT = /^run-([a-f0-9]{32})\.json$/;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const HOOK_EVENT_LIMIT = 80 * 1024;
const HOOK_TEXT_LIMIT = 12 * 1024;
const HOOK_RESULT_LIMIT = 80 * 1024;
const HOOK_EVENT_FILE = "hook-event.json";
const HOOK_RESULT_FILE = "hook-result.json";
const INTERNET_CLIENT_SID = "S-1-15-3-1";
const TOOLCHAIN_SID = /^S-1-15-3-1024(?:-\d+){8}$/;
const SHARING_RETRY_MS = [10, 25, 50, 100, 200, 400];
const SHARING_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
const exec = promisify(execFile);

function newId() {
  return randomBytes(16).toString("hex");
}

function validateNetworkPolicy(network) {
  if (network !== "blocked" && network !== "internet-client") throw new Error("Invalid Windows sandbox network policy");
}

// The extra environment one command may receive (electron/sandbox/environment-policy.cjs builds it):
// non-secret variables, toolchain folders appended to Path and the toolchain read capability. The
// helper checks every field again before it builds the environment block.
function normalizeEnvironment(environment) {
  if (environment === undefined) return undefined;
  if (!environment || typeof environment !== "object" || Array.isArray(environment) ||
    Object.keys(environment).some((key) => !["variables", "path", "toolchainRead"].includes(key))) {
    throw new Error("Invalid sandbox environment");
  }
  const variables = environment.variables ?? {};
  const entries = environment.path ?? [];
  if (!variables || typeof variables !== "object" || Array.isArray(variables) ||
    Object.values(variables).some((value) => typeof value !== "string" || value.includes("\0")) ||
    !Array.isArray(entries) || entries.some((entry) => typeof entry !== "string" || !path.win32.isAbsolute(entry) || entry.includes(";")) ||
    (environment.toolchainRead !== undefined && typeof environment.toolchainRead !== "boolean")) {
    throw new Error("Invalid sandbox environment");
  }
  const unique = [];
  for (const entry of entries) if (!unique.some((existing) => pathKey(existing) === pathKey(entry))) unique.push(entry);
  return { variables: { ...variables }, path: unique, toolchainRead: environment.toolchainRead === true };
}

function cancelledResult(runId) {
  return {
    runId, cancelled: true, exitCode: null, appContainer: false, jobAssigned: false,
    stdout: "", stderr: "", stdoutBytes: 0, stderrBytes: 0, truncated: false,
  };
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

async function verifiedDirectory(target) {
  const info = await fs.lstat(target);
  if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await fs.realpath(target)) !== pathKey(target)) {
    throw new Error("Invalid disposable sandbox directory");
  }
  return target;
}

async function verifyTree(root) {
  await verifyTreeDirect(root);
}

async function writeReceipt(file, data) {
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(data));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function replaceReceipt(staged, receipt) {
  // MoveFileExW can deny replacement while another process reads the old
  // receipt, even when that reader's handle allows FILE_SHARE_DELETE.
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(staged, receipt);
      return;
    } catch (error) {
      const wait = SHARING_RETRY_MS[attempt];
      if (process.platform !== "win32" || !SHARING_ERRORS.has(error.code) || wait === undefined) throw error;
      await delay(wait);
    }
  }
}

function capture(stream, limit = OUTPUT_LIMIT) {
  const chunks = [];
  let retained = 0;
  let received = 0;
  stream.on("data", (chunk) => {
    received += chunk.length;
    if (retained < limit) {
      const part = chunk.subarray(0, limit - retained);
      chunks.push(part);
      retained += part.length;
    }
  });
  // UTF-8 when it is UTF-8, otherwise the console code page Windows PowerShell writes in (code page 936 on Chinese systems).
  return () => ({ text: decodeConsoleText(Buffer.concat(chunks, retained), { truncated: received > retained }), bytes: received,
    truncated: received > retained });
}

function parseHookEvent(encoded) {
  if (typeof encoded !== "string" || Buffer.byteLength(encoded, "utf8") > HOOK_EVENT_LIMIT) throw new Error("Invalid sandbox hook event size");
  const input = JSON.parse(encoded);
  const common = ["schemaVersion", "event"];
  const allowed = {
    UserPromptSubmit: [...common, "text", "textOmitted"],
    PreToolUse: [...common, "tool", "path"],
    PostToolUse: [...common, "tool", "path", "isError", "text", "textOmitted"],
    Stop: [...common, "outcome"],
  };
  if (!input || typeof input !== "object" || Array.isArray(input) || input.schemaVersion !== 1 ||
    !Object.hasOwn(allowed, input.event) || Object.keys(input).some((key) => !allowed[input.event].includes(key)) ||
    (input.tool !== undefined && (typeof input.tool !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/i.test(input.tool))) ||
    (input.isError !== undefined && typeof input.isError !== "boolean") ||
    (input.outcome !== undefined && !["completed", "error"].includes(input.outcome)) ||
    (input.textOmitted !== undefined && (input.textOmitted !== true || input.text !== undefined)) ||
    (input.text !== undefined && (typeof input.text !== "string" || !input.text.isWellFormed() ||
      input.text.includes("\0") || Buffer.byteLength(input.text, "utf8") > HOOK_TEXT_LIMIT))) {
    throw new Error("Invalid sandbox hook event fields");
  }
  if (input.path !== undefined && (typeof input.path !== "string" || input.path.length >= 480 ||
    relativePath(input.path) !== input.path || /(?:^|\/)\.(?:codex|claude|gemini|pi|agents)(?:\/|$)/i.test(input.path))) {
    throw new Error("Invalid sandbox hook event path");
  }
  return input;
}

async function readHookResult(directory) {
  const checked = await inspectWorkspacePath(directory, HOOK_RESULT_FILE);
  if (!checked.info) return undefined;
  if (checked.info.nlink !== 1 || checked.info.size > HOOK_RESULT_LIMIT) throw new Error("Sandbox hook output exceeds its allowed file bounds");
  const handle = await fs.open(checked.absolute, "r");
  try {
    const stat = await handle.stat();
    const same = (other) => stat.isFile() && other && other.dev === stat.dev && other.ino === stat.ino &&
      other.size === stat.size && other.nlink === 1 && other.mtimeMs === stat.mtimeMs;
    if (!same(checked.info)) throw new Error("Sandbox hook output was replaced");
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const current = await inspectWorkspacePath(directory, HOOK_RESULT_FILE);
    if (size !== stat.size || !same(current.info) || !same(await handle.stat())) throw new Error("Sandbox hook output changed while reading");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } finally { await handle.close(); }
}

function createSandboxRunner({ stateDir, helperPath, managedWorktrees, warmBroker = false } = {}) {
  if (typeof stateDir !== "string" || !stateDir || typeof helperPath !== "string" || !helperPath) {
    throw new Error("App-owned sandbox storage and the native helper path are required");
  }
  const storage = path.resolve(stateDir);
  const helper = path.resolve(helperPath);
  const worktreeRoot = managedWorktrees && typeof managedWorktrees.root === "string" && path.isAbsolute(managedWorktrees.root)
    ? path.resolve(managedWorktrees.root) : undefined;
  if (managedWorktrees && (!worktreeRoot || path.basename(worktreeRoot) !== "git-worktrees" || typeof managedWorktrees.status !== "function")) {
    throw new Error("An app-owned Worktree root and authoritative status resolver are required");
  }
  const active = new Map();
  const occupied = new Set();
  const treeVerifier = createTreeVerifier();
  const sidPool = createWorktreeSidPool({ storage, helper, warmBroker });
  const worktreeRegCache = new Map();
  let capabilities;
  let networkCapabilities;
  let desktopCapabilities;

  async function rootDirectory() {
    if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Native isolation is unavailable on this host");
    const info = await statIfPresent(helper);
    if (!info?.isFile() || info.isSymbolicLink()) throw new Error("The Windows sandbox helper has not been built");
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    await verifiedDirectory(storage);
    const root = path.join(storage, "sandbox-workspaces");
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return verifiedDirectory(root);
  }

  async function workspaceFor(workspaceId, existingRoot) {
    if (typeof workspaceId !== "string" || !NATIVE_ID.test(workspaceId)) throw new Error("Invalid sandbox workspace ID");
    const root = existingRoot || await rootDirectory();
    const parent = path.join(root, `sandbox-${workspaceId}`);
    if (!isInside(root, parent)) throw new Error("Sandbox workspace is outside managed storage");
    await verifiedDirectory(parent);
    return {
      workspaceId,
      parent,
      cwd: await verifiedDirectory(path.join(parent, "workspace")),
      temporaryDir: await verifiedDirectory(path.join(parent, "temporary")),
    };
  }

  async function createWorkspace() {
    const root = await rootDirectory();
    const workspaceId = newId();
    const parent = path.join(root, `sandbox-${workspaceId}`);
    await fs.mkdir(parent, { mode: 0o700 });
    try {
      await fs.mkdir(path.join(parent, "workspace"), { mode: 0o700 });
      await fs.mkdir(path.join(parent, "temporary"), { mode: 0o700 });
    } catch (error) {
      await fs.rm(await verifiedDirectory(parent), { recursive: true, force: true });
      throw error;
    }
    const result = await workspaceFor(workspaceId, root);
    return { workspaceId, cwd: result.cwd, temporaryDir: result.temporaryDir };
  }

  function frozenError(reason) {
    return Object.assign(new Error(`工作树的 Git 指针已改变（${reason ?? "changed"}），工作树已冻结，不会再运行命令。 · ` +
      `The Worktree's Git pointer changed (${reason ?? "changed"}), so the Worktree is frozen and runs nothing.`), { code: "worktree_frozen" });
  }

  async function readWorktreeGitDir(root) {
    try {
      const pointerPath = path.join(root, ".git");
      const info = await fs.lstat(pointerPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return undefined;
      const content = (await fs.readFile(pointerPath, "utf8")).trim();
      if (!content.startsWith("gitdir:")) return undefined;
      const target = content.slice("gitdir:".length).trim();
      return path.isAbsolute(target) ? target : path.resolve(root, target);
    } catch {
      return undefined;
    }
  }

  async function registeredWorktree(workspaceId, relativeCwd = "") {
    if (!worktreeRoot || typeof workspaceId !== "string" || !WORKTREE_ID.test(workspaceId)) {
      throw new Error("Managed Worktree isolation is unavailable or has an invalid workspace ID");
    }
    await verifiedDirectory(worktreeRoot);
    const root = path.join(worktreeRoot, workspaceId);

    // Fast path: when checkPointer is available and this worktree's registration was already verified,
    // verify root directory identity + SQLite/disk .git pointer + HEAD branch ref (~1ms) instead of spawning 3x git (~110ms).
    const cached = worktreeRegCache.get(workspaceId);
    if (cached && typeof managedWorktrees.checkPointer === "function") {
      try {
        const rootStat = await fs.lstat(root, { bigint: true });
        const identity = `${rootStat.dev}:${rootStat.ino}`;
        if (rootStat.isDirectory() && !rootStat.isSymbolicLink() && identity === cached.rootIdentity &&
          pathKey(await fs.realpath(root)) === pathKey(root)) {
          const ptr = await managedWorktrees.checkPointer({ workspaceId });
          if (ptr?.frozen) {
            worktreeRegCache.delete(workspaceId);
            throw frozenError(ptr.frozenReason);
          }
          let branchOk = true;
          if (cached.gitDir && cached.branchRef) {
            const headText = (await fs.readFile(path.join(cached.gitDir, "HEAD"), "utf8")).trim();
            branchOk = headText === `ref: ${cached.branchRef}`;
          }
          if (branchOk) {
            const cwd = relativeCwd === "" ? root : path.resolve(root, relativePath(relativeCwd));
            if (cwd !== root && !isInside(root, cwd)) throw new Error("The sandbox working directory is outside its Worktree");
            await verifiedDirectory(cwd);
            return { workspaceId, root, cwd };
          }
        }
      } catch (error) {
        if (error?.code === "worktree_frozen" || /Unsafe workspace path|outside its Worktree/.test(error?.message || "")) throw error;
      }
      worktreeRegCache.delete(workspaceId);
    }

    const status = await managedWorktrees.status({ workspaceId });
    // r3-safety: a Worktree whose .git pointer changed is frozen; nothing runs there.
    if (status?.frozen) {
      worktreeRegCache.delete(workspaceId);
      throw frozenError(status.frozenReason);
    }
    if (status?.workspaceId !== workspaceId || !status.exists || !status.registered || !status.branchMatches ||
      typeof status.cwd !== "string" || pathKey(path.resolve(status.cwd)) !== pathKey(root)) {
      worktreeRegCache.delete(workspaceId);
      throw new Error("The selected Worktree is not registered at its app-owned location");
    }
    await verifiedDirectory(root);
    if (typeof managedWorktrees.checkPointer === "function") {
      const rootStat = await fs.lstat(root, { bigint: true });
      const gitDir = await readWorktreeGitDir(root);
      worktreeRegCache.set(workspaceId, {
        root,
        rootIdentity: `${rootStat.dev}:${rootStat.ino}`,
        gitDir,
        branchRef: typeof status.branch === "string" && status.branch ? `refs/heads/${status.branch}` : undefined,
        verifiedAt: Date.now(),
      });
    }
    // The registry checked the .git pointer against the registered Git directory and ran Git with that directory
    // explicitly; Git is not run here with a pointer a previous command could have written.
    const cwd = relativeCwd === "" ? root : path.resolve(root, relativePath(relativeCwd));
    if (cwd !== root && !isInside(root, cwd)) throw new Error("The sandbox working directory is outside its Worktree");
    await verifiedDirectory(cwd);
    return { workspaceId, root, cwd };
  }

  async function recoverRun(workspace, id, binding, record) {
    if (record?.leased && binding) {
      const leaseFile = await sidPool.leaseFileFor(binding.workspaceId);
      await exec(helper, ["cleanup-managed-lease", binding.workspaceId, binding.root, leaseFile], {
        windowsHide: true, timeout: 15_000,
      }).catch(() => {});
      await fs.unlink(path.join(workspace.parent, `pointer-${id}.sddl`)).catch((error) => { if (error.code !== "ENOENT") throw error; });
      await fs.unlink(path.join(workspace.parent, `dirty-${id}.json`)).catch((error) => { if (error.code !== "ENOENT") throw error; });
      return;
    }
    const command = [binding ? "cleanup-managed" : "cleanup", id, workspace.cwd, workspace.temporaryDir];
    if (binding) command.push(binding.root);
    await exec(helper, command, { windowsHide: true, timeout: 15_000 });
  }

  async function withManagedLease(workspaceId, operation, skipBusy = false) {
    if (typeof workspaceId !== "string" || !WORKTREE_ID.test(workspaceId)) throw new Error("Invalid managed Worktree ID");
    await rootDirectory();
    const directory = path.join(storage, "sandbox-managed-leases");
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await verifiedDirectory(directory);
    const leasePath = path.join(directory, `${workspaceId}.sqlite`);
    const info = await statIfPresent(leasePath);
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error("Invalid managed Worktree lease");
    const lease = new DatabaseSync(leasePath);
    let acquired = false;
    try {
      try {
        lease.exec("BEGIN IMMEDIATE");
        acquired = true;
      } catch (error) {
        if (error.errcode !== 5) throw error;
        if (skipBusy) return false;
        throw new Error("The managed Worktree already has a running sandbox command");
      }
      return await operation();
    } finally {
      try {
        if (acquired) lease.exec("ROLLBACK");
      } finally {
        lease.close();
      }
    }
  }

  async function recoverWorkspace(workspace, skipBusy = false, onlyManagedId) {
    let recoveredManaged = false;
    for (const name of await fs.readdir(workspace.parent)) {
      const match = RECEIPT.exec(name);
      if (!match) continue;
      const receipt = path.join(workspace.parent, name);
      const info = await fs.lstat(receipt);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid AppContainer cleanup receipt");
      const record = JSON.parse(await fs.readFile(receipt, "utf8"));
      if (record?.id !== match[1] || !Number.isSafeInteger(record.ownerPid) || record.ownerPid < 1) {
        throw new Error("Invalid AppContainer cleanup receipt");
      }
      if (onlyManagedId && record.worktreeId !== onlyManagedId) continue;
      if (alive(record.helperPid) || (!record.helperPid && alive(record.ownerPid))) {
        if (skipBusy) continue;
        throw new Error("The sandbox work area already has a running command");
      }
      // A supervisor can be launching before its PID reaches the receipt.
      // Give an ownerless launch time to observe stdin EOF before cleanup.
      if (!record.helperPid && Date.now() - info.mtimeMs < 10_000) {
        if (skipBusy) continue;
        throw new Error("Recovering an interrupted sandbox launch");
      }
      const recover = async () => {
        if (!await statIfPresent(receipt)) return false;
        const binding = record.worktreeId ? await registeredWorktree(record.worktreeId) : undefined;
        await recoverRun(workspace, record.id, binding, record);
        await fs.unlink(receipt);
        for (const entry of [`${receipt}.next`, path.join(workspace.parent, `report-${record.id}.json`),
          path.join(workspace.parent, `environment-${record.id}.json`),
          path.join(workspace.parent, `dirty-${record.id}.json`),
          path.join(workspace.parent, `pointer-${record.id}.sddl`),
          path.join(workspace.parent, `integrity-${record.id}.json.next`)]) {
          await fs.unlink(entry).catch((error) => { if (error.code !== "ENOENT") throw error; });
        }
        return Boolean(binding);
      };
      const cleaned = record.worktreeId && !onlyManagedId
        ? await withManagedLease(record.worktreeId, recover, skipBusy)
        : await recover();
      if (cleaned) recoveredManaged = true;
    }
    return recoveredManaged;
  }

  function cancel(runId) {
    const operation = active.get(runId);
    if (!operation || operation.cancelled) return false;
    operation.cancelled = true;
    if (operation.cancelBroker) operation.cancelBroker();
    if (operation.child) operation.child.stdin.end("cancel\n");
    return true;
  }

  function validateReportAndBuildResult({
    runId, report, output, errorOutput, exitCodeProcess, network, environment, terminal, hookResult,
  }) {
    const internetClient = network === "internet-client";
    const toolchainRead = environment?.toolchainRead === true;
    if (exitCodeProcess !== 0 || report.error || !report.appContainer || !report.jobAssigned || report.network !== network ||
      report.capabilityCount !== (internetClient ? 1 : 0) + (toolchainRead ? 1 : 0) ||
      report.networkCapabilitySid !== (internetClient ? INTERNET_CLIENT_SID : null) ||
      report.toolchainRead !== toolchainRead || (toolchainRead && !TOOLCHAIN_SID.test(report.toolchainCapabilitySid ?? "")) ||
      report.pathEntries !== (environment?.path.length ?? 0) ||
      (terminal && report.conpty !== true) ||
      report.profileCleanup !== 0 || report.aclCleanup !== true || !Number.isInteger(report.exitCode)) {
      throw new Error(report.error || errorOutput.text.trim() || "The native sandbox did not verify process isolation");
    }
    const dllInitFailed = report.exitCode === STATUS_DLL_INIT_FAILED && output.bytes === 0 && errorOutput.bytes === 0;
    return {
      runId, exitCode: report.exitCode, cancelled: Boolean(report.cancelled), childPid: report.childPid,
      appContainer: true, jobAssigned: true, network: report.network,
      capabilityCount: report.capabilityCount, networkCapabilitySid: report.networkCapabilitySid,
      toolchainRead, ...(toolchainRead ? { toolchainCapabilitySid: report.toolchainCapabilitySid } : {}),
      ...(terminal ? { conpty: true } : {}),
      ...(hookResult === undefined ? {} : { hookResult }),
      ...(dllInitFailed ? {
        diagnostic: {
          code: "appcontainer_dll_init_failed",
          ntstatus: "0xC0000142",
          message: "Child exited with 0xC0000142 (STATUS_DLL_INIT_FAILED) before producing output. Non-interactive or custom desktop sessions outside WinSta0\\Default prevent user32.dll-linked binaries (such as powershell.exe) from initializing inside an AppContainer.",
        },
      } : {}),
      stdout: output.text, stderr: errorOutput.text, stdoutBytes: output.bytes, stderrBytes: errorOutput.bytes,
      truncated: !terminal && (output.truncated || errorOutput.truncated),
    };
  }

  async function launch({ workspaceId, executable, args, runId, operation, binding, terminal, hookEvent, network, environment }) {
    const workspace = await workspaceFor(workspaceId);
    await recoverWorkspace(workspace);
    const treeCheck = await treeVerifier.verify(binding?.root || workspace.cwd, { cacheable: true });
    await treeVerifier.verify(workspace.temporaryDir, { cacheable: false });
    if (operation.cancelled) return cancelledResult(runId);

    const useLeased = Boolean(binding && !terminal);
    if (terminal && binding && await sidPool.hasLease(binding.workspaceId)) {
      await sidPool.release(binding.workspaceId, binding.root);
    }

    const receipt = path.join(workspace.parent, `run-${runId}.json`);
    const nextReceipt = `${receipt}.next`;
    const reportPath = path.join(workspace.parent, `report-${runId}.json`);
    const receiptData = {
      id: runId,
      ownerPid: process.pid,
      ...(binding ? { worktreeId: binding.workspaceId } : {}),
      ...(useLeased ? { leased: true } : {}),
    };
    await writeReceipt(receipt, receiptData);
    const environmentPath = path.join(workspace.parent, `environment-${runId}.json`);
    const dirtyPath = path.join(workspace.parent, `dirty-${runId}.json`);
    const dirtyCandidates = useLeased
      ? (treeCheck.mode === "cold" && !treeCheck.hadPreviousRoot && await sidPool.hasLease(binding.workspaceId)
        ? (treeCheck.rootEntries || [])
        : treeCheck.newPaths)
      : [];
    const hasDirty = useLeased && dirtyCandidates.length > 0;
    const dropTempFiles = async () => {
      if (environment && !sidPool.warmBroker) {
        await fs.unlink(environmentPath).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
      if (hasDirty && !sidPool.warmBroker) {
        await fs.unlink(dirtyPath).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
    };

    if (hookEvent) {
      // Recovery can identify the managed capsule before any event data exists.
      try { await writeReceipt(path.join(workspace.temporaryDir, HOOK_EVENT_FILE), hookEvent); }
      catch (error) { await fs.unlink(receipt); throw error; }
      if (operation.cancelled) {
        await fs.unlink(receipt);
        return cancelledResult(runId);
      }
    }

    // Fast path: persistent warm broker for managed worktrees when enabled.
    if (useLeased && sidPool.warmBroker) {
      let execResult;
      try {
        execResult = await sidPool.execWarm({
          workspaceId: binding.workspaceId,
          worktreeRoot: binding.root,
          runId,
          workspace: workspace.cwd,
          temporary: workspace.temporaryDir,
          cwd: binding.cwd,
          executable,
          args,
          network,
          environment,
          dirtyPaths: dirtyCandidates,
          operation,
        });
      } catch (error) {
        await recoverRun(workspace, runId, binding, receiptData).catch(() => {});
        await fs.unlink(receipt).catch(() => {});
        throw error;
      }
      const { report, output, errorOutput } = execResult;
      if (report.profileCleanup === 0 && report.aclCleanup === true) {
        await fs.unlink(receipt).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
      const hookResult = hookEvent && !report.cancelled ? await readHookResult(workspace.temporaryDir) : undefined;
      return validateReportAndBuildResult({
        runId, report, output, errorOutput, exitCodeProcess: 0, network, environment, terminal, hookResult,
      });
    }

    if (environment) {
      try { await writeReceipt(environmentPath, environment); }
      catch (error) { await fs.unlink(receipt); throw error; }
    }
    if (hasDirty) {
      try { await writeReceipt(dirtyPath, dirtyCandidates); }
      catch (error) { await dropTempFiles(); await fs.unlink(receipt); throw error; }
    }

    let command;
    if (useLeased) {
      const leaseFile = await sidPool.leaseFileFor(binding.workspaceId);
      const mode = network === "internet-client" ? "run-managed-leased-internet-client" : "run-managed-leased";
      command = [mode, runId, String(process.pid), workspace.cwd, workspace.temporaryDir, reportPath, executable,
        binding.root, binding.cwd, leaseFile];
    } else {
      const baseMode = terminal ? "run-managed-terminal" : binding ? "run-managed" : "run";
      const mode = network === "internet-client" ? `${baseMode}-internet-client` : baseMode;
      command = [mode, runId, String(process.pid), workspace.cwd, workspace.temporaryDir, reportPath, executable];
      if (binding) command.push(binding.root, binding.cwd);
      if (terminal) command.push(String(terminal.columns), String(terminal.rows));
    }

    const child = spawn(helper, [...command, ...args], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    operation.child = child;
    child.stdin.on("error", () => {}); // Cancellation can race normal pipe closure.
    const readOutput = capture(child.stdout, terminal ? 0 : OUTPUT_LIMIT);
    const readError = capture(child.stderr, terminal ? 16_384 : OUTPUT_LIMIT);
    if (terminal) {
      child.stdout.on("data", terminal.onOutput);
      child.stderr.on("data", terminal.onControl);
      terminal.onScratch?.(workspace.temporaryDir);
    }
    const closed = new Promise((resolve) => {
      let error;
      child.on("error", (failure) => { error = failure; });
      child.once("close", (code) => resolve({ code, error }));
    });
    if (operation.cancelled) child.stdin.end("cancel\n");
    let receiptError;
    if (child.pid) {
      try {
        await writeReceipt(nextReceipt, { ...receiptData, helperPid: child.pid });
        await replaceReceipt(nextReceipt, receipt);
      } catch (error) {
        receiptError = error;
        child.stdin.end("cancel\n");
      } finally {
        await fs.unlink(nextReceipt).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
    }

    const exit = await closed;
    await dropTempFiles();
    const output = readOutput();
    const errorOutput = readError();
    const reportInfo = await statIfPresent(reportPath);
    if (!reportInfo?.isFile() || reportInfo.isSymbolicLink()) {
      if (exit.error && child.pid === undefined) await fs.unlink(receipt);
      else {
        await recoverRun(workspace, runId, binding, receiptData);
        await fs.unlink(receipt);
      }
      throw new Error(errorOutput.text.trim() || exit.error?.message || "The native sandbox did not produce a verified result");
    }
    const report = JSON.parse(await fs.readFile(reportPath, "utf8"));
    if (report.profileCleanup === 0 && (!binding || report.aclCleanup === true)) {
      await fs.unlink(receipt);
      await fs.unlink(reportPath);
    }
    if (receiptError) throw receiptError;
    if (useLeased && binding) sidPool.recordRun(binding.workspaceId, binding.root, Boolean(report.leaseWarm));
    const hookResult = hookEvent && !report.cancelled ? await readHookResult(workspace.temporaryDir) : undefined;
    return validateReportAndBuildResult({
      runId, report, output, errorOutput, exitCodeProcess: exit.code, network, environment, terminal, hookResult,
    });
  }

  function start(key, executable, args, signal, startWork) {
    if (typeof executable !== "string" || !path.isAbsolute(executable) || executable.includes("\0") ||
      !Array.isArray(args) || args.some((value) => typeof value !== "string" || value.includes("\0"))) {
      throw new Error("A valid absolute executable and argument array are required");
    }
    if (signal != null && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
      throw new TypeError("Expected an AbortSignal");
    }
    if (occupied.has(key)) throw new Error("The sandbox work area already has a running command");
    const runId = newId();
    const operation = { cancelled: false, child: undefined };
    active.set(runId, operation);
    occupied.add(key);
    const abort = () => cancel(runId);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const result = startWork(runId, operation).finally(() => {
      signal?.removeEventListener("abort", abort);
      active.delete(runId);
      occupied.delete(key);
    });
    return { runId, result, cancel: abort };
  }

  function run({ workspaceId, executable, args = [], signal, network = "blocked", environment } = {}) {
    if (typeof workspaceId !== "string" || !NATIVE_ID.test(workspaceId)) throw new Error("Invalid sandbox workspace ID");
    validateNetworkPolicy(network);
    const extra = normalizeEnvironment(environment);
    return start(workspaceId, executable, args, signal, (runId, operation) =>
      launch({ workspaceId, executable, args, runId, operation, network, environment: extra }));
  }

  async function cleanOwnedWorkspace(workspace) {
    const owned = await workspaceFor(workspace.workspaceId);
    const receipts = (await fs.readdir(owned.parent)).filter((name) => RECEIPT.test(name));
    if (!receipts.length) {
      treeVerifier.evict(owned.cwd);
      await fs.rm(owned.parent, { recursive: true, force: true });
    }
  }

  async function recoverOwnedWorkspaces(onlyManagedId) {
    const root = await rootDirectory();
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^sandbox-[a-f0-9]{32}$/.test(entry.name)) continue;
      const workspace = await workspaceFor(entry.name.slice("sandbox-".length), root);
      if (await recoverWorkspace(workspace, !onlyManagedId, onlyManagedId)) await cleanOwnedWorkspace(workspace);
    }
  }

  function startManaged({ workspaceId, relativeCwd = "", executable, args = [], signal, hookEvent, network = "blocked", environment } = {}, terminal) {
    if (!worktreeRoot || typeof workspaceId !== "string" || !WORKTREE_ID.test(workspaceId)) {
      throw new Error("Managed Worktree isolation is unavailable or has an invalid workspace ID");
    }
    validateNetworkPolicy(network);
    if (network !== "blocked" && (terminal || hookEvent !== undefined)) throw new Error("This sandbox operation requires network blocking");
    if (terminal && hookEvent !== undefined) throw new Error("An interactive terminal does not take a sandbox hook event");
    const envelope = hookEvent === undefined ? undefined : parseHookEvent(hookEvent);
    const extra = normalizeEnvironment(environment);
    return start(`worktree:${workspaceId}`, executable, args, signal, async (runId, operation) => {
      return withManagedLease(workspaceId, async () => {
        const binding = await registeredWorktree(workspaceId, relativeCwd);
        await recoverOwnedWorkspaces(workspaceId);
        const capsule = await createWorkspace();
        try {
          const result = await launch({ workspaceId: capsule.workspaceId, executable, args, runId, operation, binding, terminal, hookEvent: envelope, network,
            environment: extra });
          // r3-safety: the kernel denies the run any write to .git; check the pointer again anyway and freeze on a change.
          const after = await (managedWorktrees.checkPointer ?? managedWorktrees.status)({ workspaceId }).catch(() => undefined);
          return after?.frozen && result && typeof result === "object" ? { ...result, frozen: true, frozenReason: after.frozenReason } : result;
        } finally {
          await cleanOwnedWorkspace(capsule);
        }
      });
    });
  }

  function withManagedWorktreeLease(workspaceId, operation) {
    return withManagedLease(workspaceId, async () => {
      await recoverOwnedWorkspaces(workspaceId);
      const root = worktreeRoot ? path.join(worktreeRoot, workspaceId) : undefined;
      await sidPool.release(workspaceId, root);
      if (root) treeVerifier.evict(root);
      worktreeRegCache.delete(workspaceId);
      return operation();
    });
  }

  async function releaseWorktreeLease(workspaceId) {
    const root = worktreeRoot ? path.join(worktreeRoot, workspaceId) : undefined;
    await sidPool.release(workspaceId, root);
    if (root) treeVerifier.evict(root);
    worktreeRegCache.delete(workspaceId);
  }

  function probeHostDesktop() {
    desktopCapabilities ||= (async () => {
      try {
        await rootDirectory();
        const { stdout } = await exec(helper, ["probe-desktop"], { windowsHide: true, timeout: 6_000 });
        return JSON.parse(String(stdout).trim().split(/\r?\n/).at(-1));
      } catch (error) {
        return {
          windowStation: "",
          desktop: "",
          userInteractive: false,
          isDefaultDesktop: false,
          allAppPackagesAllowed: false,
          user32AppContainerReady: false,
          reason: error.stderr?.trim() || error.message,
        };
      }
    })();
    return desktopCapabilities;
  }

  function getPerfStats() {
    return { treeCache: treeVerifier.stats(), sidPool: sidPool.stats() };
  }

  async function dispose() {
    treeVerifier.dispose();
    worktreeRegCache.clear();
    await sidPool.dispose();
  }

  function runManaged(request) {
    return startManaged(request);
  }

  function openManagedTerminal(request, terminal) {
    if (!terminal || !Number.isInteger(terminal.columns) || terminal.columns < 20 || terminal.columns > 240 ||
      !Number.isInteger(terminal.rows) || terminal.rows < 4 || terminal.rows > 120 ||
      typeof terminal.onOutput !== "function" || typeof terminal.onControl !== "function" ||
      (terminal.onScratch !== undefined && typeof terminal.onScratch !== "function")) {
      throw new Error("Invalid Windows terminal configuration");
    }
    const run = startManaged(request, terminal);
    return {
      ...run,
      sendControl(line) {
        const operation = active.get(run.runId);
        if (!operation?.child || operation.cancelled || operation.child.stdin.destroyed) {
          return Promise.reject(new Error("The native terminal is closed"));
        }
        if (typeof line !== "string" || !line.length || line.length > 90_032 || /[\r\n\0]/.test(line)) {
          return Promise.reject(new Error("Invalid terminal control request"));
        }
        return new Promise((resolve, reject) => {
          operation.child.stdin.write(line + "\n", (error) => error ? reject(error) : resolve());
        });
      },
      stopSupervisor() {
        const child = active.get(run.runId)?.child;
        return child?.exitCode === null && child.signalCode === null ? child.kill() : false;
      },
    };
  }

  async function probe(network = "blocked") {
    let workspace;
    try {
      await recoverOwnedWorkspaces();
      workspace = await createWorkspace();
      const command = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
      const result = await run({ workspaceId: workspace.workspaceId, executable: command, args: ["/d", "/c", "exit", "0"], network }).result;
      if (result.exitCode !== 0 || !result.appContainer || !result.jobAssigned) throw new Error("Native sandbox probe failed");
      return { available: true, kind: "windows-appcontainer", jobObjects: true, network: network === "blocked" ? "denied" : network };
    } catch (error) {
      return { available: false, kind: "windows-appcontainer", reason: error.message };
    } finally {
      if (workspace) {
        try {
          await cleanOwnedWorkspace(workspace);
        } catch {
          // An incomplete probe can retain an app-owned recovery receipt.
        }
      }
    }
  }

  // Which of these folders a sandboxed command can list, with or without the toolchain capability.
  async function probeRead(directories, { toolchainRead = false } = {}) {
    if (!Array.isArray(directories) || !directories.length || directories.length > 32 ||
      directories.some((directory) => typeof directory !== "string" || !path.win32.isAbsolute(directory) || /[\0\r\n]/.test(directory))) {
      throw new Error("Invalid sandbox read probe");
    }
    const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
    const script = ["$ProgressPreference = 'SilentlyContinue'", "$folders = @(" + directories.map(literal).join(",") + ")",
      "for ($index = 0; $index -lt $folders.Count; $index++) {",
      "  try { Get-ChildItem -LiteralPath $folders[$index] -Name -ErrorAction Stop | Select-Object -First 1 | Out-Null; \"$index=read\" }",
      "  catch { \"$index=denied\" } }"].join("\n");
    const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    let workspace;
    try {
      await recoverOwnedWorkspaces();
      workspace = await createWorkspace();
      const result = await run({ workspaceId: workspace.workspaceId, executable: shell, environment: { toolchainRead },
        args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")] }).result;
      const lines = new Map([...result.stdout.matchAll(/^(\d+)=(read|denied)\r?$/gm)].map((match) => [Number(match[1]), match[2]]));
      return directories.map((directory, index) => ({ directory, readable: lines.get(index) === "read" }));
    } finally {
      if (workspace) await cleanOwnedWorkspace(workspace).catch(() => {});
    }
  }

  function getCapabilities() {
    capabilities ||= probe().then((result) => {
      if (!result.available) capabilities = undefined;
      return result;
    });
    return capabilities;
  }

  function getNetworkCapabilities() {
    networkCapabilities ||= (async () => {
      const base = await getCapabilities();
      if (!base.available) return { blocked: false, internetClient: false, reason: base.reason };
      const result = await probe("internet-client");
      return result.available ? { blocked: true, internetClient: true, capabilitySid: INTERNET_CLIENT_SID } :
        { blocked: true, internetClient: false, reason: result.reason };
    })().then((result) => {
      if (!result.internetClient) networkCapabilities = undefined;
      return result;
    });
    return networkCapabilities;
  }

  async function getTerminalCapabilities() {
    const capabilities = await getCapabilities();
    if (!capabilities.available) return capabilities;
    try {
      await exec(helper, ["probe-terminal"], { windowsHide: true, timeout: 6_000 });
      return { ...capabilities, conpty: true };
    } catch (error) {
      return { available: false, kind: capabilities.kind, reason: error.stderr?.trim() || "Windows ConPTY is unavailable" };
    }
  }

  // The toolchain read capability: its SID, and granting or removing read and execute for it on one
  // toolchain folder (once, after the user agreed; see electron/sandbox/toolchains.cjs).
  async function toolchainCommand(args) {
    await rootDirectory();
    let stdout;
    try {
      ({ stdout } = await exec(helper, args, { windowsHide: true, timeout: 120_000, maxBuffer: 1 << 20 }));
    } catch (error) {
      stdout = error.stdout;
      if (!stdout) throw new Error(error.stderr?.trim() || error.message);
    }
    const result = JSON.parse(String(stdout).trim().split(/\r?\n/).at(-1));
    if (!TOOLCHAIN_SID.test(result?.capabilitySid ?? "")) throw new Error("The sandbox helper returned an invalid capability");
    return result;
  }

  function toolchainCapability() {
    return toolchainCommand(["toolchain-sid"]);
  }

  function setToolchainRead(directory, granted) {
    if (typeof directory !== "string" || !path.win32.isAbsolute(directory) || directory.includes("\0")) throw new Error("Invalid toolchain folder");
    return toolchainCommand([granted ? "grant-read" : "revoke-read", directory]);
  }

  return Object.freeze({ getCapabilities, getNetworkCapabilities, getTerminalCapabilities, probeHostDesktop, createWorkspace, run, runManaged,
    withManagedWorktreeLease, releaseWorktreeLease, openManagedTerminal, cancel, toolchainCapability, setToolchainRead, probeRead,
    getPerfStats, dispose });
}

module.exports = { createSandboxRunner, replaceReceipt, normalizeEnvironment, STATUS_DLL_INIT_FAILED };
