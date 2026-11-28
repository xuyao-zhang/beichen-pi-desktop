"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const { promisify } = require("node:util");
const { restoreWorkspaceImages, withWorkspaceImageLease } = require("./apply-patch.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, relativePath, statIfPresent } = require("./workspace-paths.cjs");

const run = promisify(execFile);
const OMITTED = new Set([".git", ".codex", ".claude", ".gemini", ".pi", ".cache", ".next", ".nuxt", ".venv", "venv", "node_modules", "vendor", "dist", "build", "coverage", "target"]);
// turn_end seals the workspace when Pi settles after a prompt; it is the exact
// "after" side of the "this turn" review scope and is not a Rewind target.
const REASONS = new Set(["prompt", "tool", "editor", "discard", "before_restore", "turn_end"]);
const DIGEST = /^[a-f\d]{64}$/;
const APP_ID = /^[a-z\d][a-z\d._-]{0,159}$/i;
const NOFOLLOW = process.platform === "win32" ? 0 : (constants.O_NOFOLLOW || 0);
const MiB = 1024 * 1024;
const LINE_STATS_BYTES = 256 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
// Captures that name the paths about to change record only those paths (plus every path touched since
// the turn's baseline) on top of the latest full baseline, instead of rescanning the project.
const TARGETED = new Set(["tool", "editor", "discard"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const GIT_CONTEXT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function modeFor(stat) {
  const mode = Number(stat.mode);
  return process.platform === "win32" ? (mode & 0o200 ? 0o666 : 0o444) : mode & 0o777;
}

function excluded(relative) {
  return relative.split(/[/\\]/).some((part) => OMITTED.has(part.toLowerCase()));
}

function vendorStateDirectory(root) {
  const candidates = [
    process.env.APPDATA && path.join(process.env.APPDATA, "Claude"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "AnthropicClaude"),
    process.env.PI_CODING_AGENT_DIR,
  ].filter((value) => typeof value === "string" && path.isAbsolute(value));
  return candidates.some((directory) => pathKey(directory) === pathKey(root) || isInside(directory, root));
}

function checkpointPath(input) {
  const relative = relativePath(input);
  if (excluded(relative)) throw new Error("此路径不在文件检查点范围内 · This path is outside what checkpoints cover");
  return relative;
}

function fingerprint(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeNs, stat.ctimeNs].join(":");
}

function changedFiles(current, target) {
  const existing = new Map(current.map((file) => [pathKey(file.path), file]));
  const desired = new Map(target.map((file) => [pathKey(file.path), file]));
  const paths = [...new Set([...existing.keys(), ...desired.keys()])].sort();
  return paths.flatMap((key) => {
    const before = existing.get(key);
    const after = desired.get(key);
    if (before && after && before.path !== after.path) throw new Error(`不能恢复仅大小写不同的文件路径：${before.path}`);
    if (before && after && before.sha === after.sha && before.mode === after.mode) return [];
    return [{ path: (after || before).path, before, after }];
  });
}

async function gitPaths(root) {
  let directory = root;
  for (;;) {
    if (await statIfPresent(path.join(directory, ".git"))) break;
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  for (const key of GIT_CONTEXT) delete env[key];
  try {
    const { stdout } = await run("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], {
      env, encoding: "utf8", windowsHide: true, timeout: 20_000, maxBuffer: 16 * MiB,
    });
    return stdout.split("\0").filter(Boolean);
  } catch (error) {
    if (error.code === "ENOENT" || /not a git repository/i.test(error.stderr ?? "")) return undefined;
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("项目文件清单超过检查点容量 · The project file list is larger than checkpoints allow");
    throw new Error("Git 无法枚举检查点文件 · Git could not list the files to checkpoint", { cause: error });
  }
}

async function diskPaths(root, maxFiles) {
  const files = [];
  const pending = [""];
  let scanned = 0;
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      if (++scanned > maxFiles * 8) throw new Error("项目目录清单超过检查点容量 · The project folder list is larger than checkpoints allow");
      if (excluded(entry.name)) continue;
      const relative = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile()) files.push(relative);
      if (files.length > maxFiles) throw new Error("项目文件数量超过检查点容量 · The project has more files than checkpoints allow");
    }
  }
  return files;
}

/**
 * Path inspection for one capture. Same rules as inspectWorkspacePath (no symlinked, junctioned or
 * aliased parents, regular files only), but each parent directory is checked once per capture rather
 * than once per file, and the file is stat'ed with nanosecond times so an unchanged file can be
 * recognised without opening it.
 */
function createInspector(root) {
  const parents = new Map();
  const parentState = (prefix, absolute) => {
    let state = parents.get(prefix);
    if (!state) {
      state = (async () => {
        const info = await statIfPresent(absolute);
        if (!info) return "missing";
        if (info.isSymbolicLink() || !info.isDirectory()) return "unsafe";
        if (process.platform === "win32" && pathKey(await fs.realpath(absolute)) !== pathKey(absolute)) return "alias";
        return "present";
      })();
      parents.set(prefix, state);
    }
    return state;
  };
  return async (input, strict) => {
    const relative = relativePath(input);
    const absolute = path.resolve(root, relative);
    if (!isInside(root, absolute)) throw new Error(`Path is outside the workspace: ${input}`);
    let prefix = "";
    let current = root;
    for (const segment of relative.split("/").slice(0, -1)) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      current = path.join(current, segment);
      const state = await parentState(prefix, current);
      if (state === "missing") return { relative, absolute, info: undefined };
      if (state === "alias") throw new Error(`Unsafe Windows directory alias: ${input}`);
      if (state === "unsafe") {
        if (!strict) return undefined;
        throw new Error(`Unsafe parent for workspace path: ${input}`);
      }
    }
    let info;
    try {
      info = await fs.lstat(absolute, { bigint: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return { relative, absolute, info: undefined };
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      if (!strict) return undefined;
      throw new Error(`Unsafe workspace file: ${input}`);
    }
    const checkAlias = async () => {
      if (process.platform === "win32" && pathKey(await fs.realpath(absolute)) !== pathKey(absolute)) {
        throw new Error(`Unsafe Windows file alias: ${input}`);
      }
    };
    return { relative, absolute, info, checkAlias };
  };
}

/**
 * Records one file. A file whose stat fingerprint matches its previous record is reused without being
 * opened; anything else is read through a handle that must still be the file that was inspected.
 */
async function snapshotFile(location, previous, { limits, keepBytes, data }) {
  const { relative, absolute, info } = location;
  const size = Number(info.size);
  if (size > limits.maxFileBytes) throw new Error(`文件超过检查点容量：${relative} · The file is larger than checkpoints allow: ${relative}`);
  const stamp = fingerprint(info);
  // Unchanged since its last record: the digest (and stored bytes) of that record still hold.
  if (previous?.fingerprint === stamp) return { path: relative, sha: previous.sha, size, mode: modeFor(info), fingerprint: stamp };
  await location.checkAlias();
  const handle = await fs.open(absolute, constants.O_RDONLY | NOFOLLOW);
  try {
    const initial = await handle.stat({ bigint: true });
    if (!initial.isFile() || initial.dev !== info.dev || initial.ino !== info.ino) {
      throw new Error(`收集检查点期间文件被替换：${relative} · A file was replaced while the checkpoint was taken: ${relative}`);
    }
    const opened = Number(initial.size);
    if (opened > limits.maxFileBytes) throw new Error(`文件超过检查点容量：${relative} · The file is larger than checkpoints allow: ${relative}`);
    const sealed = fingerprint(initial);
    const content = await handle.readFile();
    if (content.length !== opened || fingerprint(await handle.stat({ bigint: true })) !== sealed) {
      throw new Error(`收集检查点期间文件已变更：${relative} · A file changed while the checkpoint was taken: ${relative}`);
    }
    const sha = digest(content);
    if (keepBytes === true || (keepBytes === "small" && opened <= LINE_STATS_BYTES)) data.set(sha, content);
    return { path: relative, sha, size: opened, mode: modeFor(initial), fingerprint: sealed };
  } finally {
    await handle.close();
  }
}

function revisionOf(files) {
  return digest(JSON.stringify(files.map(({ path, sha, mode }) => [path, sha, mode])));
}

function strictMap(values) {
  return new Map(values.map((value) => {
    const relative = checkpointPath(value);
    return [pathKey(relative), relative];
  }));
}

function byPathKey(left, right) {
  const a = pathKey(left.path);
  const b = pathKey(right.path);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A full image of the workspace: every listed file plus the strict paths (a baseline). */
async function scanWorkspace(root, { limits, strictPaths = [], reuse = [], keepBytes = false }) {
  const strict = strictMap(strictPaths);
  const discovery = await gitPaths(root) ?? await diskPaths(root, limits.maxFiles);
  const paths = new Map(strict);
  for (const file of discovery) {
    if (excluded(file)) continue;
    const relative = checkpointPath(file);
    const key = pathKey(relative);
    if (paths.has(key) && paths.get(key) !== relative) throw new Error(`检查点遇到文件路径别名：${relative} · Two paths name the same file: ${relative}`);
    paths.set(key, relative);
  }
  if (paths.size > limits.maxFiles) throw new Error("项目文件数量超过检查点容量 · The project has more files than checkpoints allow");

  const known = new Map(reuse.map((file) => [pathKey(file.path), file]));
  const inspect = createInspector(root);
  const data = new Map();
  const files = [];
  let bytes = 0;
  for (const key of [...paths.keys()].sort()) {
    const relative = paths.get(key);
    const location = await inspect(relative, strict.has(key));
    if (!location?.info) continue;
    // Paths named by a tool or the user are always checked for aliases; listed paths come from Git or
    // the directory itself and are checked whenever their bytes are read.
    if (strict.has(key)) await location.checkAlias();
    const file = await snapshotFile(location, known.get(key), { limits, keepBytes, data });
    bytes += file.size;
    if (bytes > limits.maxWorkspaceBytes) throw new Error("项目文件总大小超过检查点容量 · The project is larger than checkpoints allow");
    files.push(file);
  }
  const sortedStrict = [...strict.values()].sort();
  return { files, data, bytes, strictPaths: sortedStrict, revision: revisionOf(files), manifest: { files, strictPaths: sortedStrict } };
}

/**
 * A targeted image: the latest baseline with every path touched since that baseline, and the paths about
 * to be touched now, read again. Nothing else in the project is listed, stat'ed or read; a file that only
 * a shell command or another program changed since the baseline keeps its baseline image.
 */
async function scanTouched(root, { limits, latest, paths: requested }) {
  const touched = strictMap([...latest.touched, ...requested]);
  const strict = strictMap([...latest.strictPaths, ...requested]);
  const inspect = createInspector(root);
  const known = new Map(latest.files.map((file) => [pathKey(file.path), file]));
  const data = new Map();
  const overlay = [];
  for (const key of [...touched.keys()].sort()) {
    const location = await inspect(touched.get(key), true);
    if (!location.info) continue;
    await location.checkAlias();
    overlay.push(await snapshotFile(location, known.get(key), { limits, keepBytes: true, data }));
  }
  const replaced = new Set(touched.keys());
  const files = latest.baseFiles.filter((file) => !replaced.has(pathKey(file.path))).concat(overlay).sort(byPathKey);
  if (files.length > limits.maxFiles) throw new Error("项目文件数量超过检查点容量 · The project has more files than checkpoints allow");
  const bytes = files.reduce((total, file) => total + file.size, 0);
  if (bytes > limits.maxWorkspaceBytes) throw new Error("项目文件总大小超过检查点容量 · The project is larger than checkpoints allow");
  const strictPaths = [...strict.values()].sort();
  return { files, data, bytes, strictPaths, revision: revisionOf(files),
    manifest: { base: latest.baseSha, touched: [...touched.values()].sort(), files: overlay, strictPaths } };
}

function decodeLines(data) {
  try {
    const content = utf8.decode(data);
    if (content.includes("\0")) return undefined;
    return content.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+/g) ?? [];
  } catch {
    return undefined;
  }
}

function exactLineDelta(before, after) {
  const left = decodeLines(before);
  const right = decodeLines(after);
  if (!left || !right) return { lineStatus: "binary" };
  let start = 0;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (start < leftEnd && start < rightEnd && left[start] === right[start]) start++;
  while (start < leftEnd && start < rightEnd && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--;
    rightEnd--;
  }
  const removed = leftEnd - start;
  const added = rightEnd - start;
  // The shortest insert/delete edit script is determined by the longest
  // common subsequence. Bound the ambiguous middle after trimming equality.
  if (removed * added > 1_000_000) return { lineStatus: "too-large" };
  const shared = new Uint32Array(added + 1);
  for (let row = start; row < leftEnd; row++) {
    let diagonal = 0;
    for (let column = 1; column <= added; column++) {
      const previous = shared[column];
      shared[column] = left[row] === right[start + column - 1] ? diagonal + 1 : Math.max(shared[column - 1], previous);
      diagonal = previous;
    }
  }
  return { lineStatus: "text", addedLines: added - shared[added], removedLines: removed - shared[added] };
}

async function projectedStorage(directory) {
  const pending = [];
  let current = path.resolve(directory);
  for (;;) {
    try {
      return path.join(await realDirectory(current), ...pending.reverse());
    } catch (error) {
      const parent = path.dirname(current);
      if (error.code !== "ENOENT" || parent === current) throw error;
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

function publicCheckpoint(row) {
  return { id: row.id, sessionId: row.session_id, entryId: row.entry_id, cwd: row.cwd, createdAt: row.created_at,
    reason: row.reason, label: row.label, fileCount: row.file_count, bytes: row.total_bytes };
}

class WorkspaceCheckpoints {
  constructor({ stateDir, limits = {} }) {
    if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw new Error("检查点需要应用专用状态目录");
    this.stateDir = stateDir;
    this.limits = { maxFiles: 12_000, maxFileBytes: 32 * MiB, maxWorkspaceBytes: 256 * MiB, maxStoreBytes: 1_500 * MiB,
      maxCheckpointsPerSession: 200, maxAgeMs: 30 * DAY_MS, ...limits };
  }

  /**
   * The full image a stored manifest describes. A baseline is stored whole; a targeted capture stores the
   * paths touched since its baseline and refers to the baseline by digest (one level, never a chain).
   */
  resolve(db, sha, entries) {
    const manifest = JSON.parse(entries);
    if (!manifest.base) {
      return { files: manifest.files, strictPaths: manifest.strictPaths ?? [], touched: [], baseSha: sha, baseFiles: manifest.files };
    }
    const stored = db.prepare("SELECT entries FROM checkpoint_manifests WHERE sha = ?").get(manifest.base);
    const baseline = stored ? JSON.parse(stored.entries) : undefined;
    if (!baseline || baseline.base) throw new Error("检查点基线缺失 · The checkpoint baseline is missing");
    const replaced = new Set(manifest.touched.map(pathKey));
    const files = baseline.files.filter((file) => !replaced.has(pathKey(file.path))).concat(manifest.files).sort(byPathKey);
    return { files, strictPaths: manifest.strictPaths, touched: manifest.touched, baseSha: manifest.base, baseFiles: baseline.files };
  }

  async scope(cwd, sessionId) {
    if (typeof sessionId !== "string" || !APP_ID.test(sessionId)) throw new Error("检查点会话 ID 无效");
    const root = await realDirectory(cwd);
    if (excluded(root) || vendorStateDirectory(root)) throw new Error("当前目录不在文件检查点范围内 · This folder is outside what checkpoints cover");
    const configuredState = await projectedStorage(this.stateDir);
    if (pathKey(root) === pathKey(configuredState) || isInside(root, configuredState)) throw new Error("检查点状态必须位于项目目录之外");
    await fs.mkdir(configuredState, { recursive: true, mode: 0o700 });
    const storage = await realDirectory(configuredState);
    if (pathKey(root) === pathKey(storage) || isInside(root, storage)) throw new Error("检查点状态必须位于项目目录之外");
    return { root, storage, sessionId };
  }

  async withDb({ storage }, operation) {
    const file = path.join(storage, "file-checkpoints.sqlite");
    const info = await statIfPresent(file);
    if (info && (info.isSymbolicLink() || !info.isFile())) throw new Error("检查点数据库位置无效");
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS checkpoint_blobs (sha TEXT PRIMARY KEY, data BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS checkpoint_manifests (sha TEXT PRIMARY KEY, entries TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS checkpoints (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
          entry_id TEXT, cwd TEXT NOT NULL, scope_key TEXT NOT NULL, created_at INTEGER NOT NULL,
          reason TEXT NOT NULL, label TEXT NOT NULL, file_count INTEGER NOT NULL, total_bytes INTEGER NOT NULL,
          manifest_sha TEXT NOT NULL REFERENCES checkpoint_manifests(sha)
        );
        CREATE INDEX IF NOT EXISTS checkpoints_session ON checkpoints (session_id, scope_key, seq DESC);
        CREATE INDEX IF NOT EXISTS checkpoints_created ON checkpoints (created_at);`);
      return await operation(db);
    } finally {
      db.close();
    }
  }

  save(db, scoped, input, snapshot) {
    const manifest = snapshot.manifest?.base ? snapshot.manifest : { files: snapshot.files, strictPaths: snapshot.strictPaths };
    const text = JSON.stringify(manifest);
    const sha = digest(text);
    const id = randomUUID();
    db.exec("BEGIN IMMEDIATE");
    try {
      const insertBlob = db.prepare("INSERT OR IGNORE INTO checkpoint_blobs VALUES (?, ?)");
      for (const [key, data] of snapshot.data) insertBlob.run(key, data);
      db.prepare("INSERT OR IGNORE INTO checkpoint_manifests VALUES (?, ?)").run(sha, text);
      db.prepare(`INSERT INTO checkpoints (id, session_id, entry_id, cwd, scope_key, created_at, reason, label, file_count, total_bytes, manifest_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, scoped.sessionId, input.entryId ?? null, scoped.root, pathKey(scoped.root), Date.now(), input.reason,
          String(input.label ?? "").slice(0, 320).replace(/\s+/g, " ").trim().slice(0, 120), snapshot.files.length, snapshot.bytes, sha);
      this.retain(db, scoped, id);
      const row = db.prepare("SELECT * FROM checkpoints WHERE id = ?").get(id);
      db.exec("COMMIT");
      return publicCheckpoint(row);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  // Blobs and manifests no checkpoint refers to any more are removed; a baseline stays while a
  // targeted capture over it is kept.
  collect(db) {
    db.exec(`DELETE FROM checkpoint_manifests WHERE sha NOT IN (SELECT manifest_sha FROM checkpoints) AND sha NOT IN (
      SELECT json_extract(manifest.entries, '$.base') FROM checkpoint_manifests AS manifest
      WHERE manifest.sha IN (SELECT manifest_sha FROM checkpoints) AND json_extract(manifest.entries, '$.base') IS NOT NULL)`);
    db.exec(`DELETE FROM checkpoint_blobs WHERE sha NOT IN (
      SELECT json_extract(file.value, '$.sha') FROM checkpoint_manifests AS manifest, json_each(manifest.entries, '$.files') AS file)`);
  }

  // Checkpoints older than the age limit (30 days by default) are removed from every session and folder.
  expire(db, keepId) {
    const removed = db.prepare("DELETE FROM checkpoints WHERE created_at < ? AND id IS NOT ?").run(Date.now() - this.limits.maxAgeMs, keepId ?? null);
    if (removed.changes) this.collect(db);
    return Number(removed.changes);
  }

  // Bounded retention, inside the save transaction: checkpoints past the age limit go, each session
  // keeps its newest checkpoints for this folder, and the store stays under its byte budget by
  // dropping the oldest checkpoints of any session (never the one just saved).
  retain(db, scoped, keepId) {
    const storeBytes = () => db.prepare(`SELECT (SELECT COALESCE(SUM(length(data)), 0) FROM checkpoint_blobs)
      + (SELECT COALESCE(SUM(length(CAST(entries AS BLOB))), 0) FROM checkpoint_manifests) AS bytes`).get().bytes;
    const collect = () => this.collect(db);
    this.expire(db, keepId);
    const stale = db.prepare(`DELETE FROM checkpoints WHERE session_id = ? AND scope_key = ? AND seq NOT IN (
      SELECT seq FROM checkpoints WHERE session_id = ? AND scope_key = ? ORDER BY seq DESC LIMIT ?)`)
      .run(scoped.sessionId, pathKey(scoped.root), scoped.sessionId, pathKey(scoped.root), this.limits.maxCheckpointsPerSession);
    if (stale.changes) collect();
    const oldest = db.prepare("SELECT seq FROM checkpoints WHERE id <> ? ORDER BY seq ASC LIMIT 1");
    const remove = db.prepare("DELETE FROM checkpoints WHERE seq = ?");
    while (storeBytes() > this.limits.maxStoreBytes) {
      const next = oldest.get(keepId);
      if (!next) throw new Error("应用检查点存储已达到容量，现有检查点已保留 · The checkpoint store is full");
      remove.run(next.seq);
      collect();
    }
  }

  async capture(input) {
    if (!REASONS.has(input.reason) || (input.entryId != null && (typeof input.entryId !== "string" || !APP_ID.test(input.entryId)))) {
      throw new Error("检查点来源或节点 ID 无效");
    }
    const scoped = await this.scope(input.cwd, input.sessionId);
    return withWorkspaceImageLease({ cwd: scoped.root, stateDir: scoped.storage }, () => this.withDb(scoped, async (db) => {
      const latest = db.prepare(`SELECT c.reason, m.sha, m.entries FROM checkpoints c INNER JOIN checkpoint_manifests m ON m.sha = c.manifest_sha
        WHERE c.session_id = ? AND c.scope_key = ? ORDER BY c.seq DESC LIMIT 1`).get(scoped.sessionId, pathKey(scoped.root));
      const previous = latest ? this.resolve(db, latest.sha, latest.entries) : undefined;
      const paths = Array.isArray(input.paths) ? input.paths : [];
      // Before an edit only the paths it names (and those touched since the baseline) are read. A prompt,
      // a turn seal, a capture with nothing earlier to build on, and the first capture after a Rewind
      // (which rewrote files the latest record does not describe) take a full baseline.
      const snapshot = previous && paths.length && TARGETED.has(input.reason) && latest.reason !== "before_restore"
        ? await scanTouched(scoped.root, { limits: this.limits, latest: previous, paths })
        : await scanWorkspace(scoped.root, { limits: this.limits, keepBytes: true, reuse: previous?.files ?? [],
          strictPaths: [...new Set([...(previous?.strictPaths ?? []), ...paths])] });
      return this.save(db, scoped, input, snapshot);
    }));
  }

  /** Age cleanup without a new checkpoint (run when the app starts). Returns the number removed. */
  async sweep() {
    const storage = await projectedStorage(this.stateDir);
    const info = await statIfPresent(path.join(storage, "file-checkpoints.sqlite"));
    if (!info?.isFile()) return 0;
    return this.withDb({ storage }, (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const removed = this.expire(db);
        db.exec("COMMIT");
        return removed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  async list(input) {
    const scoped = await this.scope(input.cwd, input.sessionId);
    return this.withDb(scoped, (db) => db.prepare("SELECT * FROM checkpoints WHERE session_id = ? AND scope_key = ? AND reason <> 'turn_end' ORDER BY seq DESC")
      .all(scoped.sessionId, pathKey(scoped.root)).map(publicCheckpoint));
  }

  /**
   * The latest turn of this session: the workspace when the last user message
   * started it, and the workspace when Pi settled after it. A turn that has not
   * settled yet (or has no seal) is compared with the live workspace instead.
   * `read(file)` returns a verified image of either side.
   */
  async turn(input, consumer) {
    const scoped = await this.scope(input.cwd, input.sessionId);
    return this.withDb(scoped, async (db) => {
      const select = `SELECT c.*, m.entries FROM checkpoints c INNER JOIN checkpoint_manifests m ON m.sha = c.manifest_sha
        WHERE c.session_id = ? AND c.scope_key = ?`;
      const start = db.prepare(`${select} AND c.reason = 'prompt' ORDER BY c.seq DESC LIMIT 1`).get(scoped.sessionId, pathKey(scoped.root));
      if (!start) return consumer(undefined);
      const end = db.prepare(`${select} AND c.reason = 'turn_end' AND c.seq > ? ORDER BY c.seq LIMIT 1`).get(scoped.sessionId, pathKey(scoped.root), start.seq);
      const before = this.resolve(db, start.manifest_sha, start.entries);
      const live = end ? undefined : await scanWorkspace(scoped.root, { limits: this.limits, keepBytes: "small", reuse: before.files,
        strictPaths: [...new Set([...before.strictPaths, ...before.files.map((file) => file.path)])] });
      const after = end ? this.resolve(db, end.manifest_sha, end.entries) : live;
      const stored = db.prepare("SELECT data FROM checkpoint_blobs WHERE sha = ?");
      const read = async (file) => {
        if (!file) return Buffer.alloc(0);
        let data = stored.get(file.sha)?.data ?? live?.data.get(file.sha);
        if (!data && live) {
          const location = await inspectWorkspacePath(scoped.root, file.path);
          data = location.info ? await fs.readFile(location.absolute) : undefined;
        }
        if (!data || digest(data) !== file.sha) throw new Error(`检查点数据无法校验：${file.path}`);
        return Buffer.from(data);
      };
      return consumer({ root: scoped.root, start: publicCheckpoint(start), end: end ? publicCheckpoint(end) : undefined,
        revision: end ? end.manifest_sha : live.revision, changes: changedFiles(before.files, after.files), read });
    });
  }

  locate(db, scoped, id) {
    if (typeof id !== "string" || !APP_ID.test(id)) throw new Error("检查点 ID 无效");
    const row = db.prepare(`SELECT c.*, m.entries FROM checkpoints c INNER JOIN checkpoint_manifests m ON m.sha = c.manifest_sha
      WHERE c.id = ? AND c.session_id = ? AND c.scope_key = ?`).get(id, scoped.sessionId, pathKey(scoped.root));
    if (!row) throw new Error("当前会话中没有此检查点");
    const { files, strictPaths } = this.resolve(db, row.manifest_sha, row.entries);
    return { checkpoint: publicCheckpoint(row), files, strictPaths };
  }

  async get(input) {
    const scoped = await this.scope(input.cwd, input.sessionId);
    return this.withDb(scoped, (db) => this.locate(db, scoped, input.id).checkpoint);
  }

  async currentAgainst(scoped, target, keepBytes) {
    const strictPaths = [...new Set([...target.strictPaths, ...target.files.map((file) => file.path)])];
    const current = await scanWorkspace(scoped.root, { limits: this.limits, strictPaths, keepBytes });
    return { current, changes: changedFiles(current.files, target.files) };
  }

  async preview(input) {
    const scoped = await this.scope(input.cwd, input.sessionId);
    return this.withDb(scoped, async (db) => {
      const target = this.locate(db, scoped, input.id);
      const { current, changes } = await this.currentAgainst(scoped, target, "small");
      const stored = db.prepare("SELECT data FROM checkpoint_blobs WHERE sha = ?");
      const totals = { adds: 0, updates: 0, deletes: 0, addedLines: 0, removedLines: 0, unmeasuredFiles: 0 };
      const records = changes.map(({ path, before, after }) => {
        const action = !after ? "delete" : before ? "update" : "add";
        totals[`${action}s`]++;
        const bytesBefore = before?.size ?? 0;
        const bytesAfter = after?.size ?? 0;
        let stats = { lineStatus: "too-large" };
        if (bytesBefore <= LINE_STATS_BYTES && bytesAfter <= LINE_STATS_BYTES) {
          const left = before ? current.data.get(before.sha) : Buffer.alloc(0);
          const right = after ? stored.get(after.sha)?.data : Buffer.alloc(0);
          if (!left || !right || (after && digest(right) !== after.sha)) throw new Error(`检查点数据无法校验：${path}`);
          stats = exactLineDelta(left, right);
        }
        if (stats.lineStatus === "text") {
          totals.addedLines += stats.addedLines;
          totals.removedLines += stats.removedLines;
        } else {
          totals.unmeasuredFiles++;
        }
        return { path, action, bytesBefore, bytesAfter, ...stats };
      });
      return { checkpoint: target.checkpoint, revision: current.revision, changes: records, totals };
    });
  }

  async restore(input) {
    if (typeof input.revision !== "string" || !DIGEST.test(input.revision)) throw new Error("请先查看恢复预览");
    const scoped = await this.scope(input.cwd, input.sessionId);
    return this.withDb(scoped, async (db) => {
      const target = this.locate(db, scoped, input.id);
      const { current, changes } = await this.currentAgainst(scoped, target, true);
      if (current.revision !== input.revision) throw new Error("项目文件在预览后已变更，请重新查看恢复预览");
      const blob = db.prepare("SELECT data FROM checkpoint_blobs WHERE sha = ?");
      const images = changes.map(({ path, before, after }) => {
        const data = after ? blob.get(after.sha)?.data : undefined;
        if (after && (!data || digest(data) !== after.sha)) throw new Error(`检查点数据无法校验：${path}`);
        return { path, expected: before ? { sha: before.sha, mode: before.mode } : null,
          target: after ? { data: Buffer.from(data), mode: after.mode } : null };
      });
      const undo = images.length ? this.save(db, scoped, { entryId: input.undoEntryId, reason: "before_restore", label: "恢复前的工作区" }, { ...current, strictPaths: target.strictPaths }) : undefined;
      await restoreWorkspaceImages({ cwd: scoped.root, stateDir: scoped.storage, files: images, afterApply: input.afterApply });
      return { checkpointId: input.id, undoCheckpointId: undo?.id, changedFiles: images.length };
    });
  }
}

module.exports = { WorkspaceCheckpoints, checkpointPath };
