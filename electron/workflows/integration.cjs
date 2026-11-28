"use strict";

// Integrate stage for Workflows. Worker results return to the project only
// through one reviewed, conflict-checked change:
//   1. Each Executor checkout is snapshotted into a commit object through a
//      temporary index (the checkout's own index, files and refs are untouched).
//   2. A fresh, app-managed integration checkout starts at the shared base and
//      applies the snapshots in workflow order; any overlap stops with the
//      conflicting paths and which checkout brought them.
//   3. The single combined diff is reviewed; applying it to the project is
//      all-or-nothing (`git apply --check` first) and never touches the index.

const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");
const { joinCommits, squashOnto } = require("../orchestration/step-checkout.cjs");

const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
const ID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const IDENTITY = { GIT_AUTHOR_NAME: "Beichen Workflow", GIT_AUTHOR_EMAIL: "workflow@beichen.invalid",
  GIT_COMMITTER_NAME: "Beichen Workflow", GIT_COMMITTER_EMAIL: "workflow@beichen.invalid" };
const CONFIG = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
  "-c", "commit.gpgSign=false", "-c", "core.editor=true", "-c", "core.quotePath=false", "-c", "submodule.recurse=false"];

function git(cwd, args, { env = {}, accept = [], input } = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["--no-pager", ...CONFIG, ...args], { cwd, windowsHide: true, encoding: "buffer", timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024, env: { ...base, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...env } }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      if (error && !accept.includes(code)) {
        reject(Object.assign(new Error(stderr.toString("utf8").trim().slice(0, 1200) || error.message), { code }));
      } else resolve({ code, stdout, stderr: stderr.toString("utf8") });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

const text = (result) => result.stdout.toString("utf8").trim();

async function repositoryRoot(cwd) {
  return path.resolve(text(await git(cwd, ["rev-parse", "--show-toplevel"])));
}

/** A commit object holding one checkout's tracked and untracked (not ignored) files, on top of base. */
async function snapshot({ checkout, base, label, scratch }) {
  const index = path.join(scratch, crypto.randomUUID() + ".index");
  const env = { GIT_INDEX_FILE: index };
  try {
    await git(checkout, ["read-tree", base], { env });
    await git(checkout, ["add", "-A", "--", "."], { env });
    const tree = text(await git(checkout, ["write-tree"], { env }));
    const baseTree = text(await git(checkout, ["rev-parse", base + "^{tree}"]));
    if (tree === baseTree) return { label, empty: true };
    const commit = text(await git(checkout, ["commit-tree", tree, "-p", base, "-m", "Workflow snapshot: " + label], { env: IDENTITY }));
    if (!OID.test(commit)) throw new Error("workflow_integration_snapshot_failed");
    return { label, commit };
  } finally {
    await fs.rm(index, { force: true });
    await fs.rm(index + ".lock", { force: true });
  }
}

function numstat(raw) {
  const files = [];
  const records = raw.toString("utf8").split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[index]);
    if (!match) continue;
    let file = match[3];
    let previous;
    if (!file) { previous = records[index + 1]; file = records[index + 2]; index += 2; }
    files.push({ path: file, ...(previous ? { previousPath: previous } : {}), added: match[1] === "-" ? 0 : Number(match[1]),
      removed: match[2] === "-" ? 0 : Number(match[2]), binary: match[1] === "-" });
  }
  return files;
}

function createWorkflowIntegration({ stateDirectory }) {
  if (!path.isAbsolute(stateDirectory ?? "")) throw new Error("workflow_integration_storage_unavailable");
  const parent = path.join(stateDirectory, "workflow-integrations");

  function location(id) {
    if (typeof id !== "string" || !ID.test(id)) throw new Error("workflow_integration_invalid");
    const directory = path.join(parent, id);
    if (!isInside(parent, directory)) throw new Error("workflow_integration_invalid");
    return directory;
  }

  /** Builds the integration checkout. checkouts: [{ root, label }] in workflow order, all based on `base`. */
  async function prepare({ id, project, base, checkouts, title }) {
    if (!OID.test(base) || !Array.isArray(checkouts) || !checkouts.length) throw new Error("workflow_integration_invalid");
    const repository = await repositoryRoot(project);
    const directory = location(id);
    const scratch = path.join(parent, id + ".scratch");
    await fs.mkdir(scratch, { recursive: true, mode: 0o700 });
    try {
      const snapshots = [];
      for (const checkout of checkouts) {
        if (!checkout.commits) { snapshots.push(await snapshot({ checkout: checkout.root, base, label: checkout.label, scratch })); continue; }
        // r3-missions: a fan-out component: join its last steps on their real
        // history, then take the whole component as one change on the base.
        const joined = await joinCommits(repository, checkout.commits);
        if (joined.conflicts) {
          return { state: "conflicts", base, directory: undefined, conflicts: joined.conflicts.map((item) => ({ path: item.path, from: item.from.join(" + ") })),
            snapshots: [] };
        }
        const squashed = await squashOnto(repository, base, joined.commit, checkout.label);
        snapshots.push(squashed.commit ? { label: checkout.label, commit: squashed.commit } : { label: checkout.label, empty: true });
      }
      // Keep the snapshot objects reachable while the integration is reviewed.
      for (const [index, item] of snapshots.entries()) {
        if (item.commit) await git(repository, ["update-ref", `refs/beichen/workflow-integrations/${id}/${index}`, item.commit]);
      }
      await git(repository, ["worktree", "add", "--detach", "--", directory, base]);
      for (const item of snapshots) {
        if (!item.commit) continue;
        const picked = await git(directory, ["cherry-pick", "--no-commit", item.commit], { accept: [1], env: IDENTITY });
        if (picked.code !== 0) {
          const unmerged = text(await git(directory, ["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
          return { state: "conflicts", base, directory, conflicts: unmerged.map((file) => ({ path: file, from: item.label })),
            snapshots: snapshots.map(({ label, commit, empty }) => ({ label, ...(commit ? { commit } : {}), ...(empty ? { empty } : {}) })) };
        }
      }
      const staged = await git(directory, ["diff", "--cached", "--quiet"], { accept: [1] });
      if (staged.code === 0) return { state: "empty", base, directory, files: [], snapshots: snapshots.map(({ label, empty }) => ({ label, empty: Boolean(empty) })) };
      await git(directory, ["commit", "--no-verify", "-m", "Integrate " + title], { env: IDENTITY });
      const head = text(await git(directory, ["rev-parse", "HEAD"]));
      const files = numstat((await git(directory, ["diff", "--numstat", "-z", "--find-renames", base, head])).stdout);
      const patch = (await git(directory, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base, head])).stdout;
      return { state: "ready", base, head, directory, files, patchSha256: crypto.createHash("sha256").update(patch).digest("hex"),
        snapshots: snapshots.map(({ label, commit, empty }) => ({ label, ...(commit ? { commit } : {}), ...(empty ? { empty } : {}) })) };
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }

  /** Applies the reviewed combined change to the project working tree, all or nothing. */
  async function apply({ id, project, base, head, patchSha256 }) {
    const directory = location(id);
    const repository = await repositoryRoot(project);
    if (text(await git(directory, ["rev-parse", "HEAD"])) !== head) throw new Error("workflow_integration_changed");
    const patch = (await git(directory, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base, head])).stdout;
    if (crypto.createHash("sha256").update(patch).digest("hex") !== patchSha256) throw new Error("workflow_integration_changed");
    const check = await git(repository, ["apply", "--check", "--whitespace=nowarn", "-"], { input: patch, accept: [1, 128] });
    if (check.code !== 0) {
      // git apply reports "patch failed: <path>:<line>" and "<path>: <reason>".
      const failed = [...check.stderr.matchAll(/^error: patch failed: (.+?):\d+\s*$/gm)].map((match) => match[1]);
      const refused = [...check.stderr.matchAll(/^error: (.+?): (?:patch does not apply|already exists in working directory|does not exist in (?:index|working tree)|No such file or directory)\s*$/gm)]
        .map((match) => match[1]);
      const conflicts = [...new Set([...failed, ...refused])].sort();
      return { applied: false, conflicts };
    }
    await git(repository, ["apply", "--whitespace=nowarn", "-"], { input: patch });
    return { applied: true };
  }

  async function discard({ id, project }) {
    const directory = location(id);
    const repository = await repositoryRoot(project);
    await git(repository, ["worktree", "remove", "--force", "--", directory], { accept: [128] });
    const refs = text(await git(repository, ["for-each-ref", "--format=%(refname)", `refs/beichen/workflow-integrations/${id}/`])).split(/\r?\n/).filter(Boolean);
    for (const ref of refs) await git(repository, ["update-ref", "-d", ref]);
    const resolved = path.resolve(directory);
    if (pathKey(path.dirname(resolved)) === pathKey(parent) && ID.test(path.basename(resolved))) await fs.rm(resolved, { recursive: true, force: true });
    await git(repository, ["worktree", "prune"], { accept: [128] });
  }

  return { prepare, apply, discard };
}

module.exports = { createWorkflowIntegration };
