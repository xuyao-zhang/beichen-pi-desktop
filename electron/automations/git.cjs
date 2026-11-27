"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const { promisify } = require("node:util");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");
const { gitReference, rootPath } = require("./schema.cjs");

const execute = promisify(execFile);
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function gitEnvironment(useInstalledConfiguration) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C",
  });
  if (useInstalledConfiguration) {
    for (const key of ["GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_ATTR_NOSYSTEM"]) {
      delete env[key];
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  return env;
}

async function git(cwd, args, { signal, exitCodes = [], maxBuffer = 1024 * 1024, input, useInstalledConfiguration = false } = {}) {
  signal?.throwIfAborted();
  try {
    const operation = execute("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false",
      "-C", cwd, ...args], { windowsHide: true, env: gitEnvironment(useInstalledConfiguration), signal, maxBuffer, timeout: 10_000, encoding: "buffer" });
    if (input) {
      operation.child.stdin.on("error", () => {});
      operation.child.stdin.end(input);
    }
    const result = await operation;
    return { code: 0, stdout: result.stdout };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (exitCodes.includes(error?.code)) return { code: error.code, stdout: error.stdout ?? Buffer.alloc(0) };
    if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("git_output_limit");
    throw new Error(error?.code === "ENOENT" ? "git_unavailable" : "git_command_failed");
  }
}

async function canonicalProjectRoot(cwd) {
  const configured = rootPath(cwd);
  try {
    const actual = await fs.realpath(configured);
    const stat = await fs.lstat(configured);
    if (!pathsEqual(configured, actual) || !stat.isDirectory() || stat.isSymbolicLink()) throw new Error();
    return actual;
  } catch {
    throw new Error("automation_project_unavailable");
  }
}

async function gitRepositoryFor(cwd, signal) {
  const root = await canonicalProjectRoot(cwd);
  try {
    const result = await git(root, ["rev-parse", "--show-toplevel"], { signal, maxBuffer: 128 * 1024 });
    const gitRoot = await fs.realpath(result.stdout.toString("utf8").trimEnd());
    if (!pathsEqual(gitRoot, root) && !isPathInside(gitRoot, root)) throw new Error();
    return gitRoot;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw new Error("automation_repository_unavailable");
  }
}

async function gitCommit(root, ref, signal) {
  const { code, stdout } = await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", gitReference(ref) + "^{commit}"],
    { signal, exitCodes: [1], maxBuffer: 128 * 1024 });
  if (code === 1) return "missing";
  const oid = stdout.toString("utf8").trimEnd();
  if (!OID.test(oid)) throw new Error("invalid_git_commit");
  return oid;
}


async function assertBackgroundGitSafe(cwd, signal, sourceCommit) {
  const { stdout } = await git(cwd, ["config", "--includes", "--null", "--get-regexp", "^(core\\.fsmonitor|filter\\..*\\.(clean|smudge|process))$"],
    { signal, exitCodes: [1], useInstalledConfiguration: true });
  const filters = new Set();
  for (const entry of stdout.toString("utf8").split("\0").filter(Boolean)) {
    const newline = entry.indexOf("\n");
    if (newline < 0) throw new Error("unsafe_background_git_config");
    const key = entry.slice(0, newline);
    const value = entry.slice(newline + 1).trim();
    if (key === "core.fsmonitor") {
      if (!/^(?:|false|no|off|0)$/i.test(value)) throw new Error("unsafe_background_git_monitor");
      continue;
    }
    const filter = /^filter\.(.*)\.(?:clean|smudge|process)$/i.exec(key)?.[1];
    if (filter && value) filters.add(filter.toLowerCase());
  }
  if (!filters.size) return;
  if (sourceCommit !== undefined && !OID.test(sourceCommit)) throw new Error("invalid_automation_base");
  const files = await git(cwd, sourceCommit
    ? ["ls-tree", "-r", "--name-only", "-z", sourceCommit]
    : ["ls-files", "--cached", "-z"], { signal });
  if (!files.stdout.length) return;
  const args = ["check-attr", "-z", "--stdin", ...(sourceCommit ? ["--source=" + sourceCommit] : []), "filter"];
  const values = await git(cwd, args, { signal, input: files.stdout, useInstalledConfiguration: true });
  const records = values.stdout.toString("utf8").split("\0");
  for (let i = 2; i < records.length; i += 3) {
    if (filters.has(records[i].toLowerCase())) throw new Error("unsafe_background_git_filter");
  }
}

module.exports = { git, gitCommit, gitRepositoryFor, canonicalProjectRoot, assertBackgroundGitSafe, OID };
