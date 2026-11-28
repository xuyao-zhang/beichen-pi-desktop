"use strict";

const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { normalizeSshProfile } = require("./ssh.cjs");
const { normalizeContainerProfile } = require("./container.cjs");
const { guestArgs } = require("./wsl.cjs");
const { fault } = require("./process.cjs");

const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const TYPES = new Set(["wsl", "container", "ssh"]);
const PROFILE_LIMIT = 24;

function environmentScope(input) {
  if (typeof input?.sessionId !== "string" || !SESSION.test(input.sessionId) || typeof input?.cwd !== "string" ||
    !path.isAbsolute(input.cwd) || input.cwd.length > 32_768 || /[\u0000-\u001f]/u.test(input.cwd) ||
    (input.taskId != null && (typeof input.taskId !== "string" || !SESSION.test(input.taskId)))) throw fault("environment_scope_unavailable");
  const value = { sessionId: input.sessionId, cwd: path.resolve(input.cwd), taskId: input.taskId ?? null };
  return { ...value, key: createHash("sha256").update(JSON.stringify([value.sessionId, pathKey(value.cwd), value.taskId])).digest("hex") };
}

function fields(input, keys) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !keys.includes(key))) {
    throw fault("environment_request_invalid");
  }
  return input;
}

function profileInput(input) {
  const { kind, label, configuration } = fields(input, ["kind", "label", "configuration"]);
  if (!TYPES.has(kind) || typeof label !== "string" || !label.trim() || label.length > 80 || /[\u0000-\u001f\u007f]/u.test(label)) {
    throw fault("environment_profile_invalid");
  }
  if (kind === "wsl") {
    const { distribution } = fields(configuration, ["distribution"]);
    guestArgs(distribution, ["/bin/sh"]);
    return { kind, label: label.trim(), config: { distribution }, summary: { distribution } };
  }
  if (kind === "container") {
    const config = normalizeContainerProfile(configuration);
    return { kind, label: label.trim(), config, summary: config };
  }
  const config = normalizeSshProfile(configuration);
  return { kind, label: label.trim(), config, summary: { host: config.host, port: config.port, user: config.user } };
}

function view(row) {
  if (!row || !UUID.test(row.id) || !TYPES.has(row.kind)) return undefined;
  return { id: row.id, kind: row.kind, label: row.label, summary: JSON.parse(row.summary), revision: row.revision, verifiedNow: false,
    ...(row.observe ? { observation: JSON.parse(row.observe) } : {}) };
}

function createEnvironmentProfiles({ stateDir, safeStorage }) {
  function db(write, use) {
    return withRulesDatabase(stateDir, "execution-profiles.sqlite", write, (database) => {
      if (write) database.exec(`CREATE TABLE IF NOT EXISTS execution_profiles (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, summary TEXT NOT NULL,
        config BLOB NOT NULL, revision INTEGER NOT NULL, observe TEXT
      ); CREATE INDEX IF NOT EXISTS execution_scope ON execution_profiles(scope);
      CREATE TABLE IF NOT EXISTS execution_selection (scope TEXT PRIMARY KEY, id TEXT NOT NULL);`);
      return use(database);
    });
  }

  function secure(operation, value) {
    if (!safeStorage?.isEncryptionAvailable() || (process.platform === "linux" &&
      ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend?.()))) throw fault("environment_secure_storage_unavailable");
    return safeStorage[operation](value);
  }

  function get(scope, id, revision) {
    if (typeof id !== "string" || !UUID.test(id)) throw fault("environment_profile_unavailable");
    const row = db(false, (database) => database.prepare("SELECT * FROM execution_profiles WHERE id=? AND scope=?").get(id, scope.key));
    if (!row || (revision !== undefined && revision !== row.revision)) throw fault("environment_profile_unavailable");
    return row;
  }

  function save(scope, profile) {
    const { kind, label, summary } = profile;
    const configuration = JSON.stringify(profile.config);
    const bytes = kind === "ssh" ? secure("encryptString", configuration) : Buffer.from(configuration);
    const row = db(true, (database) => database.prepare(`INSERT INTO execution_profiles
      SELECT ?,?,?,?,?,?,1,NULL WHERE (SELECT count(*) FROM execution_profiles WHERE scope=?)<? RETURNING *`)
      .get(randomUUID(), scope.key, kind, label, JSON.stringify(summary), bytes, scope.key, PROFILE_LIMIT));
    if (!row) throw fault("environment_profile_limit");
    return view(row);
  }

  function observation(scope, id, revision, value) {
    const row = db(true, (database) => database.prepare(`UPDATE execution_profiles SET observe=?
      WHERE id=? AND scope=? AND revision=? RETURNING *`).get(JSON.stringify(value), id, scope.key, revision));
    if (!row) throw fault("environment_profile_unavailable");
    return view(row);
  }

  return {
    save,
    get: (scope, id, revision) => view(get(scope, id, revision)),
    config(scope, id, revision) {
      const row = get(scope, id, revision);
      const data = Buffer.from(row.config);
      return JSON.parse(row.kind === "ssh" ? secure("decryptString", data) : data.toString("utf8"));
    },
    observation,
    list: (scope) => db(false, (database) => database.prepare("SELECT * FROM execution_profiles WHERE scope=? ORDER BY rowid DESC LIMIT ?")
      .all(scope.key, PROFILE_LIMIT).map(view)) ?? [],
    selected: (scope) => db(false, (database) => database.prepare("SELECT id FROM execution_selection WHERE scope=?").get(scope.key)?.id ?? "local") ?? "local",
    select: (scope, id) => db(true, (database) => database.prepare(`INSERT INTO execution_selection VALUES (?,?) ON CONFLICT(scope)
      DO UPDATE SET id=excluded.id`).run(scope.key, id)),
  };
}

module.exports = { createEnvironmentProfiles, profileInput, environmentScope, fields };
