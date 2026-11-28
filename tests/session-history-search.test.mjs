import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { searchSessionHistory, searchableBody, normalizeQuery } from "../electron/workbench/history-search.cjs";
import { SessionCatalog } from "../electron/workbench/sessions.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const hash = async (file) => createHash("sha256").update(await fs.readFile(file)).digest("hex");

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-history-search-"));
  const project = path.join(root, "project");
  const sessions = path.join(root, "agent", "sessions");
  await Promise.all([fs.mkdir(project), fs.mkdir(sessions, { recursive: true })]);
  const store = new WorkbenchStore(path.join(root, "workbench.sqlite"));
  t.after(async () => {
    store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, project, sessions, store, catalog: new SessionCatalog({ getRoots: () => [sessions], store }) };
}

function assistant(text, extra = {}) {
  return { role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: zero }, content: [{ type: "text", text }], ...extra };
}

function writeSession(f, id, entries) {
  const stamp = new Date().toISOString();
  const file = path.join(f.sessions, id + ".jsonl");
  const lines = [{ type: "session", version: 3, id, cwd: f.project, timestamp: stamp }];
  let previous = null;
  for (const entry of entries) {
    const parentId = entry.parentId === undefined ? previous : entry.parentId;
    const { parentId: _ignored, ...rest } = entry;
    lines.push({ ...rest, parentId, timestamp: stamp });
    previous = entry.id;
  }
  return fs.writeFile(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n").then(() => file);
}

const user = (id, text, extra = {}) => ({ type: "message", id, message: { role: "user", timestamp: Date.now(), content: [{ type: "text", text }], ...extra } });

test("history search finds native bodies across sessions with exact entry IDs, branch state and snippets", async (t) => {
  const f = await fixture(t);
  const first = await writeSession(f, "first-session", [
    { type: "model_change", id: "model", provider: "fixture", modelId: "fixture" },
    user("question", "Investigate the cobalt-raven timeout in the scheduler"),
    { type: "message", id: "reply", message: assistant("The cobalt-raven timeout comes from a missing await.\r\nLine two\u2028separator") },
    { type: "message", id: "tool", message: { role: "toolResult", toolCallId: "call", toolName: "read", isError: false, timestamp: Date.now(),
      content: [{ type: "text", text: "scheduler.ts:41 COBALT-RAVEN marker" }] } },
    // A later branch from the question abandons the reply and tool result.
    { type: "message", id: "rewritten", parentId: "question", message: assistant("Rewritten answer without the marker") },
    user("hidden", "unrelated hidden", { excludeFromContext: true }),
  ]);
  const second = await writeSession(f, "second-session", [
    user("second-question", "Second session mentions cobalt-raven once"),
    { type: "compaction", id: "second-compaction", summary: "Summary keeps the cobalt-raven constraint", firstKeptEntryId: "second-question", tokensBefore: 4000 },
  ]);
  const archived = await writeSession(f, "archived-session", [user("archived-question", "Archived body still has cobalt-raven")]);
  f.store.updateSession("archived-session", { archived: true });
  const before = await Promise.all([first, second, archived].map(hash));

  const result = await searchSessionHistory(f.catalog, { query: "  Cobalt-Raven  " });
  assert.equal(result.query, "Cobalt-Raven");
  assert.equal(result.scope, "active");
  assert.deepEqual(result.sessions.map(({ sessionId }) => sessionId).sort(), ["first-session", "second-session"]);
  const firstHits = result.sessions.find(({ sessionId }) => sessionId === "first-session");
  assert.equal(firstHits.matchCount, 3);
  assert.deepEqual(firstHits.hits.map(({ entryId, role, active }) => [entryId, role, active]), [
    ["question", "user", true], ["reply", "assistant", false], ["tool", "toolResult", false],
  ]);
  assert.equal(firstHits.hits[0].match, "cobalt-raven");
  assert.equal(firstHits.hits[0].before, "Investigate the ");
  assert.equal(firstHits.hits[1].after, " timeout comes from a missing await. Line two separator");
  assert.equal(firstHits.hits[2].match, "COBALT-RAVEN");
  assert.equal(typeof firstHits.hits[0].messageTimestamp, "number");
  const compaction = result.sessions.find(({ sessionId }) => sessionId === "second-session").hits.find(({ role }) => role === "compaction");
  assert.equal(compaction.active, true);

  const archive = await searchSessionHistory(f.catalog, { query: "cobalt-raven", scope: "archived" });
  assert.deepEqual(archive.sessions.map(({ sessionId, archived: flag }) => [sessionId, flag]), [["archived-session", true]]);
  assert.equal((await searchSessionHistory(f.catalog, { query: "cobalt-raven", scope: "all" })).sessions.length, 3);
  assert.equal((await searchSessionHistory(f.catalog, { query: "unrelated hidden" })).sessions.length, 0, "excluded context stays out");
  assert.deepEqual(await searchSessionHistory(f.catalog, { query: "   " }), { query: "", scope: "active", sessions: [], truncated: false });
  const limited = await searchSessionHistory(f.catalog, { query: "cobalt", limit: 1, scope: "all" });
  assert.equal(limited.sessions.length, 1);
  assert.equal(limited.truncated, true);
  assert.deepEqual(await Promise.all([first, second, archived].map(hash)), before, "search never writes");
});

test("history search bounds hits per session, prefers the active branch and ignores non-body entries", async (t) => {
  const f = await fixture(t);
  const entries = [];
  for (let index = 0; index < 12; index++) entries.push(user("turn-" + index, "needle turn " + index));
  entries.push({ type: "message", id: "old-branch", parentId: "turn-0", message: assistant("needle on an abandoned branch") });
  entries.push(user("leaf", "final question", { }));
  entries.at(-1).parentId = "turn-11";
  entries.push({ type: "session_info", id: "info", name: "needle in the title only" });
  entries.push({ type: "custom_message", id: "custom", customType: "note", content: "hidden needle", display: false });
  await writeSession(f, "bounded-session", entries);
  const [session] = (await searchSessionHistory(f.catalog, { query: "needle" })).sessions;
  assert.equal(session.matchCount, 13);
  assert.equal(session.hits.length, 4);
  assert(session.hits.every(({ active }) => active), "active-branch hits are preferred over the abandoned one");
  assert.deepEqual(session.hits.map(({ entryId }) => entryId), ["turn-0", "turn-1", "turn-2", "turn-3"]);
  assert.equal(searchableBody({ type: "message", message: { role: "bashExecution", command: "npm test", output: "needle ok" } }).text, "npm test\nneedle ok");
  assert.equal(searchableBody({ type: "custom_message", display: false, content: "x" }), undefined);
  assert.equal(searchableBody({ type: "label", label: "needle" }), undefined);
  assert.equal(normalizeQuery("a\n\tb"), "a b");
  assert.equal(normalizeQuery("x".repeat(400)).length, 300);
  assert.equal(normalizeQuery(42), "");
});

test("a session replaced between listing and reading is skipped instead of reporting stale hits", async (t) => {
  const f = await fixture(t);
  const file = await writeSession(f, "volatile-session", [user("volatile", "volatile needle")]);
  const catalog = {
    async list() {
      const listed = await f.catalog.list({ includeArchived: true });
      const text = await fs.readFile(file, "utf8");
      await fs.writeFile(file, text.replace("volatile-session", "replaced-session"));
      return listed;
    },
  };
  assert.deepEqual((await searchSessionHistory(catalog, { query: "needle" })).sessions, []);
});
