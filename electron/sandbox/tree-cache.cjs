"use strict";

const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");

const TREE_ERROR = "Sandbox work areas accept only independent regular files and directories";
const DEFAULT_CONCURRENCY = 32;
const DEFAULT_MAX_CACHED_ROOTS = 16;
const DEFAULT_IDLE_TTL_MS = 120_000;
const DEFAULT_MAX_STAT_DIRS = 512;

function isSafeDirectoryStat(info) {
  return Boolean(info && !info.isSymbolicLink() && info.isDirectory());
}

function isSafeEntryStat(info) {
  if (!info || info.isSymbolicLink()) return false;
  if (info.isDirectory()) return true;
  return info.isFile() && info.nlink === 1n;
}

async function mapConcurrent(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  const width = Math.min(limit, items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

async function verifyTreeDirect(root, concurrency = DEFAULT_CONCURRENCY) {
  let dirsScanned = 0;
  let filesChecked = 0;
  async function walk(directory) {
    dirsScanned++;
    const names = await fs.readdir(directory);
    const subdirs = [];
    await mapConcurrent(names, concurrency, async (name) => {
      const target = path.join(directory, name);
      const info = await fs.lstat(target, { bigint: true });
      if (!isSafeEntryStat(info)) throw new Error(TREE_ERROR);
      if (info.isDirectory()) subdirs.push(target);
      else filesChecked++;
    });
    for (const subdir of subdirs) await walk(subdir);
  }
  await walk(root);
  return { mode: "direct", dirsScanned, filesChecked, newPaths: [], dirtyDirs: [] };
}

function createTreeVerifier({
  maxCachedRoots = DEFAULT_MAX_CACHED_ROOTS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  maxStatDirs = DEFAULT_MAX_STAT_DIRS,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  const cache = new Map();
  let sweepTimer;

  function closeEntry(entry) {
    if (!entry) return;
    entry.watcherHealthy = false;
    if (entry.watcher) {
      try { entry.watcher.close(); } catch { /* ignore close race */ }
      entry.watcher = undefined;
    }
  }

  function evict(root) {
    const key = pathKey(path.resolve(root));
    const entry = cache.get(key);
    if (!entry) return false;
    closeEntry(entry);
    cache.delete(key);
    return true;
  }

  function invalidate(root) {
    const key = pathKey(path.resolve(root));
    const entry = cache.get(key);
    if (!entry) return false;
    entry.fullRescanNeeded = true;
    entry.dirtyDirs.clear();
    return true;
  }

  function ensureSweepTimer() {
    if (sweepTimer || idleTtlMs <= 0) return;
    const interval = Math.max(10_000, Math.min(idleTtlMs, 60_000));
    sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (now - entry.lastUsedAt > idleTtlMs) {
          closeEntry(entry);
          cache.delete(key);
        }
      }
      if (cache.size === 0 && sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = undefined;
      }
    }, interval);
    sweepTimer.unref?.();
  }

  function enforceCapacity() {
    while (cache.size >= maxCachedRoots) {
      let oldestKey;
      let oldestTime = Infinity;
      for (const [key, entry] of cache) {
        if (entry.lastUsedAt < oldestTime) {
          oldestTime = entry.lastUsedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      closeEntry(cache.get(oldestKey));
      cache.delete(oldestKey);
    }
  }

  const MAX_PENDING_RENAME_EVENTS = 512;
  const MAX_PENDING_CHANGE_EVENTS = 64;

  function markPathDirty(entry, eventType, filename) {
    if (!entry.watcherHealthy) return;
    // On Windows, deleting a watched directory causes libuv/ReadDirectoryChangesW to spin emitting
    // `rename` with a `\\?\...` extended path; close the watcher immediately to avoid an infinite loop.
    if (!filename || typeof filename !== "string" || filename.startsWith("\\\\?\\")) {
      entry.fullRescanNeeded = true;
      closeEntry(entry);
      return;
    }
    if (eventType === "change") {
      // Bulk ACL/label updates (e.g. cold worktree lease setup) emit thousands of `change` events
      // without adding/removing directory entries; cap `change` tracking instead of tripping a full rescan.
      if (entry.pendingChangeEvents >= MAX_PENDING_CHANGE_EVENTS) return;
      entry.pendingChangeEvents++;
    } else {
      if (entry.pendingRenameEvents >= MAX_PENDING_RENAME_EVENTS) {
        entry.fullRescanNeeded = true;
        closeEntry(entry);
        return;
      }
      entry.pendingRenameEvents++;
    }
    const resolved = path.resolve(entry.rootPath, filename);
    const resolvedKey = pathKey(resolved);
    if (resolvedKey !== entry.rootKey && !isInside(entry.rootPath, resolved)) {
      entry.fullRescanNeeded = true;
      closeEntry(entry);
      return;
    }
    if (eventType === "rename" && resolvedKey === entry.rootKey && !fsSync.existsSync(entry.rootPath)) {
      entry.fullRescanNeeded = true;
      closeEntry(entry);
      return;
    }
    entry.stats.watcherInvalidations++;
    // Mark the target itself if it is a tracked directory, plus its nearest tracked ancestor.
    if (entry.dirs.has(resolvedKey)) entry.dirtyDirs.add(resolvedKey);
    let current = resolvedKey === entry.rootKey ? entry.rootPath : path.dirname(resolved);
    for (;;) {
      const currentKey = pathKey(current);
      if (entry.dirs.has(currentKey)) {
        entry.dirtyDirs.add(currentKey);
        return;
      }
      if (currentKey === entry.rootKey || !isInside(entry.rootPath, current)) {
        entry.dirtyDirs.add(entry.rootKey);
        return;
      }
      const next = path.dirname(current);
      if (next === current) {
        entry.dirtyDirs.add(entry.rootKey);
        return;
      }
      current = next;
    }
  }

  function attachWatcher(entry) {
    closeEntry(entry);
    entry.pendingRenameEvents = 0;
    entry.pendingChangeEvents = 0;
    try {
      const watcher = fsSync.watch(entry.rootPath, { recursive: true, persistent: false }, (eventType, filename) => {
        markPathDirty(entry, eventType, filename);
      });
      watcher.unref?.();
      watcher.on("error", () => {
        entry.watcherHealthy = false;
        entry.fullRescanNeeded = true;
        closeEntry(entry);
      });
      watcher.on("close", () => {
        entry.watcherHealthy = false;
        entry.fullRescanNeeded = true;
      });
      entry.watcher = watcher;
      entry.watcherHealthy = true;
    } catch {
      // Graceful fail-closed fallback: watcher unavailable -> always verify via directory scan.
      entry.watcher = undefined;
      entry.watcherHealthy = false;
      entry.fullRescanNeeded = true;
    }
  }

  function removeSubtree(entry, dirKey) {
    const record = entry.dirs.get(dirKey);
    if (!record) return;
    entry.dirs.delete(dirKey);
    entry.dirtyDirs.delete(dirKey);
    for (const childKey of record.childDirs) removeSubtree(entry, childKey);
  }

  async function scanDirectory(entry, dirPath, dirStat, { recordNewPaths, isRoot }) {
    const dirKey = pathKey(dirPath);
    const previous = entry.dirs.get(dirKey);
    const names = await fs.readdir(dirPath);
    const childDirs = new Set();
    const entries = new Set();
    const subdirsToWalk = [];
    const newPaths = [];
    let filesChecked = 0;

    await mapConcurrent(names, concurrency, async (name) => {
      const target = path.join(dirPath, name);
      const info = await fs.lstat(target, { bigint: true });
      if (!isSafeEntryStat(info)) throw new Error(TREE_ERROR);
      entries.add(name);
      if (info.isDirectory()) {
        const childKey = pathKey(target);
        childDirs.add(childKey);
        subdirsToWalk.push({ target, childKey, info });
      } else {
        filesChecked++;
      }
      if (recordNewPaths && previous && !previous.entries.has(name) && !(isRoot && name.toLowerCase() === ".git")) {
        newPaths.push(target);
      }
    });

    // Prune any child directories that were deleted.
    if (previous) {
      for (const oldChildKey of previous.childDirs) {
        if (!childDirs.has(oldChildKey)) removeSubtree(entry, oldChildKey);
      }
    }

    entry.dirs.set(dirKey, {
      dirPath,
      dev: dirStat.dev,
      ino: dirStat.ino,
      mtimeNs: dirStat.mtimeNs,
      ctimeNs: dirStat.ctimeNs,
      childDirs,
      entries,
    });

    let dirsScanned = 1;
    for (const { target, childKey, info } of subdirsToWalk) {
      if (!entry.dirs.has(childKey)) {
        if (recordNewPaths && !newPaths.includes(target)) newPaths.push(target);
        const sub = await scanDirectory(entry, target, info, { recordNewPaths: false, isRoot: false });
        dirsScanned += sub.dirsScanned;
        filesChecked += sub.filesChecked;
      }
    }
    return { dirsScanned, filesChecked, newPaths };
  }

  async function verifyRootGitEntry(rootPath) {
    const pointer = path.join(rootPath, ".git");
    try {
      const info = await fs.lstat(pointer, { bigint: true });
      if (!isSafeEntryStat(info)) throw new Error(TREE_ERROR);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  async function verify(root, { cacheable = true } = {}) {
    const resolvedRoot = path.resolve(root);
    const rootInfo = await fs.lstat(resolvedRoot, { bigint: true });
    if (!isSafeDirectoryStat(rootInfo) || pathKey(await fs.realpath(resolvedRoot)) !== pathKey(resolvedRoot)) {
      evict(resolvedRoot);
      throw new Error(TREE_ERROR);
    }
    if (!cacheable) return verifyTreeDirect(resolvedRoot, concurrency);

    const rootKey = pathKey(resolvedRoot);
    const rootIdentity = `${rootInfo.dev}:${rootInfo.ino}`;
    let entry = cache.get(rootKey);

    // Cold path: missing cache, root identity replaced, watcher dead, or full rescan flagged.
    if (!entry || entry.rootIdentity !== rootIdentity || !entry.watcherHealthy || entry.fullRescanNeeded) {
      const previousRootEntries = entry && entry.rootIdentity === rootIdentity
        ? entry.dirs.get(rootKey)?.entries
        : undefined;
      if (entry) {
        closeEntry(entry);
        cache.delete(rootKey);
      }
      enforceCapacity();
      entry = {
        rootPath: resolvedRoot,
        rootKey,
        rootIdentity,
        watcher: undefined,
        watcherHealthy: false,
        fullRescanNeeded: false,
        dirtyDirs: new Set(),
        dirs: new Map(),
        lastUsedAt: Date.now(),
        stats: { coldScans: 0, warmHits: 0, dirtyDirScans: 0, watcherInvalidations: 0, mtimeInvalidations: 0 },
      };
      // Start watching BEFORE cold scan so any mutation occurring during the scan marks dirtyDirs.
      attachWatcher(entry);
      try {
        const result = await scanDirectory(entry, resolvedRoot, rootInfo, { recordNewPaths: false, isRoot: true });
        entry.stats.coldScans++;
        // Drain any events that arrived during the cold scan itself (fail-closed).
        if (entry.fullRescanNeeded) {
          entry.fullRescanNeeded = false;
          entry.dirs.clear();
          entry.dirtyDirs.clear();
          const retryRootInfo = await fs.lstat(resolvedRoot, { bigint: true });
          if (!isSafeDirectoryStat(retryRootInfo)) throw new Error(TREE_ERROR);
          await scanDirectory(entry, resolvedRoot, retryRootInfo, { recordNewPaths: false, isRoot: true });
        } else if (entry.dirtyDirs.size > 0) {
          const midScanDirty = [...entry.dirtyDirs];
          entry.dirtyDirs.clear();
          for (const dirKey of midScanDirty) {
            const tracked = entry.dirs.get(dirKey);
            if (!tracked) continue;
            const info = await fs.lstat(tracked.dirPath, { bigint: true }).catch((error) => {
              if (error.code === "ENOENT") return undefined;
              throw error;
            });
            if (!info) { removeSubtree(entry, dirKey); continue; }
            if (!isSafeDirectoryStat(info)) throw new Error(TREE_ERROR);
            await scanDirectory(entry, tracked.dirPath, info, { recordNewPaths: false, isRoot: dirKey === rootKey });
          }
        }
        entry.lastUsedAt = Date.now();
        cache.set(rootKey, entry);
        ensureSweepTimer();
        const rootRecord = entry.dirs.get(rootKey);
        const rootEntries = rootRecord
          ? [...rootRecord.entries]
            .filter((name) => name.toLowerCase() !== ".git")
            .map((name) => path.join(resolvedRoot, name))
          : [];
        const newPaths = previousRootEntries && rootRecord
          ? [...rootRecord.entries]
            .filter((name) => name.toLowerCase() !== ".git" && !previousRootEntries.has(name))
            .map((name) => path.join(resolvedRoot, name))
          : [];
        return {
          mode: "cold",
          dirsScanned: result.dirsScanned,
          filesChecked: result.filesChecked,
          newPaths,
          rootEntries,
          hadPreviousRoot: Boolean(previousRootEntries),
          dirtyDirs: [],
        };
      } catch (error) {
        closeEntry(entry);
        cache.delete(rootKey);
        throw error;
      }
    }

    // Warm path: always check root .git entry, drain watcher dirty set, and verify tracked directory metadata.
    entry.lastUsedAt = Date.now();
    entry.pendingRenameEvents = 0;
    entry.pendingChangeEvents = 0;
    await verifyRootGitEntry(resolvedRoot);

    const dirtySet = new Set(entry.dirtyDirs);
    entry.dirtyDirs.clear();
    const deletedDirs = [];

    if (entry.dirs.size <= maxStatDirs) {
      // Zero-race metadata sweep across all tracked directories (no files stat'd unless a dir changed).
      const trackedList = [...entry.dirs.entries()];
      await mapConcurrent(trackedList, concurrency, async ([dirKey, tracked]) => {
        let info;
        try {
          info = await fs.lstat(tracked.dirPath, { bigint: true });
        } catch (error) {
          if (error.code === "ENOENT") {
            deletedDirs.push(dirKey);
            return;
          }
          throw error;
        }
        if (!isSafeDirectoryStat(info)) {
          evict(resolvedRoot);
          throw new Error(TREE_ERROR);
        }
        if (info.dev !== tracked.dev || info.ino !== tracked.ino || info.mtimeNs !== tracked.mtimeNs) {
          entry.stats.mtimeInvalidations++;
          dirtySet.add(dirKey);
        }
      });
    } else {
      // For huge repos (>512 subdirs), yield one tick to flush pending IOCP watch events and always verify root.
      await new Promise((resolve) => setImmediate(resolve));
      for (const dirKey of entry.dirtyDirs) dirtySet.add(dirKey);
      entry.dirtyDirs.clear();
      const rootTracked = entry.dirs.get(rootKey);
      if (!rootTracked || rootInfo.mtimeNs !== rootTracked.mtimeNs) {
        entry.stats.mtimeInvalidations++;
        dirtySet.add(rootKey);
      }
    }

    for (const deletedKey of deletedDirs) {
      const record = entry.dirs.get(deletedKey);
      if (record) {
        const parentKey = pathKey(path.dirname(record.dirPath));
        if (entry.dirs.has(parentKey)) dirtySet.add(parentKey);
        removeSubtree(entry, deletedKey);
      }
    }

    // If a watcher error/overflow happened during stat sweep, fail-closed to full rescan.
    if (!entry.watcherHealthy || entry.fullRescanNeeded) {
      return verify(resolvedRoot, { cacheable: true });
    }

    let dirsScanned = 0;
    let filesChecked = 0;
    const newPaths = new Set();
    const dirtyDirPaths = [];

    // Re-verify only invalidated directories (and any newly created subdirectories within them).
    const orderedDirty = [...dirtySet].sort((a, b) => a.length - b.length);
    for (const dirKey of orderedDirty) {
      const tracked = entry.dirs.get(dirKey);
      if (!tracked) continue;
      let info;
      try {
        info = await fs.lstat(tracked.dirPath, { bigint: true });
      } catch (error) {
        if (error.code === "ENOENT") {
          removeSubtree(entry, dirKey);
          continue;
        }
        throw error;
      }
      if (!isSafeDirectoryStat(info)) {
        evict(resolvedRoot);
        throw new Error(TREE_ERROR);
      }
      try {
        const scanned = await scanDirectory(entry, tracked.dirPath, info, {
          recordNewPaths: true,
          isRoot: dirKey === rootKey,
        });
        dirsScanned += scanned.dirsScanned;
        filesChecked += scanned.filesChecked;
        dirtyDirPaths.push(tracked.dirPath);
        for (const candidate of scanned.newPaths) newPaths.add(candidate);
      } catch (error) {
        // Fail-closed: keep this directory dirty so subsequent runs never skip it.
        entry.dirtyDirs.add(dirKey);
        throw error;
      }
    }

    entry.stats.warmHits++;
    entry.stats.dirtyDirScans += dirsScanned;
    return {
      mode: "warm",
      dirsScanned,
      filesChecked,
      newPaths: [...newPaths],
      dirtyDirs: dirtyDirPaths,
    };
  }

  function stats(root) {
    if (root) {
      const entry = cache.get(pathKey(path.resolve(root)));
      if (!entry) return undefined;
      return {
        cached: true,
        watcherHealthy: entry.watcherHealthy,
        trackedDirs: entry.dirs.size,
        ...entry.stats,
      };
    }
    return {
      cachedRoots: cache.size,
      roots: [...cache.values()].map((entry) => ({
        rootPath: entry.rootPath,
        watcherHealthy: entry.watcherHealthy,
        trackedDirs: entry.dirs.size,
        ...entry.stats,
      })),
    };
  }

  function dispose() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = undefined;
    }
    for (const entry of cache.values()) closeEntry(entry);
    cache.clear();
  }

  return Object.freeze({ verify, invalidate, evict, stats, dispose });
}

module.exports = { createTreeVerifier, verifyTreeDirect, TREE_ERROR };
