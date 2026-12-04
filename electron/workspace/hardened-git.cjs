"use strict";

// One hardened way for the host to run Git in an app-managed Worktree.
//
// A sandboxed command can write anything inside its Worktree. Git trusts two
// things there that would let such a write run code on the host at the user's
// integrity level: the `.git` pointer file (which names the Git directory and
// so its config: core.fsmonitor, hooks, filter drivers) and Git's environment.
// So host Git never reads the pointer: it gets the registered Git directory as
// --git-dir and the Worktree as --work-tree, runs with fsmonitor, hooks and
// the untracked cache off and without inherited GIT_* context, and the pointer
// is compared with the registration so a changed pointer freezes the Worktree.

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathKey } = require("./workspace-paths.cjs");

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";
// Per-command configuration that cannot run anything the Worktree or its Git directory names.
const HARDENED_CONFIG_BASE = Object.freeze([
  "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_DEVICE}`, "-c", "core.untrackedCache=false",
  "-c", "core.quotePath=false", "-c", "submodule.recurse=false",
]);
const HARDENED_CONFIG = Object.freeze([
  ...HARDENED_CONFIG_BASE, "-c", "protocol.allow=never",
]);
const CONTEXT_ENV = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_NAMESPACE|GIT_PREFIX|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG(?:_COUNT|_PARAMETERS|_KEY_\d+|_VALUE_\d+)?|GIT_EXTERNAL_DIFF|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_SSH(?:_COMMAND)?|GIT_ASKPASS|GIT_EXEC_PATH|GIT_TEMPLATE_DIR|GIT_PROXY_COMMAND|GIT_(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/i;
const POINTER_LIMIT = 4096;

// Process-wide resolver installed by the desktop host (and unit tests) so every host Git caller
// reaches app-managed Worktrees only through their registered Git directory, refusing frozen or
// pointer-tampered Worktrees before spawning git.
let managedGitResolver = async () => undefined;

function setManagedGitResolver(resolver) {
  managedGitResolver = typeof resolver === "function" ? resolver : async () => undefined;
}

async function resolveManagedGitBinding(cwd) {
  if (typeof cwd !== "string" || !cwd) return undefined;
  return managedGitResolver(cwd);
}

function issue(code, detail) { return Object.assign(new Error(code), { code, ...(detail ? { detail } : {}) }); }

/** The host environment without Git context variables, with prompts, optional locks and lazy fetches off. */
function hardenedGitEnvironment(base = process.env, extra = undefined) {
  const env = Object.fromEntries(Object.entries(base).filter(([name]) => !CONTEXT_ENV.test(name)));
  return {
    ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1", GIT_LFS_SKIP_SMUDGE: "1",
    ...(extra ?? {}),
  };
}

/**
 * The Git directory a Worktree's `.git` pointer file names, read as bytes (never through Git).
 * Refuses a missing pointer, a directory, a link, an oversized file or anything but one "gitdir:" line.
 */
async function readGitPointer(root) {
  const pointer = path.join(root, ".git");
  let info;
  try { info = await fs.lstat(pointer); } catch (error) {
    if (error.code === "ENOENT") throw issue("git_pointer_missing");
    throw error;
  }
  if (info.isSymbolicLink()) throw issue("git_pointer_link");
  if (!info.isFile()) throw issue("git_pointer_not_file");
  if (info.size > POINTER_LIMIT || info.nlink > 1) throw issue("git_pointer_invalid");
  const text = await fs.readFile(pointer, "utf8");
  const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(text);
  if (!match) throw issue("git_pointer_invalid");
  const named = match[1].trim();
  return path.resolve(root, named);
}

/**
 * Compares the pointer with the registered Git directory. Returns { ok: true } or
 * { ok: false, reason } with reason missing, link, not-file, invalid or changed.
 */
async function verifyGitPointer(root, gitDirectory) {
  try {
    const named = await readGitPointer(root);
    if (pathKey(path.resolve(named)) === pathKey(path.resolve(gitDirectory))) return { ok: true };
    // The same directory written through a junction, a subst drive or a short name still matches; resolving reads nothing in it.
    const real = await fs.realpath(named).catch(() => undefined);
    return real && pathKey(real) === pathKey(await fs.realpath(gitDirectory).catch(() => gitDirectory)) ? { ok: true } : { ok: false, reason: "changed" };
  } catch (error) {
    const reason = typeof error?.code === "string" && error.code.startsWith("git_pointer_")
      ? error.code.slice("git_pointer_".length).replaceAll("_", "-") : "unreadable";
    return { ok: false, reason };
  }
}

/**
 * Runs Git for a registered Worktree: explicit --git-dir and --work-tree (the pointer is never read),
 * hardened configuration, scrubbed environment. Resolves { code, stdout, stderr }; rejects on a
 * non-accepted exit code with Git's diagnostic.
 */
function worktreeGit({ gitDir, workTree }, args, { accept = [], input, encoding = "utf8", timeout = 60_000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  if (typeof gitDir !== "string" || !path.isAbsolute(gitDir) || typeof workTree !== "string" || !path.isAbsolute(workTree)) {
    return Promise.reject(issue("git_binding_invalid"));
  }
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["--no-pager", ...HARDENED_CONFIG, `--git-dir=${gitDir}`, `--work-tree=${workTree}`, ...args], {
      cwd: workTree, env: hardenedGitEnvironment(), windowsHide: true, timeout, maxBuffer, encoding,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      if (!error || accept.includes(code)) return resolve({ code, stdout, stderr });
      const diagnostic = Buffer.isBuffer(stderr) ? stderr.toString("utf8").trim() : String(stderr ?? "").trim();
      reject(Object.assign(new Error(diagnostic.slice(0, 1200) || `Git ${args[0]} failed`), { cause: error, code: "git_failed" }));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/**
 * Runs host Git for any workspace directory, automatically enforcing registered `--git-dir` and
 * `--work-tree` bindings (and refusing frozen/tampered `.git` pointers) when `cwd` is inside an
 * app-managed Worktree.
 */
async function runHardenedGit(cwd, args, {
  executable = "git",
  accept = [],
  input,
  encoding = "utf8",
  timeout = 60_000,
  maxBuffer = 32 * 1024 * 1024,
  signal,
  baseEnv = process.env,
  env: extraEnv,
  extraConfig = [],
  allowProtocols = false,
  skipHooksOverride = false,
  binding: explicitBinding,
  skipLocation = false,
} = {}) {
  signal?.throwIfAborted();
  const binding = explicitBinding !== undefined ? explicitBinding : await resolveManagedGitBinding(cwd);
  signal?.throwIfAborted();
  let config = allowProtocols ? HARDENED_CONFIG_BASE : HARDENED_CONFIG;
  if (skipHooksOverride) {
    config = config.filter((entry, idx, arr) => entry !== `core.hooksPath=${NULL_DEVICE}` && !(entry === "-c" && arr[idx + 1] === `core.hooksPath=${NULL_DEVICE}`));
  }
  const location = !skipLocation && binding ? [`--git-dir=${binding.gitDir}`, `--work-tree=${binding.root}`] : [];
  const fullArgs = ["--no-pager", ...config, ...extraConfig, ...location, ...args];
  const env = hardenedGitEnvironment(baseEnv, extraEnv);
  return new Promise((resolve, reject) => {
    const child = execFile(executable, fullArgs, {
      cwd, env, windowsHide: true, timeout, maxBuffer, encoding, signal,
    }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      const code = error ? (typeof error.code === "number" ? error.code : error.code ?? -1) : 0;
      if (!error || accept.includes(code)) return resolve({ code, stdout, stderr });
      const diagnostic = Buffer.isBuffer(stderr) ? stderr.toString("utf8").trim() : String(stderr ?? "").trim();
      reject(Object.assign(new Error(diagnostic.slice(0, 1200) || `Git ${args[0]} failed`), {
        cause: error, code: typeof error.code === "string" ? error.code : "git_failed", exitCode: typeof error.code === "number" ? error.code : -1,
        killed: Boolean(error.killed), stderr: diagnostic,
      }));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

module.exports = {
  HARDENED_CONFIG,
  HARDENED_CONFIG_BASE,
  hardenedGitEnvironment,
  readGitPointer,
  verifyGitPointer,
  worktreeGit,
  runHardenedGit,
  setManagedGitResolver,
  resolveManagedGitBinding,
  NULL_DEVICE,
};
