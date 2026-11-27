"use strict";

const { spawn, execFile } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { isInside, pathKey, statIfPresent } = require("../workspace/workspace-paths.cjs");

const NATIVE_ID = /^[a-f0-9]{32}$/;
const RECEIPT = /^run-([a-f0-9]{32})\.json$/;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const exec = promisify(execFile);

function newId() {
  return randomBytes(16).toString("hex");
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
  for (const entry of await fs.readdir(root)) {
    const target = path.join(root, entry);
    const info = await fs.lstat(target);
    if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) {
      throw new Error("Sandbox work areas accept only independent regular files and directories");
    }
    if (info.isDirectory()) await verifyTree(target);
  }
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

function capture(stream) {
  const chunks = [];
  let retained = 0;
  let received = 0;
  stream.on("data", (chunk) => {
    received += chunk.length;
    if (retained < OUTPUT_LIMIT) {
      const part = chunk.subarray(0, OUTPUT_LIMIT - retained);
      chunks.push(part);
      retained += part.length;
    }
  });
  return () => ({ text: Buffer.concat(chunks, retained).toString("utf8"), bytes: received, truncated: received > retained });
}

function createSandboxRunner({ stateDir, helperPath } = {}) {
  if (typeof stateDir !== "string" || !stateDir || typeof helperPath !== "string" || !helperPath) {
    throw new Error("App-owned sandbox storage and the native helper path are required");
  }
  const storage = path.resolve(stateDir);
  const helper = path.resolve(helperPath);
  const active = new Map();
  const occupied = new Set();
  let capabilities;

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

  function recoverRun(workspace, id) {
    return exec(helper, ["cleanup", id, workspace.cwd, workspace.temporaryDir], { windowsHide: true, timeout: 15_000 });
  }

  async function recoverWorkspace(workspace, skipBusy = false) {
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
      await recoverRun(workspace, record.id);
      await fs.unlink(receipt);
      for (const entry of [`${receipt}.next`, path.join(workspace.parent, `report-${record.id}.json`)]) {
        await fs.unlink(entry).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
    }
  }

  function cancel(runId) {
    const operation = active.get(runId);
    if (!operation || operation.cancelled) return false;
    operation.cancelled = true;
    if (operation.child) operation.child.stdin.end("cancel\n");
    return true;
  }

  async function launch(workspaceId, executable, args, runId, operation) {
    const workspace = await workspaceFor(workspaceId);
    await recoverWorkspace(workspace);
    await verifyTree(workspace.cwd);
    await verifyTree(workspace.temporaryDir);
    if (operation.cancelled) return {
      runId, cancelled: true, exitCode: null, appContainer: false, jobAssigned: false,
      stdout: "", stderr: "", stdoutBytes: 0, stderrBytes: 0, truncated: false,
    };

    const receipt = path.join(workspace.parent, `run-${runId}.json`);
    const nextReceipt = `${receipt}.next`;
    const reportPath = path.join(workspace.parent, `report-${runId}.json`);
    await writeReceipt(receipt, { id: runId, ownerPid: process.pid });
    const child = spawn(helper, ["run", runId, String(process.pid), workspace.cwd, workspace.temporaryDir, reportPath, executable, ...args], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    operation.child = child;
    child.stdin.on("error", () => {}); // Cancellation can race normal pipe closure.
    const readOutput = capture(child.stdout);
    const readError = capture(child.stderr);
    const closed = new Promise((resolve) => {
      let error;
      child.on("error", (failure) => { error = failure; });
      child.once("close", (code) => resolve({ code, error }));
    });
    if (operation.cancelled) child.stdin.end("cancel\n");
    let receiptError;
    if (child.pid) {
      try {
        await writeReceipt(nextReceipt, { id: runId, ownerPid: process.pid, helperPid: child.pid });
        await fs.rename(nextReceipt, receipt);
      } catch (error) {
        receiptError = error;
        child.stdin.end("cancel\n");
      } finally {
        await fs.unlink(nextReceipt).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
    }

    const exit = await closed;
    const output = readOutput();
    const errorOutput = readError();
    const reportInfo = await statIfPresent(reportPath);
    if (!reportInfo?.isFile() || reportInfo.isSymbolicLink()) {
      if (exit.error && child.pid === undefined) await fs.unlink(receipt);
      else {
        await recoverRun(workspace, runId);
        await fs.unlink(receipt);
      }
      throw new Error(errorOutput.text.trim() || exit.error?.message || "The native sandbox did not produce a verified result");
    }
    const report = JSON.parse(await fs.readFile(reportPath, "utf8"));
    if (report.profileCleanup === 0) {
      await fs.unlink(receipt);
      await fs.unlink(reportPath);
    }
    if (receiptError) throw receiptError;
    if (exit.code !== 0 || report.error || !report.appContainer || !report.jobAssigned || report.capabilityCount !== 0 ||
      report.profileCleanup !== 0 || report.aclCleanup !== true || !Number.isInteger(report.exitCode)) {
      throw new Error(report.error || errorOutput.text.trim() || "The native sandbox did not verify process isolation");
    }
    return {
      runId, exitCode: report.exitCode, cancelled: Boolean(report.cancelled), childPid: report.childPid,
      appContainer: true, jobAssigned: true, capabilityCount: 0,
      stdout: output.text, stderr: errorOutput.text, stdoutBytes: output.bytes, stderrBytes: errorOutput.bytes,
      truncated: output.truncated || errorOutput.truncated,
    };
  }

  function run({ workspaceId, executable, args = [], signal } = {}) {
    if (typeof executable !== "string" || !path.isAbsolute(executable) || executable.includes("\0") ||
      !Array.isArray(args) || args.some((value) => typeof value !== "string" || value.includes("\0"))) {
      throw new Error("A valid absolute executable and argument array are required");
    }
    if (typeof workspaceId !== "string" || !NATIVE_ID.test(workspaceId)) throw new Error("Invalid sandbox workspace ID");
    if (signal != null && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
      throw new TypeError("Expected an AbortSignal");
    }
    if (occupied.has(workspaceId)) throw new Error("The sandbox work area already has a running command");
    const runId = newId();
    const operation = { cancelled: false, child: undefined };
    active.set(runId, operation);
    occupied.add(workspaceId);
    const abort = () => cancel(runId);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const result = launch(workspaceId, executable, args, runId, operation).finally(() => {
      signal?.removeEventListener("abort", abort);
      active.delete(runId);
      occupied.delete(workspaceId);
    });
    return { runId, result, cancel: abort };
  }

  async function probe() {
    let workspace;
    try {
      const root = await rootDirectory();
      for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^sandbox-[a-f0-9]{32}$/.test(entry.name)) continue;
        await recoverWorkspace(await workspaceFor(entry.name.slice("sandbox-".length), root), true);
      }
      workspace = await createWorkspace();
      const command = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
      const result = await run({ workspaceId: workspace.workspaceId, executable: command, args: ["/d", "/c", "exit", "0"] }).result;
      if (result.exitCode !== 0 || !result.appContainer || !result.jobAssigned) throw new Error("Native sandbox probe failed");
      return { available: true, kind: "windows-appcontainer", jobObjects: true, network: "denied" };
    } catch (error) {
      return { available: false, kind: "windows-appcontainer", reason: error.message };
    } finally {
      if (workspace) {
        try {
          const owned = await workspaceFor(workspace.workspaceId);
          const receipts = (await fs.readdir(owned.parent)).filter((name) => RECEIPT.test(name));
          if (!receipts.length) await fs.rm(owned.parent, { recursive: true, force: true });
        } catch {
          // An incomplete probe can retain an app-owned recovery receipt.
        }
      }
    }
  }

  function getCapabilities() {
    capabilities ||= probe().then((result) => {
      if (!result.available) capabilities = undefined;
      return result;
    });
    return capabilities;
  }

  return Object.freeze({ getCapabilities, createWorkspace, run, cancel });
}

module.exports = { createSandboxRunner };
