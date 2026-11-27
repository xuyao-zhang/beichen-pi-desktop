"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { authorizeScope } = require("../artifacts/store.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { accessHeader, normalizePolicy, object, textEvidence } = require("./policy.cjs");

const DATABASE = "web-tools-settings.sqlite";
const REF = /^[a-z0-9][a-z0-9._-]{0,95}$/i;
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS web_policies (project TEXT PRIMARY KEY, revision INTEGER NOT NULL, policy TEXT NOT NULL) STRICT;",
  "CREATE TABLE IF NOT EXISTS web_credentials (project TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL,",
  "origin TEXT NOT NULL, sealed BLOB NOT NULL, PRIMARY KEY (project, id)) STRICT;",
].join(" ");

function projectKey(scope) {
  const info = fs.lstatSync(scope.root, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("web_settings_scope_unavailable");
  return createHash("sha256").update(JSON.stringify([scope.key, String(info.dev), String(info.ino), String(info.birthtimeNs)])).digest("hex");
}

function persistedPolicy(value) {
  const { fetch, search } = normalizePolicy(value);
  return {
    fetch: fetch.map(({ origin, pathPrefix, loopback }) => ({ origin, pathPrefix, ...(loopback ? { allowLoopback: true } : {}) })),
    ...(search ? { search: { provider: search.provider, endpoint: search.endpoint, ...(search.loopback ? { allowLoopback: true } : {}),
      ...(search.credentialId ? { credentialId: search.credentialId } : {}) } } : {}),
  };
}

function checkedDirectory(directory, create) {
  if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink() || !pathsEqual(fs.realpathSync.native(directory), directory)) {
    throw new Error("web_settings_storage_unavailable");
  }
  return true;
}

function connection(directory, create, action) {
  if (!checkedDirectory(directory, create)) return action(undefined);
  const file = path.join(directory, DATABASE);
  for (const candidate of [file, file + "-wal", file + "-shm"]) {
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw new Error("web_settings_storage_unavailable");
  }
  if (!create && !fs.existsSync(file)) return action(undefined);
  const db = new DatabaseSync(file, { readOnly: !create });
  try {
    db.exec("PRAGMA busy_timeout=2500");
    if (create) {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
      db.exec(SCHEMA);
    }
    return action(db);
  } finally { db.close(); }
}

function selectedPolicy(db, project) {
  const stored = db?.prepare("SELECT revision, policy FROM web_policies WHERE project = ?").get(project);
  return stored ? { revision: stored.revision, policy: persistedPolicy(JSON.parse(stored.policy)) } :
    { revision: 0, policy: { fetch: [] } };
}

function createWebToolsConfiguration({ stateDirectory, assertScope, safeStorage }) {
  if (!path.isAbsolute(stateDirectory) || typeof assertScope !== "function" || !safeStorage) {
    throw new Error("Web settings need authoritative scope and Electron secure storage.");
  }
  const directory = path.resolve(stateDirectory);
  let closed = false;

  function secureStorage() {
    try {
      return safeStorage.isEncryptionAvailable() && (process.platform !== "linux" ||
        ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(safeStorage.getSelectedStorageBackend?.()));
    } catch { return false; }
  }

  async function checked(raw, current) {
    try {
      if (closed) throw new Error("web_settings_scope_unavailable");
      const bound = await authorizeScope(raw);
      const scope = Object.freeze({ root: bound.root, sessionId: bound.sessionId, ...(bound.taskId ? { taskId: bound.taskId } : {}) });
      if (await assertScope(scope) !== true || (current && await current() !== true) || closed) {
        throw new Error("web_settings_scope_unavailable");
      }
      return { scope, project: projectKey(bound) };
    } catch { throw new Error("web_settings_scope_unavailable"); }
  }

  function view(db, project) {
    const secure = secureStorage();
    return {
      ...selectedPolicy(db, project), secureStorage: secure,
      credentials: secure && db ? db.prepare(
        "SELECT id, label, origin FROM web_credentials WHERE project=? ORDER BY label COLLATE NOCASE, id LIMIT 100"
      ).all(project) : [],
    };
  }

  return {
    async inspect(scope, current) {
      const { project } = await checked(scope, current);
      return connection(directory, false, (db) => view(db, project));
    },

    async save(scope, input, current) {
      object(input, ["revision", "policy"]);
      object(input.policy, ["fetch", "search"]);
      if (!Number.isSafeInteger(input.revision) || input.revision < 0) throw new Error("web_settings_invalid");
      const policy = persistedPolicy(input.policy);
      const normalized = normalizePolicy(policy);
      const { project } = await checked(scope, current);
      return connection(directory, true, (db) => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const old = selectedPolicy(db, project);
          if (old.revision !== input.revision) throw new Error("web_settings_revision_changed");
          if (normalized.search?.credentialId && (!secureStorage() || !db.prepare(
            "SELECT 1 FROM web_credentials WHERE project=? AND id=? AND origin=?"
          ).get(project, normalized.search.credentialId, normalized.search.origin))) throw new Error("web_settings_credential_unavailable");
          if (JSON.stringify(old.policy) !== JSON.stringify(policy)) {
            db.prepare("INSERT INTO web_policies(project,revision,policy) VALUES(?,?,?) " +
              "ON CONFLICT(project) DO UPDATE SET revision=excluded.revision,policy=excluded.policy")
              .run(project, old.revision + 1, JSON.stringify(policy));
          }
          db.exec("COMMIT");
          return view(db, project);
        } catch (error) {
          try { db.exec("ROLLBACK"); } catch { /* Commit already completed. */ }
          throw error;
        }
      });
    },

    async readPolicy(scope) {
      const { project } = await checked(scope);
      return connection(directory, false, (db) => selectedPolicy(db, project).policy);
    },

    async readCredential(scope, id, origin) {
      const { project } = await checked(scope);
      if (!secureStorage() || typeof id !== "string" || !REF.test(id)) return undefined;
      return connection(directory, false, (db) => {
        const saved = normalizePolicy(selectedPolicy(db, project).policy).search;
        if (!db || saved?.credentialId !== id || saved.origin !== origin) return undefined;
        const found = db.prepare("SELECT sealed FROM web_credentials WHERE project=? AND id=? AND origin=?").get(project, id, origin);
        if (!found || found.sealed.length > 8192) return undefined;
        try {
          const secret = JSON.parse(safeStorage.decryptString(Buffer.from(found.sealed)));
          return secret?.project === project && secret.id === id && secret.origin === origin
            ? accessHeader(secret.authorization) : undefined;
        } catch { return undefined; }
      });
    },

    // The app's credential enrollment can call this host method. Desktop IPC exposes reference metadata.
    async storeCredential(scope, input, current) {
      object(input, ["id", "label", "origin", "authorization", "allowLoopback"]);
      const id = input.id ?? randomUUID();
      const label = typeof input.label === "string" ? input.label.trim() : "";
      const authorization = accessHeader(input.authorization);
      if (typeof id !== "string" || !REF.test(id) || !label || label.length > 72 || /[\x00-\x1f\x7f]/.test(label) ||
        textEvidence(label, authorization) !== label) throw new Error("web_settings_invalid");
      const [site] = normalizePolicy({ fetch: [{ origin: input.origin, allowLoopback: input.allowLoopback }] }).fetch;
      const { project } = await checked(scope, current);
      if (!secureStorage()) throw new Error("web_settings_secure_storage_unavailable");
      const sealed = safeStorage.encryptString(JSON.stringify({ project, id, origin: site.origin, authorization }));
      if (!Buffer.isBuffer(sealed) || sealed.length === 0 || sealed.length > 8192) throw new Error("web_settings_secure_storage_unavailable");
      return connection(directory, true, (db) => {
        const existing = db.prepare("SELECT origin FROM web_credentials WHERE project=? AND id=?").get(project, id);
        if (existing && existing.origin !== site.origin) throw new Error("web_settings_credential_scope_mismatch");
        db.prepare("INSERT INTO web_credentials(project,id,label,origin,sealed) VALUES(?,?,?,?,?) " +
          "ON CONFLICT(project,id) DO UPDATE SET label=excluded.label,sealed=excluded.sealed WHERE origin=excluded.origin")
          .run(project, id, label, site.origin, sealed);
        return { id, label, origin: site.origin };
      });
    },

    dispose() { closed = true; },
  };
}

module.exports = { createWebToolsConfiguration };
