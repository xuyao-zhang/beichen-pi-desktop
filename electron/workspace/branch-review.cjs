"use strict";

// The Diff's "Branch" scope: everything the current branch changed since it
// left its base, committed and uncommitted (new files included), compared with
// the merge base. Read-only; the base is the upstream, the remote default
// branch or a local main/master, or any branch the owner picks.

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");

const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
const REF = /^(?:refs\/(?:heads|remotes)\/)[\w./-]{1,200}$/;
const LIST_LIMIT = 1500;
const BASE_LIMIT = 200;
const DIFF_LINES = 12_000;
const LINE_LENGTH = 8_000;
const FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

function git(cwd, args, { accept = [] } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, { GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
  return new Promise((resolve, reject) => {
    execFile("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], { cwd, env, windowsHide: true,
      timeout: 15_000, maxBuffer: 16 * 1024 * 1024, encoding: "buffer" }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      if (error && !accept.includes(code)) reject(new Error(stderr.toString("utf8").trim().slice(0, 600) || error.message));
      else resolve({ code, stdout });
    });
  });
}

const text = (result) => result.stdout.toString("utf8").trim();

async function context(cwd) {
  const workspace = await realDirectory(cwd);
  const found = await git(workspace, ["rev-parse", "--show-toplevel"], { accept: [128] });
  if (found.code !== 0) return { workspace, repository: null };
  const repository = await realDirectory(text(found));
  return { workspace, repository, scope: path.relative(repository, workspace).split(path.sep).join("/") };
}

/** Candidate bases (local and remote branches) and the default one. */
async function bases(repository) {
  const refs = text(await git(repository, ["for-each-ref", "--format=%(refname)", "--count=" + BASE_LIMIT, "refs/heads", "refs/remotes"]))
    .split(/\r?\n/).filter((ref) => REF.test(ref) && !ref.endsWith("/HEAD"));
  const current = text(await git(repository, ["symbolic-ref", "-q", "HEAD"], { accept: [1] }));
  const upstream = text(await git(repository, ["rev-parse", "--symbolic-full-name", "@{upstream}"], { accept: [128] }));
  const remoteHead = text(await git(repository, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], { accept: [1, 128] }));
  const preferred = [upstream, remoteHead, "refs/heads/main", "refs/heads/master"].find((ref) => ref && REF.test(ref) && ref !== current && refs.includes(ref));
  return { refs: refs.filter((ref) => ref !== current), current: current || null, preferred: preferred ?? null };
}

async function resolveBase(repository, requested) {
  const known = await bases(repository);
  const ref = requested === undefined ? known.preferred : requested;
  if (!ref) return { known, ref: null };
  if (typeof ref !== "string" || !REF.test(ref) || !known.refs.includes(ref)) throw new Error("Choose one of the listed base branches.");
  const mergeBase = text(await git(repository, ["merge-base", "HEAD", ref], { accept: [1] }));
  if (!OID.test(mergeBase)) throw new Error("This branch has no common history with the chosen base.");
  return { known, ref, mergeBase };
}

function projectPath(scope, repoPath) {
  if (scope && !pathKey(repoPath).startsWith(pathKey(scope + "/"))) return null;
  try { return relativePath(scope ? repoPath.slice(scope.length + 1) : repoPath); } catch { return null; }
}

function numstat(raw, scope) {
  const rows = new Map();
  const records = raw.toString("utf8").split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[index]);
    if (!match) continue;
    let file = match[3];
    let previous;
    if (!file) { previous = records[index + 1]; file = records[index + 2]; index += 2; }
    const relative = projectPath(scope, file);
    if (relative) rows.set(relative, { added: match[1] === "-" ? 0 : Number(match[1]), removed: match[2] === "-" ? 0 : Number(match[2]),
      binary: match[1] === "-", repoPath: file, ...(previous ? { previousPath: projectPath(scope, previous) ?? previous } : {}) });
  }
  return rows;
}

async function untracked(ctx) {
  const listed = (await git(ctx.repository, ["ls-files", "--others", "--exclude-standard", "-z", "--", ctx.scope || "."])).stdout.toString("utf8").split("\0").filter(Boolean);
  return listed.slice(0, LIST_LIMIT).map((repoPath) => ({ repoPath, path: projectPath(ctx.scope, repoPath) })).filter((item) => item.path);
}

async function lineCount(file) {
  try {
    const data = await fsp.readFile(file);
    if (data.subarray(0, 8000).includes(0)) return { added: 0, removed: 0, binary: true };
    let lines = 0;
    for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, at + 1)) lines += 1;
    return { added: data.length && data[data.length - 1] !== 10 ? lines + 1 : lines, removed: 0, binary: false };
  } catch { return undefined; }
}

async function branchChanges(cwd, input = {}) {
  const ctx = await context(cwd);
  if (!ctx.repository) return { scope: "branch", repository: null, branch: null, base: null, bases: [], entries: [], truncated: false,
    totals: { files: 0, added: 0, removed: 0, binary: 0, uncounted: 0 } };
  const { known, ref, mergeBase } = await resolveBase(ctx.repository, input.base);
  const empty = { scope: "branch", repository: ctx.repository, branch: known.current, bases: known.refs, base: ref ? { ref, mergeBase } : null };
  if (!ref) return { ...empty, entries: [], truncated: false, totals: { files: 0, added: 0, removed: 0, binary: 0, uncounted: 0 } };
  const tracked = numstat((await git(ctx.repository, ["diff", ...FLAGS, "--numstat", "-z", "--find-renames", mergeBase, "--", ctx.scope || "."])).stdout, ctx.scope);
  const entries = [...tracked.entries()].map(([file, stats]) => ({ path: file, ...(stats.previousPath ? { previousPath: stats.previousPath } : {}),
    indexStatus: " ", worktreeStatus: stats.previousPath ? "R" : "M", conflicted: false, added: stats.added, removed: stats.removed, binary: stats.binary }));
  for (const item of await untracked(ctx)) {
    if (tracked.has(item.path)) continue;
    const stats = await lineCount(path.join(ctx.repository, ...item.repoPath.split("/")));
    entries.push({ path: item.path, indexStatus: " ", worktreeStatus: "A", conflicted: false, ...(stats ?? {}) });
  }
  // A file added on the branch is "A"; deleted ones show as "D".
  const added = new Set(text(await git(ctx.repository, ["diff", "--name-only", "-z", "--diff-filter=A", mergeBase, "--", ctx.scope || "."])).split("\0"));
  const deleted = new Set(text(await git(ctx.repository, ["diff", "--name-only", "-z", "--diff-filter=D", mergeBase, "--", ctx.scope || "."])).split("\0"));
  for (const entry of entries) {
    const repoPath = ctx.scope ? ctx.scope + "/" + entry.path : entry.path;
    if (added.has(repoPath)) entry.worktreeStatus = "A";
    if (deleted.has(repoPath)) entry.worktreeStatus = "D";
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  const visible = entries.slice(0, LIST_LIMIT);
  const totals = { files: visible.length, added: 0, removed: 0, binary: 0, uncounted: 0 };
  for (const entry of visible) {
    if (entry.added === undefined) { totals.uncounted += 1; continue; }
    totals.added += entry.added;
    totals.removed += entry.removed;
    if (entry.binary) totals.binary += 1;
  }
  const revision = createHash("sha256").update(JSON.stringify([ref, mergeBase, visible])).digest("hex");
  return { ...empty, entries: visible, truncated: entries.length > LIST_LIMIT, totals, revision };
}

function parsePatch(source) {
  const hunks = [];
  let truncated = false;
  let seen = 0;
  const lines = source.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (let index = 0; index < lines.length; index += 1) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?\r?$/.exec(lines[index]);
    if (!header) continue;
    let oldLine = Number(header[1]);
    let newLine = Number(header[3]);
    const display = [];
    const start = index;
    while (index + 1 < lines.length && /^[ +\\-]/.test(lines[index + 1])) {
      index += 1;
      const line = lines[index];
      const sign = line[0];
      if (++seen > DIFF_LINES) { truncated = true; continue; }
      const value = (sign === "\\" ? line : line.slice(1)).replace(/\r$/, "");
      if (value.length > LINE_LENGTH) truncated = true;
      display.push({ kind: sign === "+" ? "add" : sign === "-" ? "remove" : sign === " " ? "context" : "note",
        text: value.length > LINE_LENGTH ? value.slice(0, LINE_LENGTH) + "…" : value,
        ...(sign === " " || sign === "-" ? { oldLine: oldLine++ } : {}), ...(sign === " " || sign === "+" ? { newLine: newLine++ } : {}) });
    }
    if (display.length) hunks.push({ id: createHash("sha256").update(lines.slice(start, index + 1).join("\n")).digest("hex"), header: lines[start], lines: display });
  }
  return { hunks, truncated };
}

async function branchDiff(cwd, input = {}) {
  const ctx = await context(cwd);
  if (!ctx.repository) throw new Error("This workspace is not in a Git repository.");
  const requested = relativePath(input.path);
  await inspectWorkspacePath(ctx.workspace, requested);
  const { ref, mergeBase } = await resolveBase(ctx.repository, input.base);
  if (!ref) throw new Error("Choose a base branch to compare with.");
  const repoPath = ctx.scope ? ctx.scope + "/" + requested : requested;
  const isUntracked = (await git(ctx.repository, ["ls-files", "--error-unmatch", "--", repoPath], { accept: [1] })).code !== 0 &&
    (await git(ctx.repository, ["cat-file", "-e", mergeBase + ":" + repoPath], { accept: [128] })).code !== 0;
  const flags = [...FLAGS, "--patch", "--unified=3", "--find-renames"];
  const result = isUntracked
    ? await git(ctx.repository, ["diff", "--no-index", ...flags, "--", "/dev/null", repoPath], { accept: [1] })
    : await git(ctx.repository, ["diff", ...flags, mergeBase, "--", repoPath]);
  const revision = createHash("sha256").update(JSON.stringify([ref, mergeBase, requested])).update(result.stdout).digest("hex");
  if (input.knownRevision !== undefined && input.knownRevision === revision) {
    return { scope: "branch", path: requested, staged: false, ignoreWhitespace: false, revision, unchanged: true };
  }
  let source = null;
  try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout); } catch { source = null; }
  const binary = source === null || /^(?:GIT binary patch|Binary files )/m.test(source);
  const parsed = binary ? { hunks: [], truncated: false } : parsePatch(source);
  return { scope: "branch", path: requested, staged: false, ignoreWhitespace: false, revision, base: { ref, mergeBase },
    hunks: parsed.hunks, truncated: parsed.truncated, binary, conflicted: false, untracked: isUntracked,
    canUpdateIndex: false, canStageHunks: false, canDiscard: false, canDiscardHunks: false };
}

module.exports = { branchChanges, branchDiff };
