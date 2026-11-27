"use strict";

const path = require("node:path");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { hash } = require("./rule-files.cjs");
const { withRulesDatabase } = require("./rules-database.cjs");

const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;

function key({ sessionId, cwd }) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId) || typeof cwd !== "string" || !path.isAbsolute(cwd)) {
    throw new Error("A native Pi session and current working directory are required");
  }
  return hash(`${sessionId}\0${pathKey(path.resolve(cwd))}`);
}

function createRuleSessionStore(stateDir) {
  function inSession(scope, write, operation) {
    const session = key(scope);
    return withRulesDatabase(stateDir, "rule-sessions.sqlite", write, (db) => {
      if (write) db.exec(`CREATE TABLE IF NOT EXISTS rules_session (
        id TEXT PRIMARY KEY, targets TEXT, latest TEXT, cancel_generation INTEGER NOT NULL DEFAULT 0
      )`);
      return operation(db, session);
    });
  }

  function current(scope) {
    const saved = inSession(scope, false, (db, id) => db.prepare("SELECT targets, latest, cancel_generation FROM rules_session WHERE id=?").get(id));
    return {
      targets: saved?.targets ? JSON.parse(saved.targets) : [],
      lastRun: saved?.latest ? JSON.parse(saved.latest) : undefined,
      cancelGeneration: saved?.cancel_generation ?? 0,
    };
  }

  function setTargets(scope, targetPaths) {
    inSession(scope, true, (db, id) => db.prepare(`INSERT INTO rules_session (id,targets) VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET targets=excluded.targets`).run(id, JSON.stringify(targetPaths)));
  }

  function recordRules(scope, result, { preserved, exact }) {
    const receipt = {
      digest: result.digest, bytes: result.bytes, maxContextBytes: result.maxContextBytes, targets: result.targets,
      sources: result.sources.filter(({ state }) => state === "active").map(({ id, sha256, file, label, state }) => ({ id, sha256, file, label, state })),
      issueCount: result.issues.length, nativePreservedCount: preserved, nativeDeduplicationVerified: exact, recordedAt: Date.now(),
    };
    inSession(scope, true, (db, id) => db.prepare(`INSERT INTO rules_session (id,latest) VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET latest=excluded.latest`).run(id, JSON.stringify(receipt)));
    return receipt;
  }

  function cancel(scope) {
    return inSession(scope, true, (db, id) => db.prepare(`INSERT INTO rules_session (id,cancel_generation) VALUES (?,1)
      ON CONFLICT(id) DO UPDATE SET cancel_generation=cancel_generation+1 RETURNING cancel_generation`).get(id).cancel_generation);
  }

  function generation(scope) {
    return inSession(scope, false, (db, id) => db.prepare("SELECT cancel_generation FROM rules_session WHERE id=?").get(id)?.cancel_generation) ?? 0;
  }

  return { current, setTargets, recordRules, cancel, generation };
}

function nativeProjectBlock(files) {
  if (!files.length) return "";
  const entries = files.map(({ path: file, content }) => `<project_instructions path="${file}">\n${content}\n</project_instructions>\n\n`).join("");
  return `\n\n<project_context>\n\nProject-specific instructions and guidelines:\n\n${entries}</project_context>\n`;
}

function withResolvedRules(systemPrompt, nativeFiles, result) {
  const governed = new Set(result.sources.filter(({ origin, file }) => origin === "project" && file)
    .map(({ file }) => pathKey(path.resolve(result.root, file))));
  const remaining = nativeFiles.filter(({ path: file }) => !governed.has(pathKey(path.resolve(file))));
  let prompt = systemPrompt;
  let preserved = nativeFiles.length;
  let exact = true;
  if (remaining.length !== nativeFiles.length) {
    const marker = nativeProjectBlock(nativeFiles);
    const start = systemPrompt.indexOf(marker);
    exact = start >= 0 && systemPrompt.indexOf(marker, start + marker.length) < 0;
    if (exact) {
      prompt = systemPrompt.slice(0, start) + nativeProjectBlock(remaining) + systemPrompt.slice(start + marker.length);
      preserved = remaining.length;
    }
  }
  return { systemPrompt: result.context ? `${prompt}\n\n${result.context}` : prompt, preserved, exact };
}

module.exports = { createRuleSessionStore, withResolvedRules };
