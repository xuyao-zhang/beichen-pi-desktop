"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { hash, MAX_FILE_BYTES } = require("./rule-files.cjs");

const MAX_GLOBAL_RULES = 64;
const STD = new Set(["agents", "claude", "gemini", "guardrails"]);
const ID = /^[a-f\d]{64}$/;

function lstat(location) {
  try { return fs.lstatSync(location); } catch (error) { if (error.code !== "ENOENT") throw error; }
}

function ruleDatabase(stateDir, write, operation) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir) ||
    /(?:^|[\\/])\.(?:codex|claude|gemini|pi|agents|git)(?:[\\/]|$)/i.test(stateDir)) {
    throw new Error("An app-owned rule storage directory is required");
  }
  const target = path.resolve(stateDir);
  const volume = path.parse(target).root;
  let current = volume;
  for (const component of path.relative(volume, target).split(path.sep)) {
    current = path.join(current, component);
    let info = lstat(current);
    if (!info && !write) return undefined;
    if (!info) {
      try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
      info = lstat(current);
    }
    if (!info?.isDirectory() || info.isSymbolicLink() || pathKey(fs.realpathSync(current)) !== pathKey(current)) {
      throw new Error("Rule storage is not a physical application directory");
    }
  }
  const file = path.join(target, "global-rules.sqlite");
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const info = lstat(file + suffix);
    if (!info && !suffix && !write) return undefined;
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || pathKey(fs.realpathSync(file + suffix)) !== pathKey(file + suffix))) {
      throw new Error("Rule storage contains an unsafe database path");
    }
  }
  const db = new DatabaseSync(file, { readOnly: !write, timeout: 2_000 });
  try {
    if (write) db.exec(`CREATE TABLE IF NOT EXISTS global_rules (
      id TEXT PRIMARY KEY, standard TEXT NOT NULL, label TEXT NOT NULL, content TEXT NOT NULL,
      sha TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
    )`);
    return operation(db);
  } finally { db.close(); }
}

function asRule(row) {
  const { id, standard, label, content, sha } = row;
  if (typeof id !== "string" || !ID.test(id) || !STD.has(standard) || typeof content !== "string" ||
    !content.trim() || content.includes("\0") || !content.isWellFormed() ||
    typeof label !== "string" || !label.trim() || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label) ||
    Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES || sha !== hash(content) || id !== hash(`${standard}\0${label}`)) {
    throw new Error("Stored global rule content cannot be verified");
  }
  return { id, standard, label, content, sha256: sha, enabled: Boolean(row.enabled) };
}

function createGlobalRules(stateDir) {
  function listGlobalRules() {
    return ruleDatabase(stateDir, false, (db) => db.prepare("SELECT * FROM global_rules ORDER BY standard, label LIMIT ?")
      .all(MAX_GLOBAL_RULES).map(asRule)) ?? [];
  }

  function importGlobalRule(input) {
    const { standard, label: requestedLabel, content, expectedSha, enabled = true } = input ?? {};
    const label = typeof requestedLabel === "string" ? requestedLabel.trim() : "";
    if (!STD.has(standard) || !label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label) ||
      typeof content !== "string" || !content.trim() || content.includes("\0") || !content.isWellFormed() ||
      Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES || typeof enabled !== "boolean" ||
      (expectedSha !== undefined && (typeof expectedSha !== "string" || !ID.test(expectedSha)))) {
      throw new Error("Invalid imported global rule");
    }
    const id = hash(`${standard}\0${label}`);
    const sha = hash(content);
    return ruleDatabase(stateDir, true, (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = db.prepare("SELECT * FROM global_rules WHERE id = ?").get(id);
        if (existing?.sha === sha) {
          db.exec("COMMIT");
          return asRule(existing);
        }
        if (existing && expectedSha !== asRule(existing).sha256) throw new Error("Review the existing global rule before replacing it");
        if (!existing && expectedSha !== undefined) throw new Error("The global rule changed before import");
        if (!existing && db.prepare("SELECT COUNT(*) AS count FROM global_rules").get().count >= MAX_GLOBAL_RULES) {
          throw new Error("The global rule store is full");
        }
        db.prepare(`INSERT INTO global_rules VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
          content=excluded.content, sha=excluded.sha, enabled=excluded.enabled`).run(id, standard, label, content, sha, Number(enabled));
        db.exec("COMMIT");
        return { id, standard, label, content, sha256: sha, enabled };
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function setGlobalRuleEnabled({ id, enabled } = {}) {
    if (typeof id !== "string" || !ID.test(id) || typeof enabled !== "boolean") throw new Error("Invalid global rule selection");
    return ruleDatabase(stateDir, true, (db) => {
      const row = db.prepare("UPDATE global_rules SET enabled = ? WHERE id = ? RETURNING *").get(Number(enabled), id);
      if (!row) throw new Error("Global rule does not exist");
      return asRule(row);
    });
  }

  return Object.freeze({ listGlobalRules, importGlobalRule, setGlobalRuleEnabled });
}

module.exports = { createGlobalRules };
