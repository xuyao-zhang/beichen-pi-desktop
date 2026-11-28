"use strict";

// The files one Mission task changed in its managed checkout, observed by the
// host rather than reported by the model: the checkout's status against its
// base commit is snapshotted (path -> SHA-256 of the current bytes) before and
// after the task, and the difference is the task's own change set. Tasks that
// share a checkout therefore each get exactly their own changes.

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_FILES = 2_000;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const GIT_CONTEXT = /^GIT_/i;

function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_CONTEXT.test(name)));
  Object.assign(env, { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });
  return new Promise((resolve, reject) => {
    execFile("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-C", cwd, ...args],
      { env, windowsHide: true, encoding: "buffer", timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) reject(error); else resolve(stdout);
      });
  });
}

async function hashFile(file) {
  try {
    const info = await fs.lstat(file);
    if (info.isSymbolicLink()) return "link:" + createHash("sha256").update(await fs.readlink(file)).digest("hex");
    if (!info.isFile()) return null;
    if (info.size > MAX_HASH_BYTES) return `size:${info.size}:${info.mtimeMs}`;
    return createHash("sha256").update(await fs.readFile(file)).digest("hex");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Status of the checkout against its base: Map(repository path -> { code, sha256 | null }). */
async function checkoutState(cwd) {
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).toString("utf8").trim();
  const records = (await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"])).toString("utf8").split("\0");
  const state = new Map();
  for (const record of records) {
    if (record.length < 4) continue;
    if (state.size >= MAX_FILES) { state.truncated = true; break; }
    const code = record.slice(0, 2);
    const file = record.slice(3);
    state.set(file, { code, sha256: await hashFile(path.join(root, ...file.split("/"))) });
  }
  return state;
}

function statusOf(code, after) {
  if (!after) return "reverted";
  if (code === "??" || code.includes("A")) return "added";
  if (code.includes("D") && after.sha256 === null) return "deleted";
  return "modified";
}

/** The task's own changes between two checkout states. */
function checkoutDelta(before, after) {
  const changes = [];
  for (const file of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const left = before.get(file);
    const right = after.get(file);
    if (left && right && left.sha256 === right.sha256) continue;
    changes.push({ path: file, status: statusOf(right?.code ?? "", right), sha256: right ? right.sha256 : null });
  }
  return { changes, truncated: Boolean(before.truncated || after.truncated) };
}

module.exports = { checkoutState, checkoutDelta };
