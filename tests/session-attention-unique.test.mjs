import assert from "node:assert/strict";
import test from "node:test";
import {
  ATTENTION_VISIBLE_ROWS,
  attentionItems,
  dedupeSidebarSessions,
  resolveSessionTitle,
  sessionAttention,
} from "../src/sessionAttention.ts";

const task = (sessionId, state, updatedAt, title = `Task ${sessionId}`) => ({
  id: `task-${sessionId}-${updatedAt}`,
  sessionId,
  title,
  cwd: "C:\\work",
  state,
  updatedAt,
});

const session = (id, title, updatedAt = 100) => ({
  id,
  path: `C:\\sessions\\${id}.jsonl`,
  title,
  cwd: "C:\\work",
  updatedAt,
  pinned: false,
  archived: false,
});

test("currently active session is never marked unread or placed in Needs you unless waiting for input", () => {
  const completedActive = task("s-active", "completed", 500, "GENUI_TEST");
  const failedActive = task("s-active", "failed", 600, "ERROR_TURN");
  const waitingActive = task("s-active", "awaiting_input", 700, "APPROVAL_TURN");
  const unreadOther = task("s-other", "completed", 400, "OTHER_TASK");

  // Active session completed or failed -> never unread / never in Needs you.
  assert.equal(sessionAttention(completedActive, undefined, { isActive: true }), undefined);
  assert.equal(sessionAttention(failedActive, undefined, { isActive: true }), undefined);
  // Active session whose turn already settled (e.g. immediately after HTTP 500 while backend retry task lingers) -> never flashes running dot.
  assert.equal(sessionAttention(task("s-active", "running", 650, "ERROR_TURN"), undefined, { isActive: true, activeIdle: true }), undefined);
  assert.equal(sessionAttention(task("s-active", "running", 650, "ACTIVE_TURN"), undefined, { isActive: true, activeIdle: false }), "running");
  const itemsAfterComplete = attentionItems([completedActive, unreadOther], {}, { activeSessionId: "s-active" });
  assert.deepEqual(itemsAfterComplete.map((item) => item.sessionId), ["s-other"]);

  const itemsAfterFail = attentionItems([failedActive, unreadOther], {}, { activeSessionId: "s-active" });
  assert.deepEqual(itemsAfterFail.map((item) => item.sessionId), ["s-other"]);

  // Active session genuinely waiting on approval/question -> still surfaces as waiting.
  assert.equal(sessionAttention(waitingActive, undefined, { isActive: true }), "waiting");
  const itemsWhileWaiting = attentionItems([waitingActive, unreadOther], {}, { activeSessionId: "s-active" });
  assert.deepEqual(
    itemsWhileWaiting.map((item) => [item.sessionId, item.status]),
    [["s-active", "waiting"], ["s-other", "unread"]],
  );
});

test("every session ID appears at most once across Needs you and timeline buckets", () => {
  const tasks = [
    task("s1", "awaiting_input", 100, "Latest prompt s1"),
    task("s2", "failed", 200, "Latest prompt s2"),
    task("s3", "completed", 300, "Latest prompt s3"),
  ];
  const sidebarList = [
    session("s1", "Canonical s1", 300),
    session("s2", "Canonical s2", 200),
    session("s2", "Duplicate s2", 199),
    session("s3", "Canonical s3", 100),
    session("s4", "Canonical s4", 90),
  ];
  const titlesBySession = new Map(sidebarList.map((row) => [row.id, row.title]));
  const items = attentionItems(tasks, {}, { activeSessionId: "s3", titlesBySession });
  const displayedInNeedsYou = items.slice(0, ATTENTION_VISIBLE_ROWS);
  const displayedIds = new Set(displayedInNeedsYou.map((item) => item.sessionId));
  const timelineSessions = dedupeSidebarSessions(sidebarList, displayedIds);

  // Combine all rendered IDs across both sidebar sections: every ID is unique.
  const renderedIds = [
    ...displayedInNeedsYou.map((item) => item.sessionId),
    ...timelineSessions.map((row) => row.id),
  ];
  assert.equal(renderedIds.length, new Set(renderedIds).size, `duplicate session IDs found: ${JSON.stringify(renderedIds)}`);
  assert.deepEqual(displayedInNeedsYou.map((item) => item.sessionId), ["s1", "s2"]);
  assert.deepEqual(timelineSessions.map((row) => row.id), ["s3", "s4"]);
});

test("title derivation is unified so Needs you, timeline, and title bar never conflict", () => {
  const navSessions = [session("s1", "BASH_APPROVE", 500)];
  const rawSessions = [session("s1", "Old Title", 400)];
  const titleMap = new Map(navSessions.map((row) => [row.id, row.title]));

  const derived = resolveSessionTitle("s1", [navSessions, rawSessions], "New session");
  assert.equal(derived, "BASH_APPROVE");

  // Task row carries latest prompt text ("GENUI_TEST"), but Needs you adopts the canonical session title.
  const items = attentionItems([task("s1", "awaiting_input", 600, "GENUI_TEST")], {}, { titlesBySession: titleMap });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, derived);

  // Fallback works cleanly when session is not yet listed.
  assert.equal(resolveSessionTitle("s-missing", [navSessions, rawSessions], "First turn"), "First turn");
});
