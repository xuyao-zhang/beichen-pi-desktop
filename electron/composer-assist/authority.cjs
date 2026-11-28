"use strict";

const { createHash, randomBytes } = require("node:crypto");
const path = require("node:path");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { tagForSession } = require("../../resources/pi-extensions/composer-suggestion-key.mjs");

const ID = /^[a-zA-Z0-9_.-]{1,128}$/;
const MAX_ENTRIES = 100_000;

function issue(code) { return Object.assign(new Error("composer_assist_" + code), { code: "composer_assist_" + code }); }
function sha(text) { return createHash("sha256").update(text).digest("hex"); }

function loadComposerProtocolKey(stateDir) {
  return withRulesDatabase(stateDir, "composer-assist.sqlite", true, (db) => {
    db.exec("CREATE TABLE IF NOT EXISTS composer_protocol (id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL)");
    let state = db.prepare("SELECT secret FROM composer_protocol WHERE id=1").get();
    if (!state) {
      db.prepare("INSERT INTO composer_protocol(id,secret) VALUES(1,?) ON CONFLICT(id) DO NOTHING").run(randomBytes(32).toString("hex"));
      state = db.prepare("SELECT secret FROM composer_protocol WHERE id=1").get();
    }
    if (typeof state?.secret !== "string" || !/^[a-f0-9]{64}$/.test(state.secret)) throw issue("protocol_unavailable");
    return state.secret;
  });
}

function exactFields(input, options) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== options.length || options.some((option) => !Object.hasOwn(input, option))) throw issue("request_invalid");
  return input;
}

function createAuthority({ secret, resolveScope, readTimeline }) {
  if (typeof resolveScope !== "function" || typeof readTimeline !== "function" || !tagForSession(secret, "native-verification")) {
    throw issue("authority_required");
  }
  const owners = new WeakMap();
  async function current(record) {
    if (!record || typeof record !== "object") throw issue("scope_unavailable");
    const value = await resolveScope(record);
    if (typeof value?.sessionId !== "string" || !ID.test(value.sessionId) || typeof value.cwd !== "string" ||
        !path.isAbsolute(value.cwd) || value.cwd.includes("\0") || !Number.isSafeInteger(value.generation) || value.generation < 0) {
      throw issue("scope_unavailable");
    }
    const { sessionId, generation } = value;
    const cwd = path.resolve(value.cwd);
    const suggestionsEnabled = value.suggestionsEnabled === true;
    const stamp = sha(JSON.stringify([sessionId, generation, pathKey(cwd), suggestionsEnabled]));
    if (!owners.has(record)) owners.set(record, randomBytes(24).toString("hex"));
    return Object.freeze({ sessionId, generation, cwd, suggestionsEnabled, stamp, owner: owners.get(record), tag: tagForSession(secret, sessionId) });
  }

  async function requireCurrent(record, original) {
    if ((await current(record)).stamp !== original.stamp) throw issue("scope_changed");
  }

  async function branch(record, scope) {
    await requireCurrent(record, scope);
    const value = await readTimeline(record, scope);
    await requireCurrent(record, scope);
    if (value?.sessionId !== scope.sessionId || typeof value.cwd !== "string" || pathKey(value.cwd) !== pathKey(scope.cwd) ||
        !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES ||
        (value.leafId !== null && (typeof value.leafId !== "string" || !ID.test(value.leafId)))) throw issue("timeline_unavailable");
    if (value.leafId === null) return [];
    const byId = new Map();
    for (const entry of value.entries) {
      if (typeof entry?.id !== "string" || !ID.test(entry.id) || byId.has(entry.id) ||
          (entry.parentId !== null && (typeof entry.parentId !== "string" || !ID.test(entry.parentId)))) throw issue("timeline_unavailable");
      byId.set(entry.id, entry);
    }
    const active = [];
    const seen = new Set();
    for (let id = value.leafId; id !== null;) {
      const entry = byId.get(id);
      if (!entry || seen.has(id)) throw issue("timeline_unavailable");
      seen.add(id);
      if (entry.type === "message") active.push(entry);
      id = entry.parentId;
    }
    return active;
  }

  return { current, requireCurrent, branch };
}

function diagnostic(error) {
  return /^composer_assist_[a-z_]{1,52}$/.test(error?.code ?? "") ? error.code : "composer_assist_unavailable";
}

module.exports = { ID, issue, sha, exactFields, loadComposerProtocolKey, createAuthority, diagnostic };
