"use strict";

const { randomBytes } = require("node:crypto");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { issue, sha } = require("./scope.cjs");

const DATABASE = "project-sets.sqlite";
const MAX_FOLDERS = 16;

function unpack(row) {
  return { id: row.id, folder: row.directory, key: row.observed_key, addedAt: row.added_at };
}

function createProjectSetStore(stateDir) {
  function db(write, operation) {
    return withRulesDatabase(stateDir, DATABASE, write, (database) => {
      if (write) database.exec(`CREATE TABLE IF NOT EXISTS project_set_members (
        project TEXT NOT NULL, id TEXT NOT NULL, directory_key TEXT NOT NULL, directory TEXT NOT NULL, observed_key TEXT NOT NULL,
        added_at INTEGER NOT NULL, PRIMARY KEY (project,id), UNIQUE(project,directory_key)
      ); CREATE TABLE IF NOT EXISTS project_set_focus (project TEXT PRIMARY KEY, root_id TEXT NOT NULL);`);
      return operation(database);
    });
  }

  function transaction(operation) {
    return db(true, (database) => {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = operation(database);
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  return {
    members(project) {
      return db(false, (database) => database.prepare("SELECT * FROM project_set_members WHERE project=? ORDER BY added_at,id LIMIT ?")
        .all(project, MAX_FOLDERS).map(unpack)) ?? [];
    },
    selected(project) {
      return db(false, (database) => database.prepare("SELECT root_id FROM project_set_focus WHERE project=?").get(project)?.root_id) ?? "primary";
    },
    get(project, id) {
      const row = db(false, (database) => database.prepare("SELECT * FROM project_set_members WHERE project=? AND id=?").get(project, id));
      return row ? unpack(row) : undefined;
    },
    add(project, source, at) {
      return transaction((database) => {
        const directoryKey = sha(pathKey(source.folder));
        const prior = database.prepare("SELECT * FROM project_set_members WHERE project=? AND directory_key=?").get(project, directoryKey);
        if (prior?.observed_key === source.key) return unpack(prior);
        if (prior) {
          database.prepare("DELETE FROM project_set_focus WHERE project=? AND root_id=?").run(project, prior.id);
          database.prepare("DELETE FROM project_set_members WHERE project=? AND id=?").run(project, prior.id);
        } else if (database.prepare("SELECT COUNT(*) count FROM project_set_members WHERE project=?").get(project).count >= MAX_FOLDERS) {
          throw issue("folder_limit");
        }
        const id = randomBytes(32).toString("hex");
        const result = database.prepare("INSERT INTO project_set_members VALUES(?,?,?,?,?,?) RETURNING *")
          .get(project, id, directoryKey, source.folder, source.key, at);
        return unpack(result);
      });
    },
    remove(project, id) {
      return transaction((database) => {
        const record = database.prepare("DELETE FROM project_set_members WHERE project=? AND id=?").run(project, id);
        if (record.changes) database.prepare("DELETE FROM project_set_focus WHERE project=? AND root_id=?").run(project, id);
        return Boolean(record.changes);
      });
    },
    select(project, id) {
      return transaction((database) => {
        if (id === "primary") database.prepare("DELETE FROM project_set_focus WHERE project=?").run(project);
        else {
          if (!database.prepare("SELECT 1 FROM project_set_members WHERE project=? AND id=?").get(project, id)) throw issue("folder_not_authorized");
          database.prepare("INSERT INTO project_set_focus VALUES(?,?) ON CONFLICT(project) DO UPDATE SET root_id=excluded.root_id").run(project, id);
        }
      });
    },
  };
}

module.exports = { createProjectSetStore };
