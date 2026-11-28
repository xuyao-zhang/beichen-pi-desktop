"use strict";

// Crash-safe JSON state files.
//
// A write goes to a private temporary file in the same directory, is flushed
// to disk with fsync and then renamed over the target, so a reader sees either
// the previous file or the new one, never a torn mix. The previous good copy
// is kept as `<file>.bak`. A file that cannot be parsed is never overwritten
// in place: it is moved aside to `<file>.corrupt-<time>` first, and reading
// falls back to the last good copy when one exists.

const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

const MAX_STATE_BYTES = 16 * 1024 * 1024;
const KEEP_CORRUPT = 3;
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function pause(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// Windows reports a transient sharing violation while an indexer or virus
// scanner holds the target open; the rename itself is atomic on NTFS.
function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      if (!RETRY_CODES.has(error?.code) || attempt >= 8) throw error;
      pause(15 * (attempt + 1));
    }
  }
}

function syncDirectory(directory) {
  if (process.platform === "win32") return;
  let handle;
  try { handle = fs.openSync(directory, "r"); fs.fsyncSync(handle); }
  catch { /* Some file systems cannot sync a directory handle. */ }
  finally { if (handle !== undefined) fs.closeSync(handle); }
}

function processAlive(pid) {
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
}

// Staging files left by a writer that died before its rename.
function removeAbandoned(target) {
  const prefix = `.${path.basename(target)}.`;
  let names = [];
  try { names = fs.readdirSync(path.dirname(target)); } catch { return; }
  for (const name of names) {
    const match = name.startsWith(prefix) && /^(\d+)\.[a-f0-9]{12}\.tmp$/.exec(name.slice(prefix.length));
    if (match && !processAlive(Number(match[1]))) {
      try { fs.rmSync(path.join(path.dirname(target), name), { force: true }); } catch { /* Best effort. */ }
    }
  }
}

function writeTextAtomic(file, text, { mode = 0o600, backup = true } = {}) {
  const target = path.resolve(file);
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  removeAbandoned(target);
  const staged = path.join(directory, `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let handle;
  try {
    handle = fs.openSync(staged, "wx", mode);
    fs.writeFileSync(handle, text, "utf8");
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    if (backup) {
      // Keep the previous good copy only when it still parses.
      const previous = readState(target, { recover: false });
      if (previous.status === "ok") {
        try { fs.copyFileSync(target, `${target}.bak`); } catch { /* The new state is still written atomically. */ }
      }
    }
    renameWithRetry(staged, target);
    syncDirectory(directory);
  } catch (error) {
    if (handle !== undefined) { try { fs.closeSync(handle); } catch { /* Already closed. */ } }
    try { fs.rmSync(staged, { force: true }); } catch { /* Nothing staged. */ }
    throw error;
  }
}

function writeJsonAtomic(file, value, options) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_STATE_BYTES) throw new Error("state_file_too_large");
  writeTextAtomic(file, text, options);
  return value;
}

function parse(file) {
  const info = fs.statSync(file, { throwIfNoEntry: false });
  if (!info) return { status: "missing" };
  if (!info.isFile() || info.size > MAX_STATE_BYTES) return { status: "corrupt", reason: "not_a_state_file" };
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
    if (!value || typeof value !== "object" || Array.isArray(value)) return { status: "corrupt", reason: "root_not_object" };
    return { status: "ok", value };
  } catch (error) {
    return { status: "corrupt", reason: error?.code === "EACCES" || error?.code === "EPERM" ? "unreadable" : "invalid_json" };
  }
}

function pruneCorrupt(target) {
  const prefix = `${path.basename(target)}.corrupt-`;
  const copies = fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith(prefix)).sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - KEEP_CORRUPT))) {
    try { fs.rmSync(path.join(path.dirname(target), name), { force: true }); } catch { /* Best effort. */ }
  }
}

/**
 * Reads a JSON object state file.
 *
 * Returns `{ status, value, recovered?, preserved?, reason? }` where status is
 * "ok", "missing" or "corrupt". With `recover` (the default) a corrupt file is
 * moved aside to `<file>.corrupt-<time>`, and `<file>.bak` is restored when it
 * parses. `value` is always an object the caller can build on.
 */
function readState(file, { recover = true, clock = Date.now } = {}) {
  const target = path.resolve(file);
  const current = parse(target);
  if (current.status !== "corrupt") return { status: current.status, value: current.value ?? {} };
  if (!recover) return { status: "corrupt", value: {}, reason: current.reason };
  const preserved = `${target}.corrupt-${new Date(clock()).toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameWithRetry(target, preserved);
    pruneCorrupt(target);
  } catch {
    // An unreadable file that cannot be moved aside must not be replaced.
    return { status: "corrupt", value: {}, reason: current.reason, locked: true };
  }
  const backup = parse(`${target}.bak`);
  if (backup.status === "ok") {
    try { writeTextAtomic(target, `${JSON.stringify(backup.value, null, 2)}\n`, { backup: false }); } catch { /* Readers still get the copy. */ }
    return { status: "corrupt", value: backup.value, recovered: "backup", preserved, reason: current.reason };
  }
  return { status: "corrupt", value: {}, recovered: "defaults", preserved, reason: current.reason };
}

/**
 * Read-modify-write for an app-owned JSON object file. A corrupt file is moved
 * aside (and the last good copy restored) before the update is applied, and a
 * file that could not be moved aside is never overwritten.
 */
function updateState(file, updater, options = {}) {
  const read = readState(file, options);
  if (read.locked) throw Object.assign(new Error("state_file_locked"), { code: "state_file_locked" });
  const next = typeof updater === "function" ? updater(read.value) : updater;
  if (!next || typeof next !== "object" || Array.isArray(next)) throw new Error("state_root_not_object");
  writeJsonAtomic(file, next, options);
  return { value: next, read };
}

module.exports = { writeJsonAtomic, writeTextAtomic, readState, updateState, MAX_STATE_BYTES };
