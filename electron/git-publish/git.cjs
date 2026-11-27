"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { realDirectory, pathKey } = require("../workspace/workspace-paths.cjs");

const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SCOPE_KEY = /^[a-z\d][a-z\d._-]{0,159}$/i;
const PASSTHROUGH = /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|temp|tmpdir|userprofile|username|homedrive|homepath|home|appdata|localappdata|programdata|xdg_config_home|xdg_runtime_dir)$/i;

function issue(code) { return new Error("git_publish_" + code); }

function objectId(value) {
  if (typeof value !== "string" || !OBJECT_ID.test(value)) throw issue("git_response_invalid");
  return value;
}

function branchRef(value) {
  const parts = typeof value === "string" ? value.split("/") : [];
  if (parts.length < 3 || parts[0] !== "refs" || parts[1] !== "heads" || value.length > 1024 || value.includes("..") ||
      value.includes("@{") || parts.some((part) => !part || part.startsWith(".") || part.endsWith(".") ||
        part.endsWith(".lock") || /[~^:?*\[\\\s\x00-\x1f\x7f]/.test(part))) throw issue("branch_invalid");
  return value;
}

async function currentScope(input) {
  if (!path.isAbsolute(input?.cwd ?? "") || !SCOPE_KEY.test(input.sessionId ?? "")) throw issue("scope_unavailable");
  const cwd = await realDirectory(input.cwd).catch(() => { throw issue("scope_unavailable"); });
  if (pathKey(cwd) !== pathKey(path.resolve(input.cwd)) || cwd === path.parse(cwd).root) throw issue("scope_unavailable");
  input.assertCurrent?.();
  return { cwd, sessionId: input.sessionId, assertCurrent: input.assertCurrent };
}

async function resolveGitExecutable(entries = process.env.PATH ?? process.env.Path ?? "") {
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const directory of new Set(entries.split(path.delimiter))) {
    if (!path.isAbsolute(directory) || pathKey(directory) === pathKey(process.cwd())) continue;
    const resolved = await fs.realpath(path.join(directory, name)).catch(() => undefined);
    if (resolved && (await fs.stat(resolved)).isFile()) return resolved;
  }
  throw issue("git_unavailable");
}

function createGit({ executable, environment = process.env, configGlobal, configNoSystem = false }) {
  if (!path.isAbsolute(executable ?? "")) throw issue("git_unavailable");
  const base = Object.fromEntries(Object.entries(environment).filter(([name]) => PASSTHROUGH.test(name)));
  const fixed = {
    ...base, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1", GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", LC_ALL: "C",
    ...(configGlobal ? { GIT_CONFIG_GLOBAL: configGlobal } : {}), ...(configNoSystem ? { GIT_CONFIG_NOSYSTEM: "1" } : {}),
  };
  return (cwd, args, { input, index, allowed = [0], timeout = 15_000, networkEnv } = {}) => new Promise((resolve, reject) => {
    const env = { ...fixed, ...(index ? { GIT_INDEX_FILE: index } : {}), ...networkEnv };
    const child = execFile(executable, ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], {
      cwd, env, windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, encoding: "buffer",
    }, (error, output, stderr) => {
      const code = error?.code ?? 0;
      if (allowed.includes(code)) return resolve({ code, output, text: () => output.toString("utf8").replace(/\r?\n$/, "") });
      const failure = issue(error?.killed ? "git_timeout" : "git_failed");
      failure.gitCode = code;
      failure.detail = stderr.toString("utf8").slice(0, 2048);
      reject(failure);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function repositoryFor(git, scope) {
  const located = await git(scope.cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir"], { allowed: [0, 128] });
  if (located.code !== 0) throw issue("repository_unavailable");
  const paths = located.text().split(/\r?\n/);
  if (paths.length !== 2 || paths.some((name) => !path.isAbsolute(name))) throw issue("repository_unavailable");
  const [root, gitDir] = await Promise.all(paths.map(realDirectory));
  if (pathKey(root) !== pathKey(scope.cwd)) throw issue("repository_root_required");
  scope.assertCurrent?.();
  return { root, gitDir };
}

async function gitRef(git, root, ref) {
  const result = await git(root, ["rev-parse", "--verify", "-q", ref], { allowed: [0, 1] });
  return result.code ? null : objectId(result.text());
}

async function branchState(git, root) {
  const state = await git(root, ["symbolic-ref", "--quiet", "--no-recurse", "HEAD"], { allowed: [0, 1] });
  if (state.code) throw issue("detached_head");
  const ref = branchRef(state.text());
  const head = await gitRef(git, root, ref);
  if (head) {
    const check = await git(root, ["cat-file", "-t", head]);
    if (check.text() !== "commit") throw issue("branch_invalid");
  }
  return { ref, head };
}

module.exports = { OBJECT_ID, issue, objectId, branchRef, currentScope, resolveGitExecutable, createGit, repositoryFor, gitRef, branchState };
