"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { BUSY_TIMEOUT_MS, beginImmediate } = require("../indexing/sqlite-busy.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");

const MEMORY_SCOPES = new Set(["global", "project"]);
const MEMORY_TIERS = new Set(["working", "episodic", "semantic"]);
const MEMORY_KINDS = new Set(["fact", "preference", "decision", "architecture", "pitfall", "entity"]);

const MAX_TITLE_LEN = 240;
const MAX_CONTENT_LEN = 8_000;
const MAX_TAGS = 24;
const MAX_TAG_LEN = 48;
const MAX_RELATION_LEN = 64;

function issue(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function canonicalProjectKey(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return "";
  if (!path.isAbsolute(cwd)) return "";
  let resolved = path.resolve(cwd);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // Keep normalized absolute path when directory does not exist yet.
  }
  return pathKey(resolved);
}

function normalizeTitle(title) {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizeTags(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，\n]/g)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().toLowerCase().replace(/\s+/g, "-").slice(0, MAX_TAG_LEN);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function clampConfidence(value, fallback = 0.85) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0.05, Math.min(1, Math.round(num * 100) / 100));
}

function normalizeScope(scope, fallback = "project") {
  if (scope === undefined || scope === null || scope === "") return fallback;
  const s = String(scope).trim().toLowerCase();
  if (!MEMORY_SCOPES.has(s)) throw issue("memory_invalid_scope", `Invalid memory scope: ${scope}`);
  return s;
}

function normalizeTier(tier, fallback = "semantic") {
  if (tier === undefined || tier === null || tier === "") return fallback;
  const t = String(tier).trim().toLowerCase();
  if (!MEMORY_TIERS.has(t)) throw issue("memory_invalid_tier", `Invalid memory tier: ${tier}`);
  return t;
}

function normalizeKind(kind, fallback = "fact") {
  if (kind === undefined || kind === null || kind === "") return fallback;
  const k = String(kind).trim().toLowerCase();
  if (!MEMORY_KINDS.has(k)) throw issue("memory_invalid_kind", `Invalid memory kind: ${kind}`);
  return k;
}

function normalizeRelation(relation) {
  const cleaned = String(relation || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_RELATION_LEN);
  if (!cleaned) throw issue("memory_invalid_relation", "Relation must be a non-empty label");
  return cleaned;
}

/**
 * Generates bilingual FTS5 search tokens:
 * - Splits Latin/digit identifiers into searchable terms
 * - Emits CJK unigrams and bigrams so Chinese substring queries match FTS5 cleanly
 */
function buildSearchTokens(...parts) {
  const text = parts.filter((p) => typeof p === "string" && p.length > 0).join(" ");
  if (!text) return "";
  const tokens = new Set();

  // Latin / alphanumeric / snake / kebab tokens
  const latinMatches = text.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{0,63}/g);
  if (latinMatches) {
    for (const token of latinMatches) {
      tokens.add(token);
      if (token.includes("_") || token.includes("-") || token.includes(".")) {
        for (const sub of token.split(/[_\-.]+/)) {
          if (sub.length >= 2) tokens.add(sub);
        }
      }
    }
  }

  // CJK runs -> unigrams + bigrams
  const cjkRuns = text.match(/[\u3400-\u9fff\uf900-\ufaff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const chars = Array.from(run);
      for (let i = 0; i < chars.length; i++) {
        tokens.add(chars[i]);
        if (i + 1 < chars.length) {
          tokens.add(chars[i] + chars[i + 1]);
        }
      }
    }
  }

  return Array.from(tokens).slice(0, 1024).join(" ");
}

/**
 * Builds a safe FTS5 MATCH expression from arbitrary user/agent queries (Chinese & English).
 * Never throws syntax errors on punctuation, quotes, or operators.
 */
function buildFtsQuery(rawQuery) {
  const q = String(rawQuery || "").trim();
  if (!q) return "";
  const terms = [];
  const seen = new Set();

  const addTerm = (term, prefix = false) => {
    const clean = term.replace(/"/g, "").trim();
    if (!clean) return;
    const key = `${clean}:${prefix ? 1 : 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(prefix ? `"${clean}"*` : `"${clean}"`);
  };

  // Latin / alphanumeric terms (prefix match for >= 2 chars)
  const latinMatches = q.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{0,47}/g);
  if (latinMatches) {
    for (const token of latinMatches.slice(0, 12)) {
      addTerm(token, token.length >= 2);
    }
  }

  // CJK terms: prefer bigrams for 2+ char runs, fall back to unigram for 1-char runs
  const cjkRuns = q.match(/[\u3400-\u9fff\uf900-\ufaff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns.slice(0, 8)) {
      const chars = Array.from(run);
      if (chars.length === 1) {
        addTerm(chars[0], false);
      } else {
        for (let i = 0; i < chars.length - 1 && i < 12; i++) {
          addTerm(chars[i] + chars[i + 1], false);
        }
      }
    }
  }

  if (!terms.length) return "";
  return terms.join(" OR ");
}

function hydrateNode(row) {
  if (!row) return null;
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || "[]");
    if (Array.isArray(parsed)) tags = parsed.filter((t) => typeof t === "string");
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    scope: row.scope,
    ...(row.cwd ? { cwd: row.cwd } : {}),
    projectKey: row.project_key || "",
    tier: row.tier,
    kind: row.kind,
    title: row.title,
    content: row.content,
    tags,
    confidence: Number(row.confidence),
    pinned: Boolean(row.pinned),
    ...(row.source_session_id ? { sourceSessionId: row.source_session_id } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastRecalledAt: Number(row.last_recalled_at || 0),
    recallCount: Number(row.recall_count || 0),
  };
}

function hydrateEdge(row) {
  if (!row) return null;
  return {
    id: row.id,
    fromId: row.source_id,
    toId: row.target_id,
    sourceId: row.source_id,
    targetId: row.target_id,
    relation: row.relation,
    weight: Number(row.weight),
    createdAt: Number(row.created_at),
  };
}

class MemoryStore {
  constructor(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw issue("memory_storage_unavailable", "Memory database path is required");
    }
    const isMemoryDb = filePath === ":memory:";
    if (!isMemoryDb && !path.isAbsolute(filePath)) {
      throw issue("memory_storage_unavailable", "Memory database path must be absolute");
    }
    this.filePath = filePath;
    if (!isMemoryDb) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
        const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
        if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) {
          throw issue("memory_storage_unavailable", "Unsafe memory database file entry");
        }
      }
    }

    this.db = new DatabaseSync(filePath);
    this.closed = false;
    try {
      this.db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`);
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw issue("memory_storage_version", `Unsupported memory schema version: ${version}`);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS memories (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL CHECK(scope IN ('global', 'project')),
          project_key TEXT NOT NULL DEFAULT '',
          cwd TEXT NOT NULL DEFAULT '',
          tier TEXT NOT NULL DEFAULT 'semantic' CHECK(tier IN ('working', 'episodic', 'semantic')),
          kind TEXT NOT NULL DEFAULT 'fact' CHECK(kind IN ('fact', 'preference', 'decision', 'architecture', 'pitfall', 'entity')),
          title TEXT NOT NULL,
          normalized_title TEXT NOT NULL,
          content TEXT NOT NULL,
          tags TEXT NOT NULL DEFAULT '[]',
          confidence REAL NOT NULL DEFAULT 0.85,
          pinned INTEGER NOT NULL DEFAULT 0,
          source_session_id TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_recalled_at INTEGER NOT NULL DEFAULT 0,
          recall_count INTEGER NOT NULL DEFAULT 0,
          search_tokens TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_dedup
          ON memories(scope, project_key, normalized_title);
        CREATE INDEX IF NOT EXISTS idx_memories_scope_project
          ON memories(scope, project_key, pinned DESC, updated_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
          title,
          content,
          tags,
          search_tokens,
          content='memories',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );

        CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts(rowid, title, content, tags, search_tokens)
          VALUES (new.rowid, new.title, new.content, new.tags, new.search_tokens);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, title, content, tags, search_tokens)
          VALUES ('delete', old.rowid, old.title, old.content, old.tags, old.search_tokens);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, title, content, tags, search_tokens)
          VALUES ('delete', old.rowid, old.title, old.content, old.tags, old.search_tokens);
          INSERT INTO memories_fts(rowid, title, content, tags, search_tokens)
          VALUES (new.rowid, new.title, new.content, new.tags, new.search_tokens);
        END;

        CREATE TABLE IF NOT EXISTS memory_edges (
          id TEXT PRIMARY KEY,
          source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
          target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
          relation TEXT NOT NULL,
          weight REAL NOT NULL DEFAULT 1.0,
          created_at INTEGER NOT NULL,
          UNIQUE(source_id, target_id, relation)
        );
        CREATE INDEX IF NOT EXISTS idx_memory_edges_source ON memory_edges(source_id);
        CREATE INDEX IF NOT EXISTS idx_memory_edges_target ON memory_edges(target_id);

        PRAGMA user_version=1;
      `);
    } catch (error) {
      this.db.close();
      this.closed = true;
      throw error;
    }
  }

  _assertOpen() {
    if (this.closed) throw issue("memory_store_closed", "Memory store is closed");
  }

  _scopeClause(scope, projectKey, alias = "m") {
    const col = (name) => (alias ? `${alias}.${name}` : name);
    const normalized = scope === "global" || scope === "project" ? scope : "all";
    if (normalized === "global") {
      return { sql: `${col("scope")} = 'global'`, params: [] };
    }
    if (normalized === "project") {
      if (!projectKey) return { sql: "1 = 0", params: [] };
      return { sql: `(${col("scope")} = 'project' AND ${col("project_key")} = ?)`, params: [projectKey] };
    }
    if (!projectKey) {
      return { sql: `${col("scope")} = 'global'`, params: [] };
    }
    return {
      sql: `(${col("scope")} = 'global' OR (${col("scope")} = 'project' AND ${col("project_key")} = ?))`,
      params: [projectKey],
    };
  }

  getById(id) {
    this._assertOpen();
    if (typeof id !== "string" || !id.trim()) return null;
    const row = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id.trim());
    return hydrateNode(row);
  }

  save(input = {}) {
    this._assertOpen();
    if (!input || typeof input !== "object") throw issue("memory_invalid_input", "Memory input must be an object");
    const rawTitle = typeof input.title === "string" ? input.title.trim() : "";
    const rawContent = typeof input.content === "string" ? input.content.trim() : "";
    if (!rawTitle || rawTitle.includes("\0")) throw issue("memory_invalid_title", "Memory title is required");
    if (!rawContent || rawContent.includes("\0")) throw issue("memory_invalid_content", "Memory content is required");

    const title = rawTitle.slice(0, MAX_TITLE_LEN);
    const content = rawContent.slice(0, MAX_CONTENT_LEN);
    const normTitle = normalizeTitle(title);
    const cwd = typeof input.cwd === "string" && path.isAbsolute(input.cwd) ? path.resolve(input.cwd) : "";
    const projectKey = canonicalProjectKey(cwd);

    // If scope is omitted, default to project when cwd is available, otherwise global.
    const defaultScope = projectKey ? "project" : "global";
    const scope = normalizeScope(input.scope, defaultScope);
    if (scope === "project" && !projectKey) {
      throw issue("memory_project_required", "A valid workspace directory is required for project-scoped memories");
    }

    const effectiveProjectKey = scope === "project" ? projectKey : "";
    const effectiveCwd = scope === "project" ? cwd : "";
    const tier = normalizeTier(input.tier, "semantic");
    const kind = normalizeKind(input.kind, "fact");
    const tags = normalizeTags(input.tags);
    const confidence = clampConfidence(input.confidence, 0.85);
    const hasExplicitPinned = typeof input.pinned === "boolean";
    const sourceSessionId = typeof input.sourceSessionId === "string" ? input.sourceSessionId.trim().slice(0, 128) : "";
    const now = Date.now();

    beginImmediate(this.db);
    let savedId;
    try {
      const existing = this.db
        .prepare("SELECT * FROM memories WHERE scope = ? AND project_key = ? AND normalized_title = ?")
        .get(scope, effectiveProjectKey, normTitle);

      if (existing) {
        savedId = existing.id;
        let existingTags = [];
        try {
          existingTags = JSON.parse(existing.tags || "[]");
        } catch {
          existingTags = [];
        }
        const mergedTags = normalizeTags([...existingTags, ...tags]);
        const pinned = hasExplicitPinned ? (input.pinned ? 1 : 0) : Number(existing.pinned);
        const mergedSession = sourceSessionId || existing.source_session_id || "";
        const searchTokens = buildSearchTokens(title, content, mergedTags.join(" "));
        this.db.prepare(`
          UPDATE memories
          SET title = ?, content = ?, tier = ?, kind = ?, tags = ?, confidence = ?, pinned = ?,
              cwd = ?, source_session_id = ?, updated_at = ?, search_tokens = ?
          WHERE id = ?
        `).run(
          title,
          content,
          tier,
          kind,
          JSON.stringify(mergedTags),
          confidence,
          pinned,
          effectiveCwd || existing.cwd,
          mergedSession,
          now,
          searchTokens,
          savedId,
        );
      } else {
        savedId = `mem_${crypto.randomBytes(8).toString("hex")}`;
        const pinned = input.pinned === true ? 1 : 0;
        const searchTokens = buildSearchTokens(title, content, tags.join(" "));
        this.db.prepare(`
          INSERT INTO memories (
            id, scope, project_key, cwd, tier, kind, title, normalized_title, content,
            tags, confidence, pinned, source_session_id, created_at, updated_at,
            last_recalled_at, recall_count, search_tokens
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
        `).run(
          savedId,
          scope,
          effectiveProjectKey,
          effectiveCwd,
          tier,
          kind,
          title,
          normTitle,
          content,
          JSON.stringify(tags),
          confidence,
          pinned,
          sourceSessionId,
          now,
          now,
          searchTokens,
        );
      }

      if (Array.isArray(input.relations)) {
        for (const rel of input.relations.slice(0, 16)) {
          if (!rel || typeof rel !== "object") continue;
          const targetId = typeof rel.targetId === "string" ? rel.targetId.trim() : "";
          if (!targetId || targetId === savedId) continue;
          const targetExists = this.db.prepare("SELECT id FROM memories WHERE id = ?").get(targetId);
          if (!targetExists) continue;
          const relation = normalizeRelation(rel.relation || "relates_to");
          const weight = clampConfidence(rel.weight, 1.0);
          this._upsertEdgeInTx(savedId, targetId, relation, weight, now);
        }
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return this.getById(savedId);
  }

  update(input = {}) {
    this._assertOpen();
    if (!input || typeof input !== "object" || typeof input.id !== "string" || !input.id.trim()) {
      throw issue("memory_invalid_id", "Memory id is required");
    }
    const id = input.id.trim();
    const existing = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id);
    if (!existing) throw issue("memory_not_found", `Memory not found: ${id}`);

    const title = input.title !== undefined ? String(input.title).trim().slice(0, MAX_TITLE_LEN) : existing.title;
    const content = input.content !== undefined ? String(input.content).trim().slice(0, MAX_CONTENT_LEN) : existing.content;
    if (!title || title.includes("\0")) throw issue("memory_invalid_title", "Memory title cannot be empty");
    if (!content || content.includes("\0")) throw issue("memory_invalid_content", "Memory content cannot be empty");

    const normTitle = normalizeTitle(title);
    const scope = input.scope !== undefined ? normalizeScope(input.scope, existing.scope) : existing.scope;
    const cwd = scope === "global"
      ? ""
      : (typeof input.cwd === "string" && path.isAbsolute(input.cwd) ? path.resolve(input.cwd) : existing.cwd);
    const projectKey = scope === "global" ? "" : (canonicalProjectKey(cwd) || existing.project_key);
    if (scope === "project" && !projectKey) {
      throw issue("memory_project_required", "Project scope requires a valid workspace directory");
    }

    const tier = input.tier !== undefined ? normalizeTier(input.tier, existing.tier) : existing.tier;
    const kind = input.kind !== undefined ? normalizeKind(input.kind, existing.kind) : existing.kind;
    let existingTags = [];
    try {
      existingTags = JSON.parse(existing.tags || "[]");
    } catch {
      existingTags = [];
    }
    const tags = input.tags !== undefined ? normalizeTags(input.tags) : existingTags;
    const confidence = input.confidence !== undefined ? clampConfidence(input.confidence, existing.confidence) : Number(existing.confidence);
    const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : Number(existing.pinned);
    const now = Date.now();
    const searchTokens = buildSearchTokens(title, content, tags.join(" "));

    beginImmediate(this.db);
    try {
      // Check uniqueness collision if title or scope changed
      const conflict = this.db
        .prepare("SELECT id FROM memories WHERE scope = ? AND project_key = ? AND normalized_title = ? AND id != ?")
        .get(scope, projectKey, normTitle, id);
      if (conflict) {
        throw issue("memory_duplicate_title", "Another memory with the same title already exists in this scope");
      }

      this.db.prepare(`
        UPDATE memories
        SET scope = ?, project_key = ?, cwd = ?, tier = ?, kind = ?, title = ?, normalized_title = ?,
            content = ?, tags = ?, confidence = ?, pinned = ?, updated_at = ?, search_tokens = ?
        WHERE id = ?
      `).run(
        scope,
        projectKey,
        cwd,
        tier,
        kind,
        title,
        normTitle,
        content,
        JSON.stringify(tags),
        confidence,
        pinned,
        now,
        searchTokens,
        id,
      );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return this.getById(id);
  }

  remove(id) {
    this._assertOpen();
    const targetId = typeof id === "string" ? id.trim() : (id && typeof id.id === "string" ? id.id.trim() : "");
    if (!targetId) return { ok: false };
    beginImmediate(this.db);
    let changes = 0;
    try {
      const result = this.db.prepare("DELETE FROM memories WHERE id = ?").run(targetId);
      changes = Number(result.changes || 0);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { ok: changes > 0 };
  }

  _upsertEdgeInTx(sourceId, targetId, relation, weight, now) {
    const existing = this.db
      .prepare("SELECT * FROM memory_edges WHERE source_id = ? AND target_id = ? AND relation = ?")
      .get(sourceId, targetId, relation);
    if (existing) {
      this.db.prepare("UPDATE memory_edges SET weight = ? WHERE id = ?").run(weight, existing.id);
      return existing.id;
    }
    const id = `edge_${crypto.randomBytes(8).toString("hex")}`;
    this.db.prepare(`
      INSERT INTO memory_edges (id, source_id, target_id, relation, weight, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, sourceId, targetId, relation, weight, now);
    return id;
  }

  link(input = {}) {
    this._assertOpen();
    const fromId = String(input.fromId || input.sourceId || "").trim();
    const toId = String(input.toId || input.targetId || "").trim();
    if (!fromId || !toId) throw issue("memory_invalid_edge", "Both fromId and toId are required");
    if (fromId === toId) throw issue("memory_self_edge", "Cannot link a memory to itself");
    const relation = normalizeRelation(input.relation || "relates_to");
    const weight = clampConfidence(input.weight, 1.0);

    const src = this.db.prepare("SELECT id FROM memories WHERE id = ?").get(fromId);
    const dst = this.db.prepare("SELECT id FROM memories WHERE id = ?").get(toId);
    if (!src || !dst) throw issue("memory_not_found", "Source or target memory does not exist");

    const now = Date.now();
    beginImmediate(this.db);
    let edgeId;
    try {
      edgeId = this._upsertEdgeInTx(fromId, toId, relation, weight, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    const row = this.db.prepare("SELECT * FROM memory_edges WHERE id = ?").get(edgeId);
    return hydrateEdge(row);
  }

  unlink(edgeId) {
    this._assertOpen();
    if (typeof edgeId !== "string" || !edgeId.trim()) return { ok: false };
    beginImmediate(this.db);
    let changes = 0;
    try {
      const result = this.db.prepare("DELETE FROM memory_edges WHERE id = ?").run(edgeId.trim());
      changes = Number(result.changes || 0);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { ok: changes > 0 };
  }

  listEdgesForIds(ids) {
    this._assertOpen();
    const list = Array.from(new Set((ids || []).filter((id) => typeof id === "string" && id.trim())));
    if (!list.length) return [];
    const placeholders = list.map(() => "?").join(",");
    const rows = this.db
      .prepare(`
        SELECT * FROM memory_edges
        WHERE source_id IN (${placeholders}) AND target_id IN (${placeholders})
        ORDER BY weight DESC, created_at DESC
      `)
      .all(...list, ...list);
    return rows.map(hydrateEdge);
  }

  getRelated(seedIds, options = {}) {
    this._assertOpen();
    const seeds = Array.from(new Set((seedIds || []).filter((id) => typeof id === "string" && id.trim())));
    if (!seeds.length) return { nodes: [], edges: [] };

    const projectKey = canonicalProjectKey(options.cwd);
    const scope = options.scope || "all";
    const limit = Math.max(1, Math.min(50, Number.isInteger(options.limit) ? options.limit : 16));
    const scopeFilter = this._scopeClause(scope, projectKey, "m");
    const placeholders = seeds.map(() => "?").join(",");

    const edgeRows = this.db
      .prepare(`
        SELECT * FROM memory_edges
        WHERE source_id IN (${placeholders}) OR target_id IN (${placeholders})
        ORDER BY weight DESC, created_at DESC
      `)
      .all(...seeds, ...seeds);

    if (!edgeRows.length) return { nodes: [], edges: [] };

    const seedSet = new Set(seeds);
    const neighborWeight = new Map();
    const neighborEdges = new Map();
    for (const row of edgeRows) {
      const neighborId = seedSet.has(row.source_id) ? row.target_id : row.source_id;
      if (seedSet.has(neighborId)) continue;
      const prev = neighborWeight.get(neighborId) || 0;
      if (row.weight > prev) neighborWeight.set(neighborId, row.weight);
      if (!neighborEdges.has(neighborId)) neighborEdges.set(neighborId, []);
      neighborEdges.get(neighborId).push(hydrateEdge(row));
    }

    const neighborIds = Array.from(neighborWeight.keys());
    if (!neighborIds.length) {
      return {
        nodes: [],
        edges: edgeRows.map(hydrateEdge),
      };
    }

    const nPlaceholders = neighborIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(`
        SELECT m.* FROM memories m
        WHERE m.id IN (${nPlaceholders}) AND ${scopeFilter.sql}
      `)
      .all(...neighborIds, ...scopeFilter.params);

    const nodes = rows
      .map((row) => {
        const node = hydrateNode(row);
        return {
          ...node,
          graphWeight: neighborWeight.get(node.id) || 1.0,
          viaEdges: neighborEdges.get(node.id) || [],
        };
      })
      .sort((a, b) => (b.graphWeight - a.graphWeight) || (b.confidence - a.confidence) || (b.updatedAt - a.updatedAt))
      .slice(0, limit);

    const visibleIds = new Set([...seeds, ...nodes.map((n) => n.id)]);
    const visibleEdges = edgeRows
      .filter((row) => visibleIds.has(row.source_id) && visibleIds.has(row.target_id))
      .map(hydrateEdge);

    return { nodes, edges: visibleEdges };
  }

  recordRecall(ids) {
    this._assertOpen();
    const list = Array.from(new Set((ids || []).filter((id) => typeof id === "string" && id.trim())));
    if (!list.length) return;
    const now = Date.now();
    beginImmediate(this.db);
    try {
      const stmt = this.db.prepare("UPDATE memories SET last_recalled_at = ?, recall_count = recall_count + 1 WHERE id = ?");
      for (const id of list) stmt.run(now, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  search(input = {}) {
    this._assertOpen();
    const query = typeof input.query === "string" ? input.query.trim() : "";
    const scope = input.scope || "all";
    const projectKey = canonicalProjectKey(input.cwd);
    const limit = Math.max(1, Math.min(100, Number.isInteger(input.limit) ? input.limit : 20));
    const kind = input.kind && MEMORY_KINDS.has(input.kind) ? input.kind : "";
    const tier = input.tier && MEMORY_TIERS.has(input.tier) ? input.tier : "";
    const includeRelated = input.includeRelated !== false;
    const trackRecall = input.trackRecall === true;

    const scopeFilter = this._scopeClause(scope, projectKey, "m");
    const extraClauses = [scopeFilter.sql];
    const extraParams = [...scopeFilter.params];
    if (kind) {
      extraClauses.push("m.kind = ?");
      extraParams.push(kind);
    }
    if (tier) {
      extraClauses.push("m.tier = ?");
      extraParams.push(tier);
    }

    let directRows = [];
    if (query) {
      const ftsExpr = buildFtsQuery(query);
      if (ftsExpr) {
        try {
          directRows = this.db.prepare(`
            SELECT m.*, bm25(memories_fts, 4.0, 2.0, 2.5, 1.0) AS fts_rank
            FROM memories_fts
            JOIN memories m ON m.rowid = memories_fts.rowid
            WHERE memories_fts MATCH ? AND ${extraClauses.join(" AND ")}
            ORDER BY m.pinned DESC, fts_rank ASC, m.confidence DESC, m.updated_at DESC
            LIMIT ?
          `).all(ftsExpr, ...extraParams, limit);
        } catch {
          directRows = [];
        }
      }

      // Fallback LIKE scan for punctuation/symbol-heavy queries that FTS5 skips
      if (!directRows.length) {
        const likePattern = `%${query.toLowerCase()}%`;
        directRows = this.db.prepare(`
          SELECT m.*, 0.0 AS fts_rank
          FROM memories m
          WHERE (LOWER(m.title) LIKE ? OR LOWER(m.content) LIKE ? OR LOWER(m.tags) LIKE ?)
            AND ${extraClauses.join(" AND ")}
          ORDER BY m.pinned DESC, m.confidence DESC, m.updated_at DESC
          LIMIT ?
        `).all(likePattern, likePattern, likePattern, ...extraParams, limit);
      }
    } else {
      directRows = this.db.prepare(`
        SELECT m.*, 0.0 AS fts_rank
        FROM memories m
        WHERE ${extraClauses.join(" AND ")}
        ORDER BY m.pinned DESC, m.confidence DESC, m.updated_at DESC
        LIMIT ?
      `).all(...extraParams, limit);
    }

    const directNodes = directRows.map((row) => ({
      ...hydrateNode(row),
      ftsRank: typeof row.fts_rank === "number" ? row.fts_rank : 0,
      matchedVia: query ? "fts" : "browse",
    }));

    let combined = directNodes;
    if (includeRelated && query && directNodes.length > 0 && directNodes.length < limit) {
      const related = this.getRelated(
        directNodes.slice(0, 6).map((n) => n.id),
        { cwd: input.cwd, scope, limit: limit - directNodes.length },
      );
      const seen = new Set(directNodes.map((n) => n.id));
      for (const relNode of related.nodes) {
        if (seen.has(relNode.id)) continue;
        if (kind && relNode.kind !== kind) continue;
        if (tier && relNode.tier !== tier) continue;
        seen.add(relNode.id);
        combined.push({ ...relNode, matchedVia: "graph" });
        if (combined.length >= limit) break;
      }
    }

    if (trackRecall && combined.length > 0) {
      try {
        this.recordRecall(combined.map((n) => n.id));
      } catch {
        // Recall telemetry never breaks search results.
      }
    }

    return combined;
  }

  stats(options = {}) {
    this._assertOpen();
    const projectKey = canonicalProjectKey(options.cwd);
    const globalRow = this.db.prepare("SELECT COUNT(*) AS count, SUM(pinned) AS pinned FROM memories WHERE scope = 'global'").get();
    const projectRow = projectKey
      ? this.db.prepare("SELECT COUNT(*) AS count, SUM(pinned) AS pinned FROM memories WHERE scope = 'project' AND project_key = ?").get(projectKey)
      : { count: 0, pinned: 0 };

    const sourceFilter = this._scopeClause("all", projectKey, "s");
    const targetFilter = this._scopeClause("all", projectKey, "t");
    const edgeRow = this.db.prepare(`
      SELECT COUNT(*) AS count FROM memory_edges e
      JOIN memories s ON s.id = e.source_id
      JOIN memories t ON t.id = e.target_id
      WHERE ${sourceFilter.sql} AND ${targetFilter.sql}
    `).get(...sourceFilter.params, ...targetFilter.params);

    const globalCount = Number(globalRow?.count || 0);
    const projectCount = Number(projectRow?.count || 0);
    const pinnedCount = Number(globalRow?.pinned || 0) + Number(projectRow?.pinned || 0);
    return {
      total: globalCount + projectCount,
      globalCount,
      projectCount,
      edgeCount: Number(edgeRow?.count || 0),
      pinnedCount,
    };
  }

  list(input = {}) {
    this._assertOpen();
    const nodes = this.search({
      query: input.query || "",
      scope: input.scope || "all",
      kind: input.kind || "",
      tier: input.tier || "",
      cwd: input.cwd,
      limit: Number.isInteger(input.limit) ? input.limit : 100,
      includeRelated: Boolean(input.query),
      trackRecall: false,
    });
    const edges = this.listEdgesForIds(nodes.map((n) => n.id));
    const stats = this.stats({ cwd: input.cwd });
    return { nodes, edges, stats };
  }

  forget(input = {}) {
    this._assertOpen();
    if (typeof input.id === "string" && input.id.trim()) {
      const removed = this.remove(input.id.trim());
      return { ok: removed.ok, removedIds: removed.ok ? [input.id.trim()] : [] };
    }
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) return { ok: false, removedIds: [] };
    const matches = this.search({
      query,
      cwd: input.cwd,
      scope: input.scope || "all",
      limit: Math.max(1, Math.min(5, Number.isInteger(input.limit) ? input.limit : 1)),
      includeRelated: false,
    });
    const removedIds = [];
    for (const node of matches) {
      if (this.remove(node.id).ok) removedIds.push(node.id);
    }
    return { ok: removedIds.length > 0, removedIds };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

module.exports = {
  MemoryStore,
  MEMORY_SCOPES,
  MEMORY_TIERS,
  MEMORY_KINDS,
  canonicalProjectKey,
  normalizeTitle,
  normalizeTags,
  buildSearchTokens,
  buildFtsQuery,
};
