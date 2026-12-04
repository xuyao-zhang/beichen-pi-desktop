"use strict";

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { pathKey, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { decodeConsoleText } = require("./console-text.cjs");

const exec = promisify(execFile);
const WORKTREE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const LEASE_FILE = /^lease-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.json$/;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

function worktreeProfileName(workspaceId) {
  if (typeof workspaceId !== "string" || !WORKTREE_ID.test(workspaceId)) {
    throw new Error("Invalid managed Worktree ID");
  }
  return `Beichen.Workbench.Worktree.${workspaceId}`;
}

async function verifiedDirectory(target) {
  const info = await fs.lstat(target);
  if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await fs.realpath(target)) !== pathKey(target)) {
    throw new Error("Invalid disposable sandbox directory");
  }
  return target;
}

function createWorktreeSidPool({ storage, helper, warmBroker = false, idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS } = {}) {
  const brokers = new Map(); // workspaceId -> broker entry
  const knownRoots = new Map(); // workspaceId -> worktreeRoot
  const metrics = { coldRuns: 0, warmRuns: 0, brokerSpawns: 0, brokerExecs: 0, releases: 0 };

  async function leaseDirectory() {
    const dir = path.join(storage, "sandbox-managed-leases");
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    return verifiedDirectory(dir);
  }

  async function leaseFileFor(workspaceId) {
    if (typeof workspaceId !== "string" || !WORKTREE_ID.test(workspaceId)) {
      throw new Error("Invalid managed Worktree ID");
    }
    const dir = await leaseDirectory();
    const file = path.join(dir, `lease-${workspaceId}.json`);
    const info = await statIfPresent(file);
    if (info && (!info.isFile() || info.isSymbolicLink())) {
      throw new Error("Invalid managed Worktree lease metadata");
    }
    return file;
  }

  function recordRun(workspaceId, worktreeRoot, wasWarm) {
    knownRoots.set(workspaceId, worktreeRoot);
    if (wasWarm) metrics.warmRuns++;
    else metrics.coldRuns++;
  }

  function clearIdleTimer(broker) {
    if (broker.idleTimer) {
      clearTimeout(broker.idleTimer);
      broker.idleTimer = undefined;
    }
  }

  function armIdleTimer(workspaceId, broker) {
    clearIdleTimer(broker);
    if (idleTimeoutMs <= 0) return;
    broker.idleTimer = setTimeout(() => {
      if (!broker.pending && brokers.get(workspaceId) === broker) {
        shutdownBroker(workspaceId, broker).catch(() => {});
      }
    }, idleTimeoutMs);
    broker.idleTimer.unref?.();
  }

  function sendJson(broker, payload) {
    return new Promise((resolve, reject) => {
      if (!broker.child || broker.child.killed || broker.child.stdin.destroyed) {
        reject(new Error("Warm sandbox broker is closed"));
        return;
      }
      broker.child.stdin.write(JSON.stringify(payload) + "\n", (error) => (error ? reject(error) : resolve()));
    });
  }

  async function shutdownBroker(workspaceId, broker) {
    if (!broker) return;
    clearIdleTimer(broker);
    if (brokers.get(workspaceId) === broker) brokers.delete(workspaceId);
    if (broker.closed) return;
    const waitClose = broker.closePromise;
    try {
      await sendJson(broker, { type: "shutdown" });
      broker.child.stdin.end();
      await Promise.race([
        waitClose,
        new Promise((resolve) => {
          const t = setTimeout(resolve, 5_000);
          t.unref?.();
        }),
      ]);
    } catch {
      // Fallback below if broker died mid-shutdown.
    }
    if (!broker.closed) {
      try { broker.child.kill(); } catch { /* ignore */ }
      await waitClose.catch(() => {});
    }
  }

  async function ensureBroker(workspaceId, worktreeRoot) {
    const existing = brokers.get(workspaceId);
    if (existing && !existing.closed && pathKey(existing.worktreeRoot) === pathKey(worktreeRoot)) {
      clearIdleTimer(existing);
      await existing.readyPromise;
      if (!existing.closed) return existing;
    }
    if (existing) await shutdownBroker(workspaceId, existing);

    const leaseFile = await leaseFileFor(workspaceId);
    knownRoots.set(workspaceId, worktreeRoot);
    metrics.brokerSpawns++;

    const child = spawn(helper, ["serve-managed", workspaceId, String(process.pid), worktreeRoot, leaseFile], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => {});

    let resolveReady;
    let rejectReady;
    const readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    let resolveClose;
    const closePromise = new Promise((resolve) => { resolveClose = resolve; });

    const broker = {
      workspaceId,
      worktreeRoot,
      leaseFile,
      child,
      pid: child.pid,
      sid: undefined,
      closed: false,
      ready: false,
      readyPromise,
      closePromise,
      pending: null,
      idleTimer: undefined,
      stderrText: "",
    };

    let lineBuffer = "";
    child.stderr.on("data", (chunk) => {
      if (broker.stderrText.length < 16_384) broker.stderrText += chunk.toString("utf8");
    });

    child.stdout.on("data", (chunk) => {
      lineBuffer += chunk.toString("utf8");
      for (;;) {
        const nl = lineBuffer.indexOf("\n");
        if (nl < 0) break;
        const line = lineBuffer.slice(0, nl).trim();
        lineBuffer = lineBuffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type === "ready") {
          broker.ready = true;
          broker.sid = msg.sid;
          broker.pid = msg.pid || child.pid;
          resolveReady(broker);
        } else if ((msg.type === "out" || msg.type === "err") && broker.pending && broker.pending.runId === msg.runId) {
          const target = msg.type === "out" ? broker.pending.out : broker.pending.err;
          const bytes = Buffer.from(msg.b64 || "", "base64");
          target.received += bytes.length;
          if (target.retained < OUTPUT_LIMIT) {
            const slice = bytes.subarray(0, OUTPUT_LIMIT - target.retained);
            target.chunks.push(slice);
            target.retained += slice.length;
          }
        } else if (msg.type === "result" && broker.pending && broker.pending.runId === msg.runId) {
          const pending = broker.pending;
          broker.pending = null;
          pending.resolve({
            report: msg.report,
            output: {
              text: decodeConsoleText(Buffer.concat(pending.out.chunks, pending.out.retained), {
                truncated: pending.out.received > pending.out.retained,
              }),
              bytes: pending.out.received,
              truncated: pending.out.received > pending.out.retained,
            },
            errorOutput: {
              text: decodeConsoleText(Buffer.concat(pending.err.chunks, pending.err.retained), {
                truncated: pending.err.received > pending.err.retained,
              }),
              bytes: pending.err.received,
              truncated: pending.err.received > pending.err.retained,
            },
          });
        }
      }
    });

    child.once("error", (error) => {
      broker.closed = true;
      if (brokers.get(workspaceId) === broker) brokers.delete(workspaceId);
      if (!broker.ready) rejectReady(error);
      if (broker.pending) {
        const pending = broker.pending;
        broker.pending = null;
        pending.reject(error);
      }
      resolveClose();
    });

    child.once("close", (code) => {
      broker.closed = true;
      clearIdleTimer(broker);
      if (brokers.get(workspaceId) === broker) brokers.delete(workspaceId);
      const failure = new Error(broker.stderrText.trim() || `Warm sandbox broker exited unexpectedly (code ${code})`);
      if (!broker.ready) rejectReady(failure);
      if (broker.pending) {
        const pending = broker.pending;
        broker.pending = null;
        pending.reject(failure);
      }
      resolveClose();
    });

    brokers.set(workspaceId, broker);
    await readyPromise;
    return broker;
  }

  async function execWarm({
    workspaceId, worktreeRoot, runId, workspace, temporary, cwd, executable, args, network, environment, dirtyPaths, operation,
  }) {
    const broker = await ensureBroker(workspaceId, worktreeRoot);
    if (broker.pending) throw new Error("The managed Worktree already has a running sandbox command");
    metrics.brokerExecs++;
    metrics.warmRuns++;

    let resolveExec;
    let rejectExec;
    const resultPromise = new Promise((resolve, reject) => {
      resolveExec = resolve;
      rejectExec = reject;
    });
    broker.pending = {
      runId,
      resolve: resolveExec,
      reject: rejectExec,
      out: { chunks: [], retained: 0, received: 0 },
      err: { chunks: [], retained: 0, received: 0 },
    };

    const cancelFn = () => {
      sendJson(broker, { type: "cancel", runId }).catch(() => {});
    };
    operation.cancelBroker = cancelFn;
    operation.helperPid = broker.pid;

    try {
      await sendJson(broker, {
        type: "exec",
        runId,
        workspace,
        temporary,
        cwd,
        executable,
        args,
        network,
        environment: environment || null,
        dirtyPaths: dirtyPaths || [],
      });
      if (operation.cancelled) cancelFn();
      const response = await resultPromise;
      armIdleTimer(workspaceId, broker);
      return { ...response, helperPid: broker.pid };
    } catch (error) {
      if (broker.pending?.runId === runId) broker.pending = null;
      await shutdownBroker(workspaceId, broker);
      throw error;
    } finally {
      operation.cancelBroker = undefined;
    }
  }

  async function release(workspaceId, worktreeRoot) {
    const broker = brokers.get(workspaceId);
    const root = worktreeRoot || broker?.worktreeRoot || knownRoots.get(workspaceId);
    if (broker) await shutdownBroker(workspaceId, broker);

    const dir = path.join(storage, "sandbox-managed-leases");
    const leaseFile = path.join(dir, `lease-${workspaceId}.json`);
    const exists = await statIfPresent(leaseFile);
    let resolvedRoot = root;
    if (!resolvedRoot && exists?.isFile() && !exists.isSymbolicLink()) {
      try {
        const parsed = JSON.parse(await fs.readFile(leaseFile, "utf8"));
        if (typeof parsed?.Root === "string") resolvedRoot = parsed.Root;
      } catch { /* ignore unreadable lease */ }
    }
    if (exists && resolvedRoot) {
      try {
        await exec(helper, ["cleanup-managed-lease", workspaceId, resolvedRoot, leaseFile], {
          windowsHide: true, timeout: 15_000,
        });
      } finally {
        await fs.unlink(leaseFile).catch((error) => { if (error.code !== "ENOENT") throw error; });
      }
      metrics.releases++;
    } else if (exists) {
      await fs.unlink(leaseFile).catch((error) => { if (error.code !== "ENOENT") throw error; });
    }
    knownRoots.delete(workspaceId);
  }

  async function releaseAll() {
    const ids = new Set([...brokers.keys(), ...knownRoots.keys()]);
    const dir = path.join(storage, "sandbox-managed-leases");
    const dirInfo = await statIfPresent(dir);
    if (dirInfo?.isDirectory() && !dirInfo.isSymbolicLink()) {
      for (const name of await fs.readdir(dir)) {
        const match = LEASE_FILE.exec(name);
        if (match) ids.add(match[1]);
      }
    }
    for (const id of ids) {
      await release(id).catch(() => {});
    }
  }

  async function hasLease(workspaceId) {
    if (brokers.has(workspaceId)) return true;
    const leaseFile = path.join(storage, "sandbox-managed-leases", `lease-${workspaceId}.json`);
    const info = await statIfPresent(leaseFile);
    return Boolean(info?.isFile() && !info.isSymbolicLink());
  }

  function stats() {
    return {
      warmBrokerEnabled: Boolean(warmBroker),
      activeBrokers: brokers.size,
      trackedWorktrees: knownRoots.size,
      ...metrics,
    };
  }

  return Object.freeze({
    warmBroker: Boolean(warmBroker),
    leaseFileFor,
    recordRun,
    execWarm,
    release,
    releaseAll,
    hasLease,
    stats,
    dispose: releaseAll,
  });
}

module.exports = { createWorktreeSidPool, worktreeProfileName };
