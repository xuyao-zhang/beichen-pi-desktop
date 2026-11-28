"use strict";

const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");
const files = require("./workspace-file-service.cjs");
const { HARDENED_CONFIG } = require("./hardened-git.cjs");

const GIT_LIMIT = 8 * 1024 * 1024;
const STATUS_LIMIT = 1500;
const REVIEW_LINES = 12000;
const REVIEW_LINE_LENGTH = 8000;
const INDEX_OPERATIONS = new Map();
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const GIT_ENV_OVERRIDES = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_NAMESPACE|GIT_PREFIX|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG(?:_.*)?|GIT_(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|GIT_EXTERNAL_DIFF)$/i;
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];
// Git has no numstat for untracked paths; count them like `git diff --no-index --numstat`.
const UNTRACKED_STAT_FILES = 400;
const UNTRACKED_STAT_BYTES = 4 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8000;
const UNTRACKED_STAT_CACHE = new Map();

// r3-safety: an app-managed Worktree is reached only through its registered Git directory (electron/workspace/
// hardened-git.cjs), so a .git pointer a sandboxed command wrote never decides which config, hooks or filters run.
// The desktop installs the resolver; without it every workspace is treated as an ordinary checkout.
let managedResolver = async () => undefined;
const managedBindings = new Map();
function setManagedWorktreeResolver(resolver) {
  managedResolver = typeof resolver === "function" ? resolver : async () => undefined;
  managedBindings.clear();
}
function managedBindingFor(cwd) {
  for (const binding of managedBindings.values()) {
    if (pathKey(binding.root) === pathKey(cwd) || isInside(binding.root, cwd)) return binding;
  }
  return undefined;
}

function git(cwd, args, options = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_ENV_OVERRIDES.test(name)));
  const binding = managedBindingFor(cwd);
  const location = binding ? [`--git-dir=${binding.gitDir}`, `--work-tree=${binding.root}`] : [];
  env.GIT_LITERAL_PATHSPECS = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.LC_ALL = "C";
  return new Promise((resolve, reject) => {
    const child = execFile("git", [...HARDENED_CONFIG, ...location, ...args], {
      cwd, env, windowsHide: true, timeout: 12000, maxBuffer: GIT_LIMIT, encoding: "buffer",
    }, (error, stdout, stderr) => {
      if (!error || options.accept?.includes(error.code)) {
        resolve({ code: error?.code ?? 0, output: stdout, diagnostic: stderr.toString("utf8").trim().slice(0, 1200) });
      } else {
        const message = stderr.toString("utf8").trim().slice(0, 1200);
        reject(new Error(message || (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "Git output exceeded the review limit." : error.message)));
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}

function portablePath(value) {
  return value.split(path.sep).join("/");
}

async function repositoryFor(cwd) {
  const workspace = await realDirectory(cwd);
  const managed = await managedResolver(workspace);
  for (const [key, binding] of managedBindings) if (pathKey(workspace) === key || isInside(binding.root, workspace)) managedBindings.delete(key);
  if (managed) {
    const root = await realDirectory(managed.root);
    managedBindings.set(pathKey(root), { root, gitDir: managed.gitDir });
    return { workspace, repository: root, scope: portablePath(path.relative(root, workspace)) };
  }
  const found = await git(workspace, ["rev-parse", "--show-toplevel"], { accept: [128] });
  if (found.code !== 0) {
    if (/not a git repository|must be run in a work tree/i.test(found.diagnostic)) return { workspace, repository: null, scope: "" };
    throw new Error(found.diagnostic || "Git could not read this workspace.");
  }
  const repository = await realDirectory(found.output.toString("utf8").replace(/\r?\n$/, ""));
  return { workspace, repository, scope: portablePath(path.relative(repository, workspace)) };
}

function projectPath(scope, repositoryPath) {
  if (!repositoryPath || (scope && !pathKey(repositoryPath).startsWith(pathKey(scope + "/")))) return null;
  try {
    return relativePath(scope ? repositoryPath.slice(scope.length + 1) : repositoryPath);
  } catch {
    return null;
  }
}

function parseStatus(raw, scope) {
  const records = raw.toString("utf8").split("\0");
  const entries = [];
  for (let index = 0; index < records.length; index += 1) {
    const row = records[index];
    if (row.length < 4) continue;
    const xy = row.slice(0, 2);
    const repoPath = row.slice(3);
    const previousRepoPath = /[RC]/.test(xy) ? records[++index] : undefined;
    const currentPath = projectPath(scope, repoPath);
    const previousPath = previousRepoPath ? projectPath(scope, previousRepoPath) : undefined;
    if (!currentPath || (previousRepoPath && !previousPath)) continue;
    entries.push({
      path: currentPath, previousPath, repoPath, previousRepoPath,
      indexStatus: xy[0], worktreeStatus: xy[1], conflicted: UNMERGED.has(xy),
    });
  }
  return entries;
}

function parseNumstat(raw, scope) {
  const records = raw.toString("utf8").split("\0");
  const counts = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const record = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(records[index]);
    if (!record) continue;
    let file = record[3];
    if (!file) {
      index += 2;
      file = records[index];
    }
    const relative = projectPath(scope, file);
    if (relative) counts.set(pathKey(relative), {
      added: record[1] === "-" ? 0 : Number(record[1]),
      removed: record[2] === "-" ? 0 : Number(record[2]),
      binary: record[1] === "-",
    });
  }
  return counts;
}

async function statusFor(context) {
  const { repository, scope } = context;
  return parseStatus((await git(repository, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).output, scope);
}

function countLines(bytes) {
  if (!bytes.length) return 0;
  let lines = 0;
  for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1)) lines += 1;
  return bytes[bytes.length - 1] === 10 ? lines : lines + 1;
}

async function binaryAttributes(repository, repoPaths) {
  const marked = new Set();
  if (!repoPaths.length) return marked;
  try {
    const result = await git(repository, ["check-attr", "-z", "--stdin", "diff"], { input: Buffer.from(repoPaths.join("\0") + "\0", "utf8") });
    const fields = result.output.toString("utf8").split("\0");
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (fields[index + 1] === "diff" && fields[index + 2] === "unset") marked.add(fields[index]);
    }
  } catch {
    // Attribute lookup is advisory; the NUL probe still classifies binary files.
  }
  return marked;
}

async function untrackedCounts(context, entries) {
  const counts = new Map();
  const untracked = entries.filter((entry) => entry.indexStatus === "?" && !entry.conflicted).slice(0, UNTRACKED_STAT_FILES);
  if (!untracked.length) return counts;
  const binary = await binaryAttributes(context.repository, untracked.map((entry) => entry.repoPath));
  await Promise.all(untracked.map(async (entry) => {
    const absolute = path.join(context.repository, ...entry.repoPath.split("/"));
    let info;
    try { info = await fsp.lstat(absolute); } catch { return; }
    if (!info.isFile() || info.size > UNTRACKED_STAT_BYTES) return;
    const cacheKey = pathKey(absolute);
    const signature = [info.size, info.mtimeMs, info.ino, binary.has(entry.repoPath)].join(":");
    const cached = UNTRACKED_STAT_CACHE.get(cacheKey);
    if (cached?.signature === signature) {
      counts.set(pathKey(entry.path), cached.value);
      return;
    }
    try {
      await inspectWorkspacePath(context.workspace, entry.path);
      const bytes = await fsp.readFile(absolute);
      const isBinary = binary.has(entry.repoPath) || bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);
      const value = { added: isBinary ? 0 : countLines(bytes), removed: 0, binary: isBinary };
      UNTRACKED_STAT_CACHE.delete(cacheKey);
      UNTRACKED_STAT_CACHE.set(cacheKey, { signature, value });
      if (UNTRACKED_STAT_CACHE.size > 2000) UNTRACKED_STAT_CACHE.delete(UNTRACKED_STAT_CACHE.keys().next().value);
      counts.set(pathKey(entry.path), value);
    } catch {
      // Unsafe aliases or files that vanished since status stay without a count.
    }
  }));
  return counts;
}

function addCounts(first, second) {
  if (!first && !second) return undefined;
  return { added: (first?.added ?? 0) + (second?.added ?? 0), removed: (first?.removed ?? 0) + (second?.removed ?? 0),
    binary: Boolean(first?.binary || second?.binary) };
}

async function listWorkspaceChanges(cwd) {
  const context = await repositoryFor(cwd);
  if (!context.repository) {
    return { repository: null, branch: null, entries: [], truncated: false, totals: { files: 0, added: 0, removed: 0, binary: 0, uncounted: 0 } };
  }
  const { repository, scope } = context;
  const stats = ["diff", ...DIFF_FLAGS, "--numstat", "-z", "--find-renames"];
  const pathspec = scope ? ["--", scope] : ["--"];
  const [entries, branch, staged, unstaged] = await Promise.all([
    statusFor(context),
    git(repository, ["branch", "--show-current"]),
    git(repository, [...stats, "--cached", ...pathspec]),
    git(repository, [...stats, ...pathspec]),
  ]);
  const visible = entries.slice(0, STATUS_LIMIT);
  const stagedCounts = parseNumstat(staged.output, scope);
  const unstagedCounts = parseNumstat(unstaged.output, scope);
  const newCounts = await untrackedCounts(context, visible);
  const totals = { files: visible.length, added: 0, removed: 0, binary: 0, uncounted: 0 };
  const listed = visible.map(({ repoPath, previousRepoPath, ...entry }) => {
    const key = pathKey(entry.path);
    const index = stagedCounts.get(key);
    const worktree = entry.indexStatus === "?" ? newCounts.get(key) : unstagedCounts.get(key);
    const sum = addCounts(index, worktree);
    if (!sum) totals.uncounted += 1;
    else {
      totals.added += sum.added;
      totals.removed += sum.removed;
      if (sum.binary) totals.binary += 1;
    }
    return {
      ...entry,
      ...(sum ? { added: sum.added, removed: sum.removed, binary: sum.binary } : {}),
      ...(index ? { indexStats: index } : {}),
      ...(worktree ? { worktreeStats: worktree } : {}),
    };
  });
  return {
    repository,
    branch: branch.output.toString("utf8").trim() || null,
    entries: listed,
    truncated: entries.length > STATUS_LIMIT,
    totals,
  };
}

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

function decodePatch(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

function parsePatch(source) {
  if (!source) return { hunks: [], truncated: false, preamble: "", sections: 0 };
  const lines = source.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const hunks = [];
  let firstHunk = lines.length;
  let seenLines = 0;
  let sections = 0;
  let truncated = false;
  const first = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?\r?$/;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith("diff --git ")) sections += 1;
    const header = first.exec(lines[index]);
    if (!header) continue;
    firstHunk = Math.min(firstHunk, index);
    const start = index;
    let oldLine = Number(header[1]);
    let newLine = Number(header[3]);
    const display = [];
    while (index + 1 < lines.length && /^[ +\\-]/.test(lines[index + 1])) {
      index += 1;
      const line = lines[index];
      const sign = line[0];
      seenLines += 1;
      const nextOld = sign === " " || sign === "-" ? oldLine++ : undefined;
      const nextNew = sign === " " || sign === "+" ? newLine++ : undefined;
      if (seenLines > REVIEW_LINES) {
        truncated = true;
        continue;
      }
      const value = (sign === "\\" ? line : line.slice(1)).replace(/\r$/, "");
      if (value.length > REVIEW_LINE_LENGTH) truncated = true;
      display.push({
        kind: sign === "+" ? "add" : sign === "-" ? "remove" : sign === " " ? "context" : "note",
        text: value.length > REVIEW_LINE_LENGTH ? value.slice(0, REVIEW_LINE_LENGTH) + "…" : value,
        oldLine: nextOld,
        newLine: nextNew,
      });
    }
    const raw = lines.slice(start, index + 1).join("\n") + "\n";
    if (display.length) hunks.push({ id: sha(String(start) + "\0" + raw), header: lines[start], lines: display, raw });
  }
  return { hunks, truncated, preamble: lines.slice(0, firstHunk).join("\n") + "\n", sections };
}

function diffOptions(input) {
  return {
    path: relativePath(input.path),
    staged: input.staged === true,
    ignoreWhitespace: input.ignoreWhitespace === true,
  };
}

async function readDiff(context, preferences, knownRevision) {
  if (!context.repository) throw new Error("This workspace is not in a Git repository.");
  const { repository, workspace } = context;
  const options = diffOptions(preferences);
  const entry = (await statusFor(context)).find((item) => pathKey(item.path) === pathKey(options.path));
  const checked = await inspectWorkspacePath(workspace, entry?.path ?? options.path);
  if (entry?.previousPath) await inspectWorkspacePath(workspace, entry.previousPath);
  const requested = entry?.path ?? checked.relative;
  const untracked = entry?.indexStatus === "?";
  const flags = [...DIFF_FLAGS, "--binary", "--full-index", "--patch", "--unified=3", "--find-renames"];
  if (options.ignoreWhitespace) flags.push("--ignore-all-space");
  let result = Buffer.alloc(0);
  if (entry && !entry.conflicted && !(untracked && options.staged)) {
    const args = untracked
      ? ["diff", "--no-index", ...flags, "--", "/dev/null", entry.repoPath]
      : ["diff", ...flags, ...(options.staged ? ["--cached"] : []), "--", ...[entry.repoPath, entry.previousRepoPath].filter(Boolean)];
    result = (await git(repository, args, { accept: untracked ? [1] : [] })).output;
  }
  const revision = createHash("sha256").update(JSON.stringify([
    requested, options.staged, options.ignoreWhitespace, entry?.indexStatus, entry?.worktreeStatus,
  ])).update(result).digest("hex");
  // A live refresh that already shows this exact revision skips parsing.
  if (knownRevision !== undefined && knownRevision === revision) {
    return { path: requested, staged: options.staged, ignoreWhitespace: options.ignoreWhitespace, revision, unchanged: true };
  }
  const source = decodePatch(result);
  const binary = source === null || /^(?:GIT binary patch|Binary files )/m.test(source);
  const parsed = parsePatch(binary ? "" : source);
  const canUpdateIndex = Boolean(entry && !entry.conflicted && result.length && !options.ignoreWhitespace && !parsed.truncated);
  const canStageHunks = Boolean(canUpdateIndex && !binary && parsed.sections === 1 &&
    !/^(?:old mode |new mode |new file mode |deleted file mode |rename from |copy from )/m.test(parsed.preamble));
  const canDiscard = canUpdateIndex && !options.staged;
  return {
    path: requested, previousPath: entry?.previousPath, staged: options.staged, ignoreWhitespace: options.ignoreWhitespace,
    revision,
    hunks: parsed.hunks,
    truncated: parsed.truncated,
    binary,
    conflicted: entry?.conflicted ?? false,
    untracked,
    canUpdateIndex,
    canStageHunks,
    canDiscard,
    canDiscardHunks: Boolean(canDiscard && canStageHunks && !untracked),
    patch: result,
    preamble: parsed.preamble,
  };
}

function publicDiff(diff) {
  const { patch, preamble, hunks, ...data } = diff;
  return { ...data, hunks: hunks.map(({ raw, ...hunk }) => hunk) };
}

async function readWorkspaceDiff(cwd, input) {
  return publicDiff(await readDiff(await repositoryFor(cwd), input));
}

// Live refresh for an open Diff: returns only the revision while it is
// unchanged, and the full public Diff once Git reports different content.
async function pollWorkspaceDiff(cwd, input) {
  const known = input?.knownRevision;
  if (known !== undefined && (typeof known !== "string" || !/^[a-f0-9]{64}$/.test(known))) throw new Error("Invalid diff revision.");
  const diff = await readDiff(await repositoryFor(cwd), input, known);
  return diff.unchanged ? diff : publicDiff(diff);
}

function serializedRepositoryOperation(repository, run) {
  const key = pathKey(repository);
  const prior = INDEX_OPERATIONS.get(key) ?? Promise.resolve();
  const operation = prior.catch(() => undefined).then(run);
  INDEX_OPERATIONS.set(key, operation);
  return operation.finally(() => {
    if (INDEX_OPERATIONS.get(key) === operation) INDEX_OPERATIONS.delete(key);
  });
}

async function updateWorkspaceIndex(cwd, input) {
  const context = await repositoryFor(cwd);
  if (!context.repository) throw new Error("This workspace is not in a Git repository.");
  if ((input.action !== "stage" && input.action !== "unstage") || (input.action === "unstage") !== (input.staged === true)) {
    throw new Error("Select the matching staged or unstaged diff before changing the Git index.");
  }
  return serializedRepositoryOperation(context.repository, async () => {
    const diff = await readDiff(context, input);
    if (diff.revision !== input.revision) throw new Error("This diff changed. Refresh before changing the Git index.");
    if (!diff.canUpdateIndex) throw new Error("This diff cannot be changed from this view.");
    let patch = diff.patch;
    if (input.hunkId !== undefined) {
      const hunk = diff.hunks.find((item) => item.id === input.hunkId);
      if (!diff.canStageHunks || !hunk) throw new Error("This hunk no longer matches the current diff.");
      patch = Buffer.from(diff.preamble + hunk.raw, "utf8");
    }
    const args = ["apply", "--cached", "--whitespace=nowarn", ...(input.action === "unstage" ? ["--reverse"] : []), "-"];
    await git(context.repository, args, { input: patch });
    return publicDiff(await readDiff(context, input));
  });
}

// Discard only ever reverses the reviewed worktree (unstaged) Diff. The index,
// staged content and every hunk that was not selected stay untouched, and Git
// refuses the reverse patch when the file no longer matches what was reviewed.
async function discardWorkspaceChange(cwd, input) {
  const context = await repositoryFor(cwd);
  if (!context.repository) throw new Error("This workspace is not in a Git repository.");
  if (input.staged === true) throw new Error("Discard applies to worktree changes. Unstage the change first.");
  if (input.ignoreWhitespace === true) throw new Error("Turn off Ignore whitespace before discarding changes.");
  if (typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision) ||
    (input.hunkId !== undefined && (typeof input.hunkId !== "string" || !/^[a-f0-9]{64}$/.test(input.hunkId)))) {
    throw new Error("Select a current diff before discarding changes.");
  }
  const options = { path: input.path, staged: false, ignoreWhitespace: false };
  return serializedRepositoryOperation(context.repository, async () => {
    const diff = await readDiff(context, options);
    if (diff.revision !== input.revision) throw new Error("This diff changed. Refresh before discarding changes.");
    if (!diff.canDiscard) throw new Error("This diff cannot be discarded from this view.");
    if (diff.untracked) {
      if (input.hunkId !== undefined) throw new Error("Discard the whole new file instead of one hunk.");
      const target = await inspectWorkspacePath(context.workspace, diff.path);
      if (!target.info?.isFile()) throw new Error("This diff changed. Refresh before discarding changes.");
      const latest = await readDiff(context, options);
      if (latest.revision !== input.revision) throw new Error("This diff changed. Refresh before discarding changes.");
      await fsp.rm(target.absolute);
    } else {
      let patch = diff.patch;
      if (input.hunkId !== undefined) {
        const hunk = diff.hunks.find((item) => item.id === input.hunkId);
        if (!diff.canDiscardHunks || !hunk) throw new Error("This hunk no longer matches the current diff.");
        patch = Buffer.from(diff.preamble + hunk.raw, "utf8");
      }
      await git(context.repository, ["apply", "--reverse", "--whitespace=nowarn", "-"], { input: patch });
    }
    return publicDiff(await readDiff(context, options));
  });
}

const COMMENT_COLUMNS = "id, file, display_path AS displayPath, staged, revision, hunk_id AS hunkId, side, line, " +
  "line_text AS lineText, body, created_at AS createdAt, follow_up_id AS followUpId, follow_up_ref AS followUpRef";
const FOLLOW_UP_LIMIT = 50;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function publicComment(row, displayPath) {
  const { file, displayPath: stored, followUpId, followUpRef, ...comment } = row;
  return { ...comment, path: displayPath ?? stored ?? file, staged: Boolean(row.staged),
    ...(followUpId ? { followUp: { id: followUpId, ref: followUpRef } } : {}) };
}

const FOLLOW_UP_TEXT = {
  en: {
    intro: "Please address each review comment below. Each item maps to exactly one saved Diff comment. " +
      "Reply with the item label (for example R1) for every change you make, and leave items you cannot address marked as such.",
    old: "old line", new: "new line", staged: "staged", worktree: "worktree", revision: "revision", earlier: " (earlier revision)",
  },
  zh: {
    intro: "请逐条处理以下审查批注。每一项只对应一条已保存的差异批注。每项修改请注明编号（如 R1），无法处理的项也请注明。",
    old: "旧行", new: "新行", staged: "已暂存", worktree: "工作区", revision: "版本", earlier: "（较早版本）",
  },
};

function followUpText(items, locale) {
  const copy = FOLLOW_UP_TEXT[locale === "zh" ? "zh" : "en"];
  return [copy.intro, ...items.map((item) => [
    `${item.ref} · ${item.path}:${item.line} · ${item.side === "old" ? copy.old : copy.new} · ` +
      `${item.staged ? copy.staged : copy.worktree} · ${copy.revision} ${item.revision.slice(0, 12)}${item.current ? "" : copy.earlier}`,
    `> ${item.lineText}`,
    item.body,
  ].join("\n"))].join("\n\n");
}

class WorkspaceReviewComments {
  constructor(databasePath) {
    if (typeof databasePath !== "string" || !path.isAbsolute(databasePath)) throw new Error("An app-owned review database is required.");
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS review_comments (" +
      "id TEXT PRIMARY KEY, workspace TEXT NOT NULL, file TEXT NOT NULL, staged INTEGER NOT NULL, " +
      "revision TEXT NOT NULL, hunk_id TEXT NOT NULL, side TEXT NOT NULL, line INTEGER NOT NULL, " +
      "line_text TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL); " +
      "CREATE INDEX IF NOT EXISTS review_comments_file ON review_comments(workspace, file, staged, created_at);",
    );
    // Several app services share this database. The migration runs under one
    // write lock so concurrent connections add each column exactly once.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const columns = new Set(this.db.prepare("PRAGMA table_info(review_comments)").all().map(({ name }) => name));
      for (const column of ["display_path", "follow_up_id", "follow_up_ref"]) {
        if (!columns.has(column)) this.db.exec(`ALTER TABLE review_comments ADD COLUMN ${column} TEXT`);
      }
      this.db.exec("CREATE TABLE IF NOT EXISTS review_follow_ups (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, " +
        "created_at INTEGER NOT NULL, items TEXT NOT NULL); " +
        "CREATE INDEX IF NOT EXISTS review_follow_ups_workspace ON review_follow_ups(workspace, created_at);");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.db.close();
      throw error;
    }
  }

  async list(cwd, input) {
    const workspace = pathKey(await realDirectory(cwd));
    const file = pathKey(relativePath(input.path));
    const rows = this.db.prepare(
      `SELECT ${COMMENT_COLUMNS} FROM review_comments WHERE workspace = ? AND file = ? AND staged = ? ORDER BY created_at DESC, id LIMIT 200`,
    ).all(workspace, file, Number(input.staged === true));
    return rows.map((row) => publicComment(row, input.path));
  }

  async listAll(cwd) {
    const workspace = pathKey(await realDirectory(cwd));
    // The newest 200 comments, oldest first, so follow-ups keep their reading order.
    return this.db.prepare(`SELECT * FROM (SELECT ${COMMENT_COLUMNS} FROM review_comments WHERE workspace = ? ` +
      "ORDER BY created_at DESC, id DESC LIMIT 200) ORDER BY createdAt, id")
      .all(workspace).map((row) => publicComment(row));
  }

  // Records which saved comments were handed to the Agent and under which
  // label, so each comment maps to exactly one follow-up item and revision.
  async followUp(cwd, input) {
    const ids = input?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > FOLLOW_UP_LIMIT || ids.some((id) => typeof id !== "string" || !UUID.test(id)) ||
      new Set(ids).size !== ids.length) throw new Error("Select between 1 and 50 saved review comments.");
    const context = await repositoryFor(cwd);
    if (!context.repository) throw new Error("This workspace is not in a Git repository.");
    const workspace = pathKey(context.workspace);
    const rows = ids.map((id) => this.db.prepare(`SELECT ${COMMENT_COLUMNS} FROM review_comments WHERE id = ? AND workspace = ?`).get(id, workspace));
    if (rows.some((row) => !row)) throw new Error("A selected review comment is no longer available.");
    const revisions = new Map();
    for (const row of rows) {
      const comment = publicComment(row);
      const key = JSON.stringify([row.file, comment.staged]);
      if (revisions.has(key)) continue;
      try { revisions.set(key, (await readDiff(context, { path: comment.path, staged: comment.staged })).revision); }
      catch { revisions.set(key, null); }
    }
    const items = rows.map((row, index) => {
      const comment = publicComment(row);
      return { ref: `R${index + 1}`, commentId: comment.id, path: comment.path, staged: comment.staged, revision: comment.revision,
        hunkId: comment.hunkId, side: comment.side, line: comment.line, lineText: comment.lineText, body: comment.body,
        current: revisions.get(JSON.stringify([row.file, comment.staged])) === comment.revision };
    });
    const record = { id: randomUUID(), createdAt: Date.now(), items };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO review_follow_ups VALUES (?, ?, ?, ?)").run(record.id, workspace, record.createdAt, JSON.stringify(items));
      const mark = this.db.prepare("UPDATE review_comments SET follow_up_id = ?, follow_up_ref = ? WHERE id = ? AND workspace = ?");
      for (const item of items) {
        if (mark.run(record.id, item.ref, item.commentId, workspace).changes !== 1) throw new Error("A selected review comment is no longer available.");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { ...record, text: followUpText(items, input.locale) };
  }

  async save(cwd, input) {
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body || body.length > 4000 || !Number.isInteger(input.line) || input.line < 1 ||
      (input.side !== "old" && input.side !== "new")) throw new Error("A comment and a valid diff line are required.");
    const context = await repositoryFor(cwd);
    const diff = await readDiff(context, input);
    if (diff.revision !== input.revision) throw new Error("This diff changed. Select the comment line again.");
    const location = diff.hunks.find((hunk) => hunk.id === input.hunkId)?.lines.find((line) =>
      (input.side === "old" ? line.oldLine : line.newLine) === input.line);
    if (!location) throw new Error("The selected review line does not exist in this diff.");
    const result = {
      id: randomUUID(), path: diff.path, staged: diff.staged, revision: diff.revision, hunkId: input.hunkId,
      side: input.side, line: input.line, lineText: location.text, body, createdAt: Date.now(),
    };
    this.db.prepare("INSERT INTO review_comments (id, workspace, file, staged, revision, hunk_id, side, line, line_text, body, " +
      "created_at, display_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      result.id, pathKey(context.workspace), pathKey(result.path), Number(result.staged), result.revision,
      result.hunkId, result.side, result.line, result.lineText, result.body, result.createdAt, result.path,
    );
    return result;
  }

  async remove(cwd, { id }) {
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error("A valid review comment is required.");
    const workspace = pathKey(await realDirectory(cwd));
    return this.db.prepare("DELETE FROM review_comments WHERE id = ? AND workspace = ?").run(id, workspace).changes === 1;
  }

  close() {
    this.db.close();
  }
}

module.exports = {
  setManagedWorktreeResolver,
  ...files, listWorkspaceChanges, readWorkspaceDiff, pollWorkspaceDiff, updateWorkspaceIndex, discardWorkspaceChange, WorkspaceReviewComments,
};
