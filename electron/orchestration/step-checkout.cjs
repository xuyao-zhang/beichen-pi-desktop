"use strict";

// Per-step checkouts for fan-out. When a dependency component has steps that
// can run side by side, each step gets its own managed worktree instead of
// sharing one checkout (which serializes them):
//   - a step's worktree is seeded, before its worker starts, with the result
//     of its prerequisites: one prerequisite's result as is, several joined by
//     a three-way merge on their real history (conflicts stop the step with
//     the conflicting paths and the prerequisites that brought them);
//   - the seed is materialized as uncommitted files on top of the worktree's
//     unchanged HEAD (index reset to HEAD), so the managed branch, its base
//     pin and the Integrate stage's base stay exactly as created;
//   - when the step completes its whole checkout is recorded as a commit
//     whose parent is its seed, so later joins merge on true ancestry.
// Refs under refs/beichen/step-checkouts/<workspaceId>/ keep the seed and the
// result reachable; a resumed attempt reuses an existing seed (and the work on
// top of it) instead of seeding again.

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
const WORKSPACE = /^[a-z\d][a-z\d._-]{0,127}$/i;
const IDENTITY = { GIT_AUTHOR_NAME: "Beichen Workflow", GIT_AUTHOR_EMAIL: "workflow@beichen.invalid",
  GIT_COMMITTER_NAME: "Beichen Workflow", GIT_COMMITTER_EMAIL: "workflow@beichen.invalid" };
const CONFIG = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
  "-c", "commit.gpgSign=false", "-c", "core.quotePath=false", "-c", "submodule.recurse=false"];
const MAX_CONFLICTS = 50;

function issue(code, detail) { return Object.assign(new Error(code), { code, ...detail }); }

function git(cwd, args, { env = {}, accept = [] } = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise((resolve, reject) => {
    execFile("git", ["--no-pager", ...CONFIG, ...args], { cwd, windowsHide: true, encoding: "buffer", timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024, env: { ...base, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...env } }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      if (error && !accept.includes(code)) reject(Object.assign(new Error(stderr.toString("utf8").trim().slice(0, 800) || error.message), { code }));
      else resolve({ code, stdout });
    });
  });
}

const out = (result) => result.stdout.toString("utf8").trim();
const refs = (workspaceId) => {
  if (typeof workspaceId !== "string" || !WORKSPACE.test(workspaceId)) throw issue("step_checkout_invalid");
  const root = "refs/beichen/step-checkouts/" + workspaceId.toLowerCase();
  return { seed: root + "/seed", result: root + "/result" };
};

async function readRef(cwd, name) {
  const found = await git(cwd, ["rev-parse", "-q", "--verify", name + "^{commit}"], { accept: [1, 128] });
  const value = out(found);
  return found.code === 0 && OID.test(value) ? value : undefined;
}

/**
 * Joins commits by three-way merges on their real history, left to right.
 * Returns { commit } (a merge commit, or the only commit) or { conflicts:
 * [{ path, from: [labels] }] } naming the sides that brought each path.
 */
async function joinCommits(cwd, sources) {
  if (!Array.isArray(sources) || !sources.length || sources.some(({ commit }) => !OID.test(commit ?? ""))) throw issue("step_checkout_invalid");
  let current = sources[0].commit;
  let labels = [sources[0].label];
  for (const next of sources.slice(1)) {
    if (next.commit === current) { labels.push(next.label); continue; }
    const merged = await git(cwd, ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", current, next.commit], { accept: [1] });
    const [tree, ...paths] = merged.stdout.toString("utf8").split("\0").filter(Boolean);
    if (!OID.test(tree ?? "")) throw issue("step_checkout_join_failed");
    if (merged.code === 1) {
      return { conflicts: [...new Set(paths)].slice(0, MAX_CONFLICTS).map((file) => ({ path: file, from: [...labels, next.label] })) };
    }
    current = out(await git(cwd, ["commit-tree", tree, "-p", current, "-p", next.commit, "-m", "Join " + [...labels, next.label].join(", ")],
      { env: IDENTITY }));
    if (!OID.test(current)) throw issue("step_checkout_join_failed");
    labels = [...labels, next.label];
  }
  return { commit: current };
}

/**
 * Seeds a pristine step worktree with its prerequisites' results.
 * sources: [{ label, commit }] — the recorded results it depends on.
 * Returns { seed, reused?, joined? } or { conflicts }.
 */
async function seedStepCheckout({ cwd, workspaceId, sources = [] }) {
  const names = refs(workspaceId);
  const existing = await readRef(cwd, names.seed);
  // A resumed attempt keeps the seed and the work already done on top of it.
  if (existing) return { seed: existing, reused: true };
  const head = out(await git(cwd, ["rev-parse", "HEAD^{commit}"]));
  if (!OID.test(head)) throw issue("step_checkout_unavailable");
  let seed = head;
  if (sources.length) {
    const joined = await joinCommits(cwd, sources);
    if (joined.conflicts) return joined;
    seed = joined.commit;
  }
  if (seed !== head) {
    const ancestor = await git(cwd, ["merge-base", "--is-ancestor", head, seed], { accept: [1] });
    if (ancestor.code !== 0) throw issue("step_checkout_base_mismatch");
    const dirty = out(await git(cwd, ["status", "--porcelain", "--untracked-files=all"]));
    if (dirty) throw issue("step_checkout_dirty");
    // Materialize the seed's files, then put the index back on HEAD: the
    // prerequisites' work is the step's starting point as uncommitted changes.
    await git(cwd, ["read-tree", "-m", "-u", head, seed]);
    await git(cwd, ["reset", "-q", "--no-refresh"]);
  }
  await git(cwd, ["update-ref", names.seed, seed]);
  return { seed, ...(sources.length > 1 ? { joined: sources.length } : {}) };
}

/** Records the step's whole checkout as a commit on top of its seed. */
async function recordStepResult({ cwd, workspaceId, label }) {
  const names = refs(workspaceId);
  const seed = await readRef(cwd, names.seed);
  if (!seed) throw issue("step_checkout_unavailable");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-step-"));
  const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
  try {
    await git(cwd, ["read-tree", seed], { env });
    await git(cwd, ["add", "-A", "--", "."], { env });
    const tree = out(await git(cwd, ["write-tree"], { env }));
    const seedTree = out(await git(cwd, ["rev-parse", seed + "^{tree}"]));
    const commit = tree === seedTree ? seed
      : out(await git(cwd, ["commit-tree", tree, "-p", seed, "-m", "Step result: " + String(label).slice(0, 120)], { env: IDENTITY }));
    if (!OID.test(commit)) throw issue("step_checkout_unavailable");
    await git(cwd, ["update-ref", names.result, commit]);
    return { seed, commit, ...(commit === seed ? { empty: true } : {}) };
  } finally {
    const resolved = path.resolve(scratch);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith("beichen-step-")) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  }
}

/** A commit with `base` as its only parent and the tree of `commit` (the whole change as one step). */
async function squashOnto(cwd, base, commit, label) {
  if (!OID.test(base ?? "") || !OID.test(commit ?? "")) throw issue("step_checkout_invalid");
  const ancestor = await git(cwd, ["merge-base", "--is-ancestor", base, commit], { accept: [1] });
  if (ancestor.code !== 0) throw issue("step_checkout_base_mismatch");
  const tree = out(await git(cwd, ["rev-parse", commit + "^{tree}"]));
  const baseTree = out(await git(cwd, ["rev-parse", base + "^{tree}"]));
  if (tree === baseTree) return { empty: true };
  const squashed = out(await git(cwd, ["commit-tree", tree, "-p", base, "-m", "Workflow steps: " + String(label).slice(0, 200)], { env: IDENTITY }));
  if (!OID.test(squashed)) throw issue("step_checkout_unavailable");
  return { commit: squashed };
}

/** Sources of step results, as plan data: [{ key, commit }]. */
function stepSources(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) throw issue("step_checkout_invalid");
  return value.map((item) => {
    if (!item || typeof item !== "object" || typeof item.key !== "string" || !WORKSPACE.test(item.key) || !OID.test(item.commit ?? "")) {
      throw issue("step_checkout_invalid");
    }
    return { key: item.key, commit: item.commit };
  });
}

module.exports = { joinCommits, seedStepCheckout, recordStepResult, squashOnto, stepSources, stepCheckoutRefs: refs };
