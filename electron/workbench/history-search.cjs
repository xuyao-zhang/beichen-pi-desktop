"use strict";

// Full-text history search over native Pi JSONL sessions. The catalog decides
// which files are Pi sessions inside the configured roots; this module only
// reads those files, finds the entries whose visible body matches, and returns
// bounded snippets with the native entry ID so the renderer can open the
// session and reveal the exact message. Nothing here writes to a session.

const { readRecords, textParts } = require("./sessions.cjs");

const MAX_QUERY = 300;
const SNIPPET_RADIUS = 64;
const DEFAULT_SESSIONS = 40;
const DEFAULT_HITS = 4;
const CONCURRENCY = 6;
const SCOPES = new Set(["active", "archived", "all"]);

function normalizeQuery(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY) : "";
}

// Mirrors the catalog's body matching: excluded context, hidden custom
// messages and non-body entries never produce a hit.
function searchableBody(entry) {
  if (!entry || typeof entry !== "object") return undefined;
  if (entry.type === "message") {
    const message = entry.message;
    if (!message || message.excludeFromContext) return undefined;
    if (message.role === "bashExecution") {
      return { role: "bashExecution", text: [message.command, message.output].filter((value) => typeof value === "string").join("\n") };
    }
    return { role: typeof message.role === "string" ? message.role : "message", text: textParts(message.content).join("\n"),
      messageTimestamp: typeof message.timestamp === "number" ? message.timestamp : undefined };
  }
  if (entry.type === "custom_message" && entry.display !== false) return { role: "custom", text: textParts(entry.content).join("\n") };
  if ((entry.type === "compaction" || entry.type === "branch_summary") && typeof entry.summary === "string") {
    return { role: entry.type, text: entry.summary };
  }
  return undefined;
}

function collapse(text) {
  return text.replace(/\s+/g, " ");
}

function snippet(text, index, length) {
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(text.length, index + length + SNIPPET_RADIUS);
  const before = collapse(text.slice(start, index)).trimStart();
  const after = collapse(text.slice(index + length, end)).trimEnd();
  return {
    before: (start > 0 ? "…" : "") + before,
    match: collapse(text.slice(index, index + length)),
    after: after + (end < text.length ? "…" : ""),
  };
}

function activePath(parents, leafId) {
  const active = new Set();
  let cursor = leafId;
  while (typeof cursor === "string" && !active.has(cursor)) {
    active.add(cursor);
    cursor = parents.get(cursor);
  }
  return active;
}

async function searchFile(session, needle, maxHits) {
  const parents = new Map();
  const candidates = [];
  let leafId = null;
  let header = true;
  let matches = 0;
  for await (const entry of readRecords(session.path)) {
    if (header) {
      header = false;
      if (entry?.type !== "session" || entry.id !== session.id) throw new Error("会话文件已变更");
      continue;
    }
    if (!entry || typeof entry.id !== "string") continue;
    parents.set(entry.id, typeof entry.parentId === "string" ? entry.parentId : null);
    leafId = entry.id;
    const body = searchableBody(entry);
    if (!body?.text) continue;
    const index = body.text.toLocaleLowerCase().indexOf(needle);
    if (index < 0) continue;
    matches++;
    // Keep a bounded window; the active-branch preference is applied below.
    if (candidates.length < maxHits * 8) {
      candidates.push({ entryId: entry.id, role: body.role, timestamp: entry.timestamp,
        ...(body.messageTimestamp !== undefined ? { messageTimestamp: body.messageTimestamp } : {}),
        ...snippet(body.text, index, needle.length) });
    }
  }
  if (!matches) return undefined;
  const active = activePath(parents, leafId);
  const ranked = candidates.map((hit) => ({ ...hit, active: active.has(hit.entryId) }));
  const chosen = [...ranked.filter((hit) => hit.active), ...ranked.filter((hit) => !hit.active)].slice(0, maxHits);
  const order = new Map(ranked.map((hit, position) => [hit.entryId, position]));
  chosen.sort((left, right) => order.get(left.entryId) - order.get(right.entryId));
  return { matchCount: matches, hits: chosen };
}

async function searchSessionHistory(catalog, options = {}) {
  const query = normalizeQuery(options?.query);
  const scope = SCOPES.has(options?.scope) ? options.scope : "active";
  const maxSessions = Number.isInteger(options?.limit) ? Math.max(1, Math.min(100, options.limit)) : DEFAULT_SESSIONS;
  if (!query) return { query, scope, sessions: [], truncated: false };
  const needle = query.toLocaleLowerCase();
  const sessions = (await catalog.list({ includeArchived: true }))
    .filter((session) => scope === "all" || (scope === "archived") === Boolean(session.archived));
  const results = [];
  for (let start = 0; start < sessions.length; start += CONCURRENCY) {
    const batch = sessions.slice(start, start + CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((session) => searchFile(session, needle, DEFAULT_HITS)));
    settled.forEach((outcome, index) => {
      if (outcome.status !== "fulfilled" || !outcome.value) return;
      const session = batch[index];
      results.push({ sessionId: session.id, title: session.title, cwd: session.cwd, updatedAt: session.updatedAt,
        archived: Boolean(session.archived), pinned: Boolean(session.pinned),
        ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}), ...outcome.value });
    });
  }
  results.sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt ||
    left.sessionId.localeCompare(right.sessionId));
  return { query, scope, sessions: results.slice(0, maxSessions), truncated: results.length > maxSessions };
}

module.exports = { searchSessionHistory, searchableBody, normalizeQuery };
