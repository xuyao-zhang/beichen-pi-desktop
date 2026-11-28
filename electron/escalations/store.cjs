"use strict";

const { randomUUID } = require("node:crypto");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { issue } = require("./scope.cjs");

const DATABASE = "outside-file-approvals.sqlite";
const MAX_GRANTS = 128;

function createApprovalStore(stateDir) {
  function db(write, operation) {
    return withRulesDatabase(stateDir, DATABASE, write, (database) => {
      if (write) database.exec(`CREATE TABLE IF NOT EXISTS outside_file_events (
        sequence INTEGER PRIMARY KEY, project TEXT NOT NULL, request_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL
      ); CREATE INDEX IF NOT EXISTS outside_file_project_index ON outside_file_events(project,sequence);
      CREATE TABLE IF NOT EXISTS outside_file_grants (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, target_key TEXT NOT NULL, action TEXT NOT NULL, identity TEXT NOT NULL,
        file TEXT NOT NULL, approved_at INTEGER NOT NULL, revoked_at INTEGER
      ); CREATE INDEX IF NOT EXISTS outside_file_grant_index ON outside_file_grants(project,target_key,action,identity,revoked_at);
      CREATE TABLE IF NOT EXISTS outside_file_updates (
        target_key TEXT PRIMARY KEY, request_id TEXT NOT NULL, project TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT NOT NULL
      );`);
      return operation(database);
    });
  }

  function transaction(operation) {
    return db(true, (connection) => {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const result = operation(connection);
        connection.exec("COMMIT");
        return result;
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function insertEvent(database, project, value) {
    database.prepare("INSERT INTO outside_file_events(project,request_id,at,event) VALUES(?,?,?,?)")
      .run(project, value.id, value.at, JSON.stringify(value));
  }

  function publicGrant(row) {
    return row ? { id: row.id, action: row.action, file: row.file, approvedAt: row.approved_at, targetKey: row.target_key,
      identity: row.identity } : undefined;
  }

  return {
    event(project, value) { return db(true, (database) => insertEvent(database, project, value)); },
    audit(project) {
      return db(false, (database) => database.prepare("SELECT event FROM outside_file_events WHERE project=? ORDER BY sequence DESC LIMIT 128")
        .all(project).map(({ event }) => JSON.parse(event))) ?? [];
    },
    activeGrant(project, { capabilityKey, identity }, action) {
      return db(false, (database) => publicGrant(database.prepare("SELECT * FROM outside_file_grants WHERE project=? AND target_key=? " +
        "AND identity=? AND action=? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1").get(project, capabilityKey, identity, action)));
    },
    grants(project) {
      return db(false, (database) => database.prepare("SELECT * FROM outside_file_grants WHERE project=? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT ?")
        .all(project, MAX_GRANTS).map(({ id, action, file, approved_at }) => ({ id, action, file, approvedAt: approved_at }))) ?? [];
    },
    revoke(project, id, at) {
      return transaction((database) => {
        const value = database.prepare("UPDATE outside_file_grants SET revoked_at=? WHERE id=? AND project=? AND revoked_at IS NULL RETURNING *")
          .get(at, id, project);
        if (!value) return false;
        insertEvent(database, project, { id, action: value.action, file: value.file, state: "grant-revoked", at });
        return true;
      });
    },
    beginUpdate(project, targetKey, receipt) {
      const inserted = db(true, (database) => database.prepare("INSERT INTO outside_file_updates VALUES(?,?,?,'preparing',?) " +
        "ON CONFLICT(target_key) DO NOTHING").run(targetKey, receipt.id, project, JSON.stringify(receipt)));
      if (!inserted.changes) throw issue("file_busy");
    },
    stageUpdate(targetKey, id, receipt) {
      const updated = db(true, (database) => database.prepare("UPDATE outside_file_updates SET state='staged',receipt=? " +
        "WHERE target_key=? AND request_id=? AND state='preparing'").run(JSON.stringify(receipt), targetKey, id));
      if (!updated.changes) throw issue("receipt_unavailable");
    },
    complete(project, value, authorization, update) {
      return transaction((database) => {
        let grantId = authorization?.grant?.id;
        if (authorization?.grant) {
          const current = database.prepare("SELECT * FROM outside_file_grants WHERE id=? AND project=? AND revoked_at IS NULL")
            .get(grantId, project);
          if (!current || current.identity !== authorization.target.identity) throw issue("grant_revoked");
          // A validated replacement changes the physical inode. Carry this
          // action's grant only to the exact newly installed identity.
          if (update) database.prepare("UPDATE outside_file_grants SET identity=? WHERE id=?")
            .run(update.installedIdentity, grantId);
        } else if (authorization?.remember) {
          const prior = database.prepare("SELECT id FROM outside_file_grants WHERE project=? AND target_key=? AND action=? " +
            "AND identity=? AND revoked_at IS NULL").get(project, authorization.target.capabilityKey, value.action, authorization.target.identity);
          grantId = prior?.id;
          if (prior && update) database.prepare("UPDATE outside_file_grants SET identity=? WHERE id=?").run(update.installedIdentity, grantId);
          if (!prior) {
            const count = database.prepare("SELECT COUNT(*) count FROM outside_file_grants WHERE project=? AND revoked_at IS NULL").get(project).count;
            if (count >= MAX_GRANTS) throw issue("grant_limit");
            grantId = randomUUID();
            database.prepare("INSERT INTO outside_file_grants VALUES(?,?,?,?,?,?,?,NULL)")
              .run(grantId, project, authorization.target.capabilityKey, value.action,
                update?.installedIdentity ?? authorization.target.identity, value.file, value.at);
          }
        }
        if (update && !database.prepare("UPDATE outside_file_updates SET state='committed' " +
          "WHERE project=? AND target_key=? AND request_id=? AND state='staged'").run(project, update.targetKey, value.id).changes) {
          throw issue("receipt_unavailable");
        }
        const event = { ...value, ...(grantId ? { grantId } : {}) };
        insertEvent(database, project, event);
        return event;
      });
    },
    finishUpdate(targetKey, id) {
      return db(true, (database) => database.prepare("DELETE FROM outside_file_updates WHERE target_key=? AND request_id=?").run(targetKey, id));
    },
    receipts(project) {
      return db(false, (database) => database.prepare("SELECT state,receipt FROM outside_file_updates WHERE project=?")
        .all(project).map(({ state, receipt }) => ({ state, ...JSON.parse(receipt) }))) ?? [];
    },
  };
}

module.exports = { createApprovalStore };
