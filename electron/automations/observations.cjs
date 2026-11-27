"use strict";

const crypto = require("node:crypto");
const { constants, watch } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");
const { relativeFile } = require("./schema.cjs");
const { gitCommit, gitRepositoryFor, canonicalProjectRoot } = require("./git.cjs");

const MAX_FILE_BYTES = 16 * 1024 * 1024;

async function checkedPath(root, file, kind) {
  if (!isPathInside(root, file) && !pathsEqual(root, file)) throw new Error("invalid_watch_scope");
  try {
    const stat = await fs.lstat(file, { bigint: true });
    const expected = kind === "directory" ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n;
    if (!expected || stat.isSymbolicLink() || !pathsEqual(file, await fs.realpath(file))) throw new Error("linked_or_invalid_watch_path");
    return stat;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
    throw error;
  }
}

function sameFile(expected, actual) {
  return actual?.isFile() && expected.dev === actual.dev && expected.ino === actual.ino &&
    expected.size === actual.size && expected.mtimeNs === actual.mtimeNs && expected.ctimeNs === actual.ctimeNs;
}

async function inspectProjectFile(root, relative, signal, maxBytes, capture) {
  const file = path.join(root, relativeFile(relative));
  const expected = await checkedPath(root, file, "file");
  if (!expected) {
    // The parent itself must stay inside the project even when the file is absent.
    let parent = path.dirname(file);
    while (!await checkedPath(root, parent, "directory")) {
      if (pathsEqual(root, parent)) throw new Error("automation_project_unavailable");
      parent = path.dirname(parent);
    }
    return { digest: "missing" };
  }
  if (expected.size > BigInt(maxBytes)) throw new Error("watch_file_too_large");
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!sameFile(expected, opened)) throw new Error("watch_file_changed_during_read");
    const digest = crypto.createHash("sha256");
    const bytes = Buffer.allocUnsafe(64 * 1024);
    const chunks = [];
    let total = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maxBytes) throw new Error("watch_file_too_large");
      digest.update(bytes.subarray(0, bytesRead));
      if (capture) chunks.push(Buffer.from(bytes.subarray(0, bytesRead)));
    }
    if (BigInt(total) !== expected.size || !sameFile(expected, await checkedPath(root, file, "file"))) {
      throw new Error("watch_file_changed_during_read");
    }
    return { digest: digest.digest("hex"), ...(capture ? { bytes: Buffer.concat(chunks) } : {}) };
  } finally {
    await handle.close();
  }
}

async function fingerprintFile(root, relative, signal) {
  return (await inspectProjectFile(root, relative, signal, MAX_FILE_BYTES, false)).digest;
}

function readProjectFile(root, relative, signal, maxBytes) {
  return inspectProjectFile(root, relative, signal, maxBytes, true);
}

function createObservationMonitor({ store, onEvent = () => {}, onWake = () => {}, onDiagnostics = () => {} }) {
  const watchers = new Map();
  const issues = new Map();
  let closed = false;

  function watchDirectory(parent, names) {
    const existing = watchers.get(parent);
    if (existing) {
      existing.names = names;
      return;
    }
    try {
      const entry = { names };
      entry.watcher = watch(parent, { persistent: false }, (_event, filename) => {
        if (!filename || entry.names.has(process.platform === "win32" ? filename.toLowerCase() : filename)) onWake();
      });
      entry.watcher.on("error", () => {
        entry.watcher.close();
        if (watchers.get(parent) === entry) watchers.delete(parent);
      });
      watchers.set(parent, entry);
    } catch {
      // Polling also covers platforms and directories where native notifications are unavailable.
    }
  }

  return {
    async poll(signal, now = Date.now()) {
      if (closed) return;
      const targets = new Map();
      const live = new Set();
      const repositoryRoots = new Map();
      const fingerprints = new Map();
      for (const job of store.jobs({ enabledOnly: true })) {
        if (!job.triggers.gitRef && !job.triggers.paths?.length) continue;
        signal?.throwIfAborted();
        live.add(job.id);
        const warnings = new Set();
        try {
          const root = await canonicalProjectRoot(job.projectRoot);
          if (job.triggers.gitRef) {
            try {
              if (!repositoryRoots.has(root)) repositoryRoots.set(root, gitRepositoryFor(root, signal));
              const repository = await repositoryRoots.get(root);
              const target = job.triggers.gitRef;
              const key = JSON.stringify([repository, "git", target]);
              if (!fingerprints.has(key)) fingerprints.set(key, gitCommit(repository, target, signal));
              const result = store.observe(job.id, job.revision, "git", target, await fingerprints.get(key), now);
              if (result) onEvent(result);
            } catch (error) {
              if (signal?.aborted) throw signal.reason;
              warnings.add(error.message);
            }
          }
          for (const relative of job.triggers.paths ?? []) {
            try {
              const parent = path.dirname(path.join(root, relative));
              if (await checkedPath(root, parent, "directory")) {
                if (!targets.has(parent)) targets.set(parent, new Set());
                const name = path.basename(relative);
                targets.get(parent).add(process.platform === "win32" ? name.toLowerCase() : name);
              }
              const key = JSON.stringify([root, "file", relative]);
              if (!fingerprints.has(key)) fingerprints.set(key, fingerprintFile(root, relative, signal));
              const result = store.observe(job.id, job.revision, "file", relative, await fingerprints.get(key), now);
              if (result) onEvent(result);
            } catch (error) {
              if (signal?.aborted) throw signal.reason;
              warnings.add(error.message);
            }
          }
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          warnings.add(error.message);
        }
        const safe = [...warnings].map((issue) => /^[a-z_]{1,64}$/.test(issue) ? issue : "watch_source_unavailable");
        const next = [...new Set(safe)].sort();
        const previous = issues.get(job.id) ?? [];
        issues.set(job.id, next);
        if (JSON.stringify(next) !== JSON.stringify(previous)) onDiagnostics();
      }
      if (closed) return;
      for (const jobId of issues.keys()) if (!live.has(jobId)) issues.delete(jobId);
      for (const [parent, entry] of watchers) {
        if (!targets.has(parent)) {
          entry.watcher.close();
          watchers.delete(parent);
        }
      }
      for (const [parent, names] of targets) watchDirectory(parent, names);
    },

    diagnostics(jobId) { return issues.get(jobId) ?? []; },

    close() {
      closed = true;
      for (const { watcher } of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}

module.exports = { createObservationMonitor, fingerprintFile, readProjectFile };
