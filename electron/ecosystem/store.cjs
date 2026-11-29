"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { ImportError } = require("./source-files.cjs");
const { TOOL_NAME } = require("./server-config.cjs");

const ITEM_ID = /^[a-f0-9]{64}$/;
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

function requireId(id) {
  if (typeof id !== "string" || !ITEM_ID.test(id)) throw new ImportError("invalid_item");
  return id;
}

function publicRow(row) {
  if (!row) return undefined;
  return {
    ...JSON.parse(row.preview),
    revision: row.revision,
    importedAt: row.imported_at,
    ...(row.kind === "mcp" ? { enabled: Boolean(row.enabled), environmentGrants: JSON.parse(row.environment_grants) } : {}),
  };
}

class EcosystemStore {
  constructor(databasePath, vault) {
    if (!path.isAbsolute(databasePath) || typeof vault?.seal !== "function" || typeof vault?.open !== "function") {
      throw new ImportError("secure_storage_required");
    }
    for (const file of [databasePath, databasePath + "-wal", databasePath + "-shm"]) {
      const existing = fs.lstatSync(file, { throwIfNoEntry: false });
      if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) {
        throw new ImportError("invalid_database_location");
      }
    }
    this.vault = vault;
    this.db = new DatabaseSync(databasePath);
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS ecosystem_items (" +
        "id TEXT PRIMARY KEY, kind TEXT NOT NULL, preview TEXT NOT NULL, body BLOB NOT NULL, " +
        "revision INTEGER NOT NULL, imported_at TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, " +
        "environment_grants TEXT NOT NULL DEFAULT '[]'); " +
        "CREATE TABLE IF NOT EXISTS ecosystem_tool_grants (" +
        "server_id TEXT NOT NULL REFERENCES ecosystem_items(id) ON DELETE CASCADE, name TEXT NOT NULL, " +
        "fingerprint TEXT, PRIMARY KEY (server_id, name));",
      );
      if (!this.db.prepare("PRAGMA table_info(ecosystem_tool_grants)").all().some((column) => column.name === "fingerprint")) {
        this.db.exec("ALTER TABLE ecosystem_tool_grants ADD COLUMN fingerprint TEXT");
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  list() {
    return this.db.prepare("SELECT id, kind, preview, revision, imported_at, enabled, environment_grants FROM ecosystem_items ORDER BY id")
      .all().map(publicRow);
  }

  row(id) {
    return this.db.prepare("SELECT * FROM ecosystem_items WHERE id=?").get(requireId(id));
  }

  openBody(row) {
    try {
      return JSON.parse(this.vault.open(Buffer.from(row.body)));
    } catch {
      throw new ImportError("secure_storage_unavailable");
    }
  }

  sealBody(text) {
    try {
      const buffer = this.vault.seal(text);
      if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Missing sealed data");
      return buffer;
    } catch {
      throw new ImportError("secure_storage_unavailable");
    }
  }

  transaction(run) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  save(candidates) {
    let total = 0;
    const records = candidates.map(({ item, payload }) => {
      const body = JSON.stringify(payload);
      total += Buffer.byteLength(body);
      if (total > MAX_IMPORT_BYTES) throw new ImportError("selection_too_large");
      return { id: requireId(item.id), kind: item.kind, preview: JSON.stringify(item), body };
    });
    const now = new Date().toISOString();

    return this.transaction(() => {
      const save = this.db.prepare(
        "INSERT INTO ecosystem_items(id,kind,preview,body,revision,imported_at) VALUES (?,?,?,?,1,?) " +
        "ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, preview=excluded.preview, body=excluded.body, " +
        "revision=ecosystem_items.revision+1, imported_at=excluded.imported_at, enabled=0, environment_grants='[]'",
      );
      const clear = this.db.prepare("DELETE FROM ecosystem_tool_grants WHERE server_id=?");
      return records.map(({ id, kind, preview, body }) => {
        const row = this.row(id);
        if (row && row.preview === preview && JSON.stringify(this.openBody(row)) === body) return publicRow(row);
        save.run(id, kind, preview, this.sealBody(body), now);
        clear.run(id);
        return publicRow(this.row(id));
      });
    });
  }

  // r4-plugins: a plugin MCP server leaves the catalog when its plugin is disabled, unapproved or removed.
  remove(id) {
    return this.db.prepare("DELETE FROM ecosystem_items WHERE id=?").run(requireId(id)).changes > 0;
  }

  // r4-plugins: a plugin MCP server leaves the catalog when its plugin is disabled, unapproved or removed.
  remove(id) {
    return this.db.prepare("DELETE FROM ecosystem_items WHERE id=?").run(requireId(id)).changes > 0;
  }

  // Host-side consumers alone can open a sealed body.
  readItem(id, kind) {
    const row = this.row(id);
    if (!row || row.kind !== kind) throw new ImportError("unknown_item");
    return { item: publicRow(row), payload: this.openBody(row) };
  }

  item(id) {
    const row = this.db.prepare("SELECT id, kind, preview, revision, imported_at, enabled, environment_grants FROM ecosystem_items WHERE id=?")
      .get(requireId(id));
    return publicRow(row);
  }

  toolGrants(id) {
    return new Map(this.db.prepare("SELECT name, fingerprint FROM ecosystem_tool_grants WHERE server_id=? ORDER BY name").all(requireId(id))
      .map((row) => [row.name, row.fingerprint]));
  }

  server(id) {
    const { item, payload } = this.readItem(id, "mcp");
    return { item, config: payload, toolGrants: this.toolGrants(id) };
  }

  setServerEnabled(id, { revision, enabled, environmentGrants = [] }) {
    if (!Number.isSafeInteger(revision) || typeof enabled !== "boolean" || !Array.isArray(environmentGrants) ||
        environmentGrants.length > 64 || new Set(environmentGrants).size !== environmentGrants.length) {
      throw new ImportError("invalid_authorization");
    }
    return this.transaction(() => {
      const { item, payload } = this.readItem(id, "mcp");
      if (revision !== item.revision) throw new ImportError("stale_server");
      if (environmentGrants.some((name) => !payload.authEnvironment.includes(name))) {
        throw new ImportError("invalid_authorization");
      }
      const grants = enabled ? [...environmentGrants].sort() : [];
      if (enabled !== item.enabled || JSON.stringify(grants) !== JSON.stringify(item.environmentGrants)) {
        this.db.prepare("UPDATE ecosystem_items SET enabled=?,environment_grants=?,revision=revision+1 WHERE id=?")
          .run(Number(enabled), JSON.stringify(grants), id);
        this.db.prepare("DELETE FROM ecosystem_tool_grants WHERE server_id=?").run(id);
      }
      return publicRow(this.row(id));
    });
  }

  setToolEnabled(id, { revision, name, enabled, fingerprint }) {
    if (!Number.isSafeInteger(revision) || typeof name !== "string" || !TOOL_NAME.test(name) || typeof enabled !== "boolean" ||
        (enabled && (typeof fingerprint !== "string" || !ITEM_ID.test(fingerprint)))) {
      throw new ImportError("invalid_authorization");
    }
    return this.transaction(() => {
      const { item, payload } = this.readItem(id, "mcp");
      if (revision !== item.revision) throw new ImportError("stale_server");
      if (!item.enabled) throw new ImportError("server_disabled");
      if (enabled && (payload.toolPolicy.deny.includes(name) ||
         (payload.toolPolicy.allow !== null && !payload.toolPolicy.allow.includes(name)))) {
        throw new ImportError("tool_excluded");
      }
      if (enabled) {
        this.db.prepare("INSERT INTO ecosystem_tool_grants(server_id,name,fingerprint) VALUES (?,?,?) " +
          "ON CONFLICT(server_id,name) DO UPDATE SET fingerprint=excluded.fingerprint").run(id, name, fingerprint);
      } else {
        this.db.prepare("DELETE FROM ecosystem_tool_grants WHERE server_id=? AND name=?").run(id, name);
      }
    });
  }
}

module.exports = { EcosystemStore, requireId };
