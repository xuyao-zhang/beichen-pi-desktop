"use strict";

// Explicit per-session network policy for native sandboxed commands.
//
// The trusted desktop host writes a grant only after the user explicitly
// enables Internet client access for the exact native Pi session and managed
// Worktree. The command host, which may run inside the Pi process, reads the
// grant again immediately before each launch. A missing, unreadable or
// mismatched record always resolves to `blocked`.

const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");

const DATABASE = "network-policy.sqlite";
const POLICIES = Object.freeze(["blocked", "internet-client"]);
const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const WORKTREE = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const MAX_EVENTS = 200;

function policyIssue(code) {
  return Object.assign(new Error("network_policy_" + code), { code: "network_policy_" + code });
}

function validPolicy(value) { return POLICIES.includes(value); }

function scopeKey(scope) {
  const { sessionId, workspaceId, root } = scope ?? {};
  if (typeof sessionId !== "string" || !SESSION.test(sessionId) || typeof workspaceId !== "string" || !WORKTREE.test(workspaceId) ||
    typeof root !== "string" || !path.isAbsolute(root) || root.includes("\0")) throw policyIssue("scope_invalid");
  return createHash("sha256").update(JSON.stringify(["network-v1", sessionId, workspaceId, pathKey(path.resolve(root))])).digest("hex");
}

function createNetworkPolicyStore(stateDir, { clock = Date.now } = {}) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw policyIssue("storage_invalid");

  function db(write, operation) {
    return withRulesDatabase(stateDir, DATABASE, write, (database) => {
      database.exec("PRAGMA busy_timeout = 2000");
      if (write) {
        database.exec(`CREATE TABLE IF NOT EXISTS network_grants (
          scope_key TEXT PRIMARY KEY, grant_id TEXT NOT NULL, session_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
          root TEXT NOT NULL, policy TEXT NOT NULL, granted_at INTEGER NOT NULL
        ); CREATE TABLE IF NOT EXISTS network_events (
          sequence INTEGER PRIMARY KEY, scope_key TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL
        ); CREATE INDEX IF NOT EXISTS network_events_scope ON network_events(scope_key, sequence);`);
      }
      return operation(database);
    });
  }

  function hasSchema(database) {
    return Boolean(database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='network_grants'").get());
  }

  function event(database, key, value) {
    database.prepare("INSERT INTO network_events(scope_key, at, event) VALUES(?,?,?)").run(key, value.at, JSON.stringify(value));
    database.prepare("DELETE FROM network_events WHERE scope_key=? AND sequence NOT IN " +
      "(SELECT sequence FROM network_events WHERE scope_key=? ORDER BY sequence DESC LIMIT ?)").run(key, key, MAX_EVENTS);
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

  return Object.freeze({
    /** Returns the exact effective grant. Anything unexpected is `blocked`. */
    effective(scope) {
      const key = scopeKey(scope);
      try {
        const row = db(false, (database) => hasSchema(database) ?
          database.prepare("SELECT * FROM network_grants WHERE scope_key=?").get(key) : undefined);
        if (!row || row.session_id !== scope.sessionId || row.workspace_id !== scope.workspaceId ||
          pathKey(row.root) !== pathKey(path.resolve(scope.root)) || !validPolicy(row.policy) || row.policy === "blocked") {
          return { policy: "blocked" };
        }
        return { policy: row.policy, grantId: row.grant_id, grantedAt: row.granted_at };
      } catch {
        return { policy: "blocked", reason: "network_policy_unreadable" };
      }
    },
    set(scope, policy, { actor = "user" } = {}) {
      if (!validPolicy(policy)) throw policyIssue("invalid");
      const key = scopeKey(scope);
      const at = clock();
      return transaction((database) => {
        const prior = database.prepare("SELECT * FROM network_grants WHERE scope_key=?").get(key);
        if (policy === "blocked") {
          if (!prior) return { policy: "blocked", changed: false };
          database.prepare("DELETE FROM network_grants WHERE scope_key=?").run(key);
          event(database, key, { kind: "revoked", policy: "blocked", grantId: prior.grant_id, at, actor });
          return { policy: "blocked", changed: true };
        }
        if (prior?.policy === policy) return { policy, grantId: prior.grant_id, grantedAt: prior.granted_at, changed: false };
        const grantId = randomUUID();
        database.prepare("INSERT INTO network_grants VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope_key) DO UPDATE SET " +
          "grant_id=excluded.grant_id, policy=excluded.policy, granted_at=excluded.granted_at, root=excluded.root")
          .run(key, grantId, scope.sessionId, scope.workspaceId, path.resolve(scope.root), policy, at);
        event(database, key, { kind: "granted", policy, grantId, at, actor });
        return { policy, grantId, grantedAt: at, changed: true };
      });
    },
    events(scope, limit = 20) {
      const key = scopeKey(scope);
      const bounded = Math.max(1, Math.min(MAX_EVENTS, Math.trunc(limit) || 20));
      try {
        return db(false, (database) => hasSchema(database) ? database.prepare(
          "SELECT event FROM network_events WHERE scope_key=? ORDER BY sequence DESC LIMIT ?").all(key, bounded)
          .map(({ event: value }) => JSON.parse(value)) : []) ?? [];
      } catch { return []; }
    },
  });
}

module.exports = { createNetworkPolicyStore, networkScopeKey: scopeKey, NETWORK_POLICIES: POLICIES, validNetworkPolicy: validPolicy };
