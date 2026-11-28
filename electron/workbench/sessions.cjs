"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { comparablePath, isPathInside, pathsEqual } = require("../runtime-utils.cjs");

const SESSION_FILE = /\.jsonl$/i;
const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;

function validSessionId(id) {
  return typeof id === "string" && SESSION_ID.test(id);
}

function safeAbsolutePath(filePath) {
  return typeof filePath === "string" && filePath.length <= 32_768 && !filePath.includes("\0") && path.isAbsolute(filePath);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textParts(content) {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text);
}

function concise(text, maxLength = 120) {
  return text.slice(0, maxLength * 4).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

// Pi's framing is LF only. U+2028 and U+2029 can be literal inside JSON
// strings, so readline's broader line separators change stored content.
async function* readRecords(filePath) {
  let remainder = "";
  for await (const chunk of fs.createReadStream(filePath, { encoding: "utf8" })) {
    remainder += chunk;
    let start = 0;
    let end;
    while ((end = remainder.indexOf("\n", start)) !== -1) {
      const line = remainder.slice(start, end);
      start = end + 1;
      if (line.trim()) yield parseRecord(line);
    }
    if (start > 0) remainder = remainder.slice(start);
  }
  if (remainder.trim()) yield parseRecord(remainder);
}

function parseRecord(line) {
  try {
    return JSON.parse(line.replace(/^\ufeff/, ""));
  } catch {
    // Appending sessions can expose an incomplete final line between polls.
    return undefined;
  }
}

function headerIsValid(header) {
  return isRecord(header) && header.type === "session" && validSessionId(header.id);
}

function matchesEntry(entry, query) {
  if (entry.type === "message") {
    if (entry.message?.excludeFromContext) return false;
    if (entry.message?.role === "bashExecution") {
      return [entry.message.command, entry.message.output].some((value) => typeof value === "string" && value.toLowerCase().includes(query));
    }
    return textParts(entry.message?.content).some((value) => value.toLowerCase().includes(query));
  }
  if (entry.type === "custom_message" && entry.display !== false) {
    return textParts(entry.content).some((value) => value.toLowerCase().includes(query));
  }
  if (entry.type === "compaction" || entry.type === "branch_summary") {
    return typeof entry.summary === "string" && entry.summary.toLowerCase().includes(query);
  }
  return false;
}

class SessionCatalog {
  constructor({ getRoots, store, loadPi = () => import("@earendil-works/pi-coding-agent") }) {
    this.getRoots = getRoots;
    this.store = store;
    this.loadPi = loadPi;
    this.cache = new Map();
  }

  async canonicalRoots() {
    const roots = [];
    for (const root of this.getRoots()) {
      if (!safeAbsolutePath(root)) continue;
      try {
        const canonical = await fsp.realpath(root);
        if (!roots.some((known) => pathsEqual(known.path, canonical)) && (await fsp.stat(canonical)).isDirectory()) {
          roots.push({ configured: path.resolve(root), path: canonical });
        }
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR" && error.code !== "EACCES") throw error;
      }
    }
    return roots;
  }

  async canonicalFile(candidate, roots = undefined) {
    if (!safeAbsolutePath(candidate) || !SESSION_FILE.test(candidate)) throw new Error("会话路径无效");
    roots ??= await this.canonicalRoots();
    if (!roots.some((root) => isPathInside(root.configured, candidate) || isPathInside(root.path, candidate))) {
      throw new Error("会话路径超出 Pi 会话目录");
    }
    let file;
    try {
      file = await fsp.realpath(candidate);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new Error("会话文件不存在");
      throw error;
    }
    if (!SESSION_FILE.test(file) || !roots.some((root) => isPathInside(root.path, file))) {
      throw new Error("会话路径超出 Pi 会话目录");
    }
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error("会话文件无效");
    return { file, stat };
  }

  async inspect(candidate, query = "", roots = undefined) {
    const { file, stat } = await this.canonicalFile(candidate, roots);
    const cached = this.cache.get(file);
    if (!query && cached?.size === stat.size && cached?.mtime === stat.mtimeMs) return cached;

    let header;
    let firstUser = "";
    let nativeTitle;
    let match = false;
    for await (const entry of readRecords(file)) {
      if (!header) {
        if (!headerIsValid(entry)) throw new Error("会话缺少有效的 Pi 会话头");
        header = entry;
        continue;
      }
      if (!isRecord(entry)) continue;
      if (entry.type === "session") throw new Error("会话包含重复的 Pi 会话头");
      if (!firstUser && entry.type === "message" && entry.message?.role === "user") {
        firstUser = concise(textParts(entry.message.content)[0] ?? "");
      }
      if (entry.type === "session_info" && typeof entry.name === "string") nativeTitle = concise(entry.name);
      if (query && !match) match = matchesEntry(entry, query);
    }
    if (!header) throw new Error("会话缺少有效的 Pi 会话头");
    const explicitTitle = nativeTitle || (typeof header.name === "string" ? concise(header.name) : "");
    const session = {
      id: header.id,
      path: file,
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      title: explicitTitle || firstUser || path.basename(file, ".jsonl"),
      createdAt: Number.isFinite(Date.parse(header.timestamp)) ? Date.parse(header.timestamp) : stat.birthtimeMs,
      updatedAt: stat.mtimeMs,
    };
    const parentPath = safeAbsolutePath(header.parentSession) ? path.resolve(header.parentSession) : undefined;
    const data = { session, parentPath, explicitTitle };
    this.cache.set(file, { ...data, size: stat.size, mtime: stat.mtimeMs });
    return { ...data, match };
  }

  async files(roots) {
    const files = new Set();
    const visited = new Set();
    const pending = roots.map((root) => root.path);
    while (pending.length) {
      const directory = pending.pop();
      const normalized = comparablePath(directory);
      if (visited.has(normalized)) continue;
      visited.add(normalized);
      let entries;
      try {
        entries = await fsp.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES") continue;
        throw error;
      }
      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(file);
        else if (entry.isFile() && SESSION_FILE.test(entry.name)) files.add(file);
      }
    }
    return [...files];
  }

  async details(candidate) {
    const inspected = await this.inspect(candidate);
    return this.decorate(inspected.session, this.store.session(inspected.session.id), inspected.parentPath);
  }

  decorate(session, meta, parentPath, parentInfo = undefined) {
    const parentSessionId = meta.parentSessionId || parentInfo || this.cache.get(parentPath)?.session.id;
    return {
      ...session,
      ...meta,
      title: meta.title || session.title,
      ...(parentSessionId ? { parentSessionId } : {}),
    };
  }

  async list(options = {}, { referenceTitles = false } = {}) {
    const query = !referenceTitles && typeof options?.query === "string" ? options.query.trim().slice(0, 300).toLowerCase() : "";
    const roots = await this.canonicalRoots();
    const files = await this.files(roots);
    const inspected = [];
    // Bound concurrent reads and preserve complete metadata for every actual
    // Pi session, including older ones outside the first page.
    for (let start = 0; start < files.length; start += 8) {
      const results = await Promise.allSettled(files.slice(start, start + 8).map((file) => this.inspect(file, query, roots)));
      for (const result of results) if (result.status === "fulfilled") inspected.push(result.value);
    }
    const sessionIds = new Map(inspected.map((item) => [comparablePath(item.session.path), item.session.id]));
    const meta = this.store.sessions();
    return inspected
      .map((item) => {
        const metadata = meta.get(item.session.id) ?? { pinned: false, archived: false };
        const view = this.decorate(item.session, metadata, item.parentPath, sessionIds.get(comparablePath(item.parentPath)));
        if (referenceTitles) view.title = metadata.title || item.explicitTitle || item.session.id;
        return { match: item.match, view };
      })
      .filter(({ view, match }) => (options?.includeArchived || !view.archived)
        && (!query || match || view.title.toLowerCase().includes(query) || view.cwd.toLowerCase().includes(query)))
      .map(({ view }) => view)
      .sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  }

  async find(id) {
    if (!validSessionId(id)) throw new Error("会话 ID 无效");
    const matches = (await this.list({ includeArchived: true })).filter((session) => session.id === id);
    if (matches.length !== 1) throw new Error(matches.length ? "发现重复的会话 ID" : "会话不存在");
    return matches[0];
  }

  async readFork(source, entryId, { latest = false } = {}) {
    if (!latest && entryId !== null && (typeof entryId !== "string" || !entryId || entryId.length > 160)) throw new Error("会话节点 ID 无效");
    const { file } = await this.canonicalFile(source.path);
    const pi = await this.loadPi();
    const entries = pi.parseSessionEntries(await fsp.readFile(file, "utf8"));
    const header = entries.shift();
    if (!headerIsValid(header) || header.id !== source.id) throw new Error("源会话已变更");
    if ((header.version ?? 1) > pi.CURRENT_SESSION_VERSION) throw new Error("源会话格式需要更新版本的 Pi");
    if (!entries.every((entry) => isRecord(entry) && entry.type !== "session")) throw new Error("源会话含无效条目");
    // Migrate an in-memory copy only. SessionManager.open would rewrite a
    // legacy source file as part of opening it.
    pi.migrateSessionEntries([header, ...entries]);
    const lastEntryId = entries.at(-1)?.id ?? null;
    const selected = latest ? lastEntryId : entryId;
    const branch = selected === null ? [] : branchAt(entries, selected);
    return { branch, sourcePath: file, lastEntryId };
  }

  async writeFork(source, entryId, saved, worktree = undefined, { archived = false, id } = {}) {
    const cwd = worktree?.cwd ?? source.cwd;
    if (!safeAbsolutePath(cwd) || !(await fsp.stat(cwd)).isDirectory()) throw new Error("会话工作目录不存在");
    const pi = await this.loadPi();
    const currentRoot = path.dirname(saved.sourcePath);
    const manager = pi.SessionManager.create(cwd, currentRoot, { parentSession: saved.sourcePath, id });
    return this.publishNativeSession(manager, currentRoot, saved.branch, (id) =>
      this.store.addFork(id, { parentSessionId: source.id, forkEntryId: entryId, workspaceId: worktree?.workspaceId, archived }));
  }

  async writeManagedSession(worktree, { id, title }) {
    if (!safeAbsolutePath(worktree.cwd) || !(await fsp.stat(worktree.cwd)).isDirectory()) throw new Error("工作树会话目录不存在");
    const configured = this.getRoots().find(safeAbsolutePath);
    if (!configured) throw new Error("Pi 会话目录不可用");
    await fsp.mkdir(configured, { recursive: true });
    const base = await fsp.realpath(configured);
    const currentRoot = path.join(base, "beichen-worktrees");
    await fsp.mkdir(currentRoot, { recursive: true });
    if (!pathsEqual(await fsp.realpath(currentRoot), currentRoot)) throw new Error("受控会话目录不能使用目录联接");
    const pi = await this.loadPi();
    const manager = pi.SessionManager.create(worktree.cwd, currentRoot, { id });
    return this.publishNativeSession(manager, currentRoot, [], (sessionId) =>
      this.store.addManagedSession(sessionId, { workspaceId: worktree.workspaceId, title }));
  }

  async publishNativeSession(manager, currentRoot, entries, register) {
    const sessionFile = manager.getSessionFile();
    const header = manager.getHeader();
    if (!sessionFile || !headerIsValid(header) || !isPathInside(currentRoot, sessionFile)) throw new Error("Pi 无法创建会话");
    // Publish a complete native JSONL file through an exclusive sibling link.
    const temporary = path.join(currentRoot, `.beichen-session-${randomUUID()}.tmp`);
    let temporaryCreated = false;
    let destinationCreated = false;
    try {
      const handle = await fsp.open(temporary, "wx", 0o600);
      temporaryCreated = true;
      try {
        for (const entry of [header, ...entries]) await handle.writeFile(`${JSON.stringify(entry)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Linking is exclusive: an existing session is never replaced on any
      // platform. Both paths are siblings on the same local volume.
      await fsp.link(temporary, sessionFile);
      destinationCreated = true;
      register(header.id);
      return { id: header.id, path: sessionFile };
    } catch (error) {
      if (destinationCreated) await fsp.unlink(sessionFile).catch((cleanup) => { error.cleanupError = cleanup; });
      throw error;
    } finally {
      if (temporaryCreated) await fsp.unlink(temporary).catch(() => undefined);
    }
  }
}

function branchAt(entries, entryId) {
  const byId = new Map();
  for (const entry of entries) {
    if (typeof entry.id !== "string" || !entry.id || byId.has(entry.id)) throw new Error("源会话节点结构无效");
    byId.set(entry.id, entry);
  }
  const branch = [];
  const visited = new Set();
  let id = entryId;
  while (id !== null) {
    const entry = byId.get(id);
    if (!entry || visited.has(id)) throw new Error("找不到完整的会话分支路径");
    visited.add(id);
    branch.push(entry);
    id = entry.parentId;
  }
  return branch.reverse();
}

function summarizeNode(entry, activePath) {
  let role = entry.type;
  let text = "";
  let messageTimestamp;
  if (entry.type === "message") {
    role = entry.message?.role || "message";
    text = textParts(entry.message?.content)[0] || entry.message?.command || entry.message?.toolName || "";
    if (typeof entry.message?.timestamp === "number") messageTimestamp = entry.message.timestamp;
  } else if (entry.type === "custom_message") {
    text = textParts(entry.content)[0] || entry.customType || "";
  } else if (entry.type === "compaction" || entry.type === "branch_summary") {
    text = entry.summary || "";
  } else if (entry.type === "model_change") {
    text = `${entry.provider}/${entry.modelId}`;
  } else if (entry.type === "thinking_level_change") {
    text = entry.thinkingLevel || "";
  } else if (entry.type === "session_info") {
    text = entry.name || "";
  } else if (entry.type === "label") {
    text = entry.label || "";
  }
  return { id: entry.id, parentId: entry.parentId ?? null, timestamp: entry.timestamp, role, text: concise(String(text), 320), messageTimestamp, active: activePath.has(entry.id) };
}

function sessionNodes(state, timeline) {
  const entries = Array.isArray(timeline?.entries) ? timeline.entries.filter((entry) => typeof entry?.id === "string") : [];
  const leafId = typeof timeline?.leafId === "string" ? timeline.leafId : null;
  let activePath = new Set();
  if (leafId !== null) activePath = new Set(branchAt(entries, leafId).map((entry) => entry.id));
  return { sessionId: state.sessionId, leafId, nodes: entries.map((entry) => summarizeNode(entry, activePath)) };
}

module.exports = { SessionCatalog, sessionNodes, validSessionId, safeAbsolutePath, readRecords, textParts };
