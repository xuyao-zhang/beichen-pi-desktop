"use strict";

const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");
const files = require("./workspace-file-service.cjs");

const GIT_LIMIT = 8 * 1024 * 1024;
const STATUS_LIMIT = 1500;
const REVIEW_LINES = 12000;
const REVIEW_LINE_LENGTH = 8000;
const INDEX_OPERATIONS = new Map();
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const GIT_ENV_OVERRIDES = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_NAMESPACE|GIT_PREFIX|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG(?:_.*)?|GIT_(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|GIT_EXTERNAL_DIFF)$/i;
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

function git(cwd, args, options = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_ENV_OVERRIDES.test(name)));
  env.GIT_LITERAL_PATHSPECS = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.LC_ALL = "C";
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-c", "core.quotePath=false", ...args], {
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

async function listWorkspaceChanges(cwd) {
  const context = await repositoryFor(cwd);
  if (!context.repository) return { repository: null, branch: null, entries: [], truncated: false };
  const { repository, scope } = context;
  const stats = ["diff", ...DIFF_FLAGS, "--numstat", "-z", "--find-renames"];
  const pathspec = scope ? ["--", scope] : ["--"];
  const [entries, branch, staged, unstaged] = await Promise.all([
    statusFor(context),
    git(repository, ["branch", "--show-current"]),
    git(repository, [...stats, "--cached", ...pathspec]),
    git(repository, [...stats, ...pathspec]),
  ]);
  const stagedCounts = parseNumstat(staged.output, scope);
  const unstagedCounts = parseNumstat(unstaged.output, scope);
  return {
    repository,
    branch: branch.output.toString("utf8").trim() || null,
    entries: entries.slice(0, STATUS_LIMIT).map(({ repoPath, previousRepoPath, ...entry }) => {
      const first = stagedCounts.get(pathKey(entry.path));
      const second = unstagedCounts.get(pathKey(entry.path));
      return {
        ...entry,
        ...(first || second ? {
          added: (first?.added ?? 0) + (second?.added ?? 0),
          removed: (first?.removed ?? 0) + (second?.removed ?? 0),
          binary: Boolean(first?.binary || second?.binary),
        } : {}),
      };
    }),
    truncated: entries.length > STATUS_LIMIT,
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

async function readDiff(context, preferences) {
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
  const source = decodePatch(result);
  const binary = source === null || /^(?:GIT binary patch|Binary files )/m.test(source);
  const parsed = parsePatch(binary ? "" : source);
  const canUpdateIndex = Boolean(entry && !entry.conflicted && result.length && !options.ignoreWhitespace && !parsed.truncated);
  const canStageHunks = Boolean(canUpdateIndex && !binary && parsed.sections === 1 &&
    !/^(?:old mode |new mode |new file mode |deleted file mode |rename from |copy from )/m.test(parsed.preamble));
  return {
    path: requested, previousPath: entry?.previousPath, staged: options.staged, ignoreWhitespace: options.ignoreWhitespace,
    revision: createHash("sha256").update(JSON.stringify([
      requested, options.staged, options.ignoreWhitespace, entry?.indexStatus, entry?.worktreeStatus,
    ])).update(result).digest("hex"),
    hunks: parsed.hunks,
    truncated: parsed.truncated,
    binary,
    conflicted: entry?.conflicted ?? false,
    canUpdateIndex,
    canStageHunks,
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

async function updateWorkspaceIndex(cwd, input) {
  const context = await repositoryFor(cwd);
  if (!context.repository) throw new Error("This workspace is not in a Git repository.");
  if ((input.action !== "stage" && input.action !== "unstage") || (input.action === "unstage") !== (input.staged === true)) {
    throw new Error("Select the matching staged or unstaged diff before changing the Git index.");
  }
  const key = pathKey(context.repository);
  const prior = INDEX_OPERATIONS.get(key) ?? Promise.resolve();
  const operation = prior.catch(() => undefined).then(async () => {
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
  INDEX_OPERATIONS.set(key, operation);
  return operation.finally(() => {
    if (INDEX_OPERATIONS.get(key) === operation) INDEX_OPERATIONS.delete(key);
  });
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
  }

  async list(cwd, input) {
    const workspace = pathKey(await realDirectory(cwd));
    const file = pathKey(relativePath(input.path));
    const rows = this.db.prepare(
      "SELECT id, staged, revision, hunk_id AS hunkId, side, line, line_text AS lineText, body, created_at AS createdAt " +
      "FROM review_comments WHERE workspace = ? AND file = ? AND staged = ? ORDER BY created_at DESC, id LIMIT 200",
    ).all(workspace, file, Number(input.staged === true));
    return rows.map((row) => ({ ...row, path: input.path, staged: Boolean(row.staged) }));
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
    this.db.prepare("INSERT INTO review_comments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      result.id, pathKey(context.workspace), pathKey(result.path), Number(result.staged), result.revision,
      result.hunkId, result.side, result.line, result.lineText, result.body, result.createdAt,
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

module.exports = { ...files, listWorkspaceChanges, readWorkspaceDiff, updateWorkspaceIndex, WorkspaceReviewComments };
