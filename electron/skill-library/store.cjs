"use strict";

const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { issue, sha, snapshot } = require("./format.cjs");

const MAX_PROJECT_RECORDS = 96;
const MAX_PROJECT_BYTES = 128 * 1024 * 1024;
const FILE = "skill-library.sqlite";

function descriptor(row) {
  return { ...JSON.parse(row.metadata), id: row.id, version: row.version, kind: row.origin,
    source: row.origin === "pack" ? "team-pack" : "authorized-import", bytes: row.bytes };
}

function createSkillStore(stateDir) {
  function db(write, operation) {
    return withRulesDatabase(stateDir, FILE, write, (connection) => {
      if (write) connection.exec(`CREATE TABLE IF NOT EXISTS skill_project_policy (
        project TEXT PRIMARY KEY, enabled INTEGER NOT NULL, revision INTEGER NOT NULL
      ); CREATE TABLE IF NOT EXISTS skill_snapshots (
        project TEXT NOT NULL, id TEXT NOT NULL, origin TEXT NOT NULL, version TEXT NOT NULL, metadata TEXT NOT NULL,
        bytes INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (project,id)
      );`);
      return operation(connection);
    });
  }

  function policy(scope) {
    const row = db(false, (connection) => connection.prepare("SELECT enabled,revision FROM skill_project_policy WHERE project=?").get(scope.key));
    return { enabled: row?.enabled === 1, revision: row?.revision ?? 0 };
  }

  function changePolicy(scope, { enabled, revision }) {
    if (typeof enabled !== "boolean" || !Number.isSafeInteger(revision) || revision < 0) throw issue("request_invalid");
    return db(true, (connection) => {
      const result = revision === 0 ? connection.prepare("INSERT INTO skill_project_policy VALUES(?,?,1) ON CONFLICT(project) DO NOTHING RETURNING revision")
        .get(scope.key, Number(enabled)) : connection.prepare("UPDATE skill_project_policy SET enabled=?,revision=revision+1 WHERE project=? AND revision=? RETURNING revision")
        .get(Number(enabled), scope.key, revision);
      if (!result) throw issue("policy_changed");
      return { enabled, revision: result.revision };
    });
  }

  function save(scope, sources, origin) {
    return db(true, (connection) => {
      connection.exec("BEGIN IMMEDIATE");
      try {
        let { rows, bytes } = connection.prepare("SELECT COUNT(*) rows, COALESCE(SUM(bytes),0) bytes FROM skill_snapshots WHERE project=?").get(scope.key);
        const get = connection.prepare("SELECT id,origin,version,metadata,bytes FROM skill_snapshots WHERE project=? AND id=?");
        const add = connection.prepare("INSERT INTO skill_snapshots VALUES(?,?,?,?,?,?,?)");
        const value = sources.map(({ name, version, files, metadata, bytes: size }) => {
          const id = sha(JSON.stringify(["snapshot", version]));
          const existing = get.get(scope.key, id);
          if (existing) return descriptor(existing);
          bytes += size;
          if (++rows > MAX_PROJECT_RECORDS || bytes > MAX_PROJECT_BYTES) throw issue("library_limit");
          add.run(scope.key, id, origin, version, JSON.stringify(metadata), size, JSON.stringify({ name, files }));
          return descriptor(get.get(scope.key, id));
        });
        connection.exec("COMMIT");
        return value;
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function list(scope) {
    return db(false, (connection) => connection.prepare("SELECT id,origin,version,metadata,bytes FROM skill_snapshots WHERE project=? ORDER BY id")
      .all(scope.key).map(descriptor)) ?? [];
  }

  async function materialize(scope, { id, version }) {
    const row = db(false, (connection) => connection.prepare("SELECT payload FROM skill_snapshots WHERE project=? AND id=? AND version=?")
      .get(scope.key, id, version));
    if (!row) throw issue("skill_unavailable");
    const { name, files } = JSON.parse(row.payload);
    return snapshot(name, files, version);
  }

  return { policy, changePolicy, list, save, materialize };
}

module.exports = { createSkillStore };
