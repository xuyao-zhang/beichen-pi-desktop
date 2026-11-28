import assert from "node:assert/strict";
import test from "node:test";
import {
  attentionItems, markSeen, nextAttention, parseSeen, pruneSeen, sessionAttention, tasksBySession, waitLabel,
} from "../src/sessionAttention.ts";
import { attentionCopy } from "../src/sessionAttentionCopy.ts";

const task = (sessionId, state, updatedAt, title = sessionId) => ({ id: sessionId, sessionId, title, cwd: "C:\\work", state, updatedAt });

test("each task state maps to one sidebar status and finished runs stay unread until seen", () => {
  assert.equal(sessionAttention(undefined, undefined), undefined);
  assert.equal(sessionAttention(task("a", "queued", 5), undefined), "running");
  assert.equal(sessionAttention(task("a", "running", 5), 99), "running", "running ignores seen");
  assert.equal(sessionAttention(task("a", "awaiting_input", 5), 99), "waiting", "waiting ignores seen");
  assert.equal(sessionAttention(task("a", "failed", 5), undefined), "failed");
  assert.equal(sessionAttention(task("a", "failed", 5), 5), undefined, "a seen failure is quiet");
  assert.equal(sessionAttention(task("a", "completed", 5), 4), "unread");
  assert.equal(sessionAttention(task("a", "completed", 5), 5), undefined);
  assert.equal(sessionAttention(task("a", "cancelled", 5), undefined), undefined, "a stopped run asks for nothing");
  assert.equal(sessionAttention(task("a", "idle", 5), undefined), undefined);
});

test("attention puts waiting first, then failures, then unread, longest wait first", () => {
  const tasks = [
    task("unread-new", "completed", 400), task("running", "running", 100), task("failed", "failed", 300),
    task("waiting-late", "awaiting_input", 350), task("unread-old", "completed", 50), task("waiting-early", "awaiting_input", 200),
    task("seen", "completed", 10), { ...task("mission", "failed", 1), sessionId: undefined },
  ];
  const items = attentionItems(tasks, { seen: 10 });
  assert.deepEqual(items.map((item) => [item.sessionId, item.status]), [
    ["waiting-early", "waiting"], ["waiting-late", "waiting"], ["failed", "failed"], ["unread-old", "unread"], ["unread-new", "unread"],
  ]);
  assert.equal(items[0].since, 200);
});

test("ten concurrent sessions keep a stable order and the newest task per session wins", () => {
  const tasks = Array.from({ length: 10 }, (_, index) => task("s" + index, index % 3 === 0 ? "awaiting_input" : index % 3 === 1 ? "failed" : "completed", 1000 - index * 10));
  tasks.push(task("s1", "completed", 5), task("s2", "running", 2000));
  const latest = tasksBySession(tasks);
  assert.equal(latest.size, 10);
  assert.equal(latest.get("s2").state, "running", "a newer row replaces an older one");
  const items = attentionItems(tasks, {});
  assert.equal(items.length, 9, "the running session is not an attention item");
  assert.deepEqual(items.map((item) => item.status), ["waiting", "waiting", "waiting", "waiting", "failed", "failed", "failed", "unread", "unread"]);
  assert.deepEqual(items.filter((item) => item.status === "waiting").map((item) => item.sessionId), ["s9", "s6", "s3", "s0"]);
});

test("the next jump skips the current session and wraps around", () => {
  const items = attentionItems([task("a", "awaiting_input", 1), task("b", "failed", 2), task("c", "completed", 3)], {});
  assert.equal(nextAttention(items, undefined).sessionId, "a");
  assert.equal(nextAttention(items, "elsewhere").sessionId, "a");
  assert.equal(nextAttention(items, "a").sessionId, "b");
  assert.equal(nextAttention(items, "c").sessionId, "a");
  assert.equal(nextAttention(items.slice(0, 1), "a"), undefined, "only the current session needs attention");
  assert.equal(nextAttention([], "a"), undefined);
});

test("seen timestamps only move forward, survive a storage round trip and stay bounded", () => {
  const seen = { a: 10 };
  assert.equal(markSeen(seen, [task("a", "completed", 9)]), seen, "an older update changes nothing");
  const next = markSeen(seen, [task("a", "completed", 12), task("b", "failed", 3), { sessionId: undefined, updatedAt: 99 }]);
  assert.deepEqual(next, { a: 12, b: 3 });
  assert.deepEqual(parseSeen(JSON.stringify(next)), next);
  assert.equal(parseSeen("not json"), undefined);
  assert.equal(parseSeen("[1,2]"), undefined);
  assert.deepEqual(parseSeen(JSON.stringify({ a: 1, b: "x" })), { a: 1 });
  const many = Object.fromEntries(Array.from({ length: 800 }, (_, index) => ["s" + index, index]));
  const pruned = pruneSeen(many);
  assert.equal(Object.keys(pruned).length, 500);
  assert.equal(pruned.s799, 799, "the newest entries are kept");
  assert.equal(pruned.s0, undefined);
});

test("wait labels are compact in both languages", () => {
  const now = 10 * 86_400_000;
  assert.equal(waitLabel(now - 10_000, now, "en"), "now");
  assert.equal(waitLabel(now - 4 * 60_000, now, "en"), "4m");
  assert.equal(waitLabel(now - 3 * 3_600_000, now, "zh"), "3 小时");
  assert.equal(waitLabel(now - 2 * 86_400_000, now, "en"), "2d");
  assert.equal(waitLabel(now + 5_000, now, "zh"), "刚刚", "clock skew never shows a negative wait");
});

test("every attention string exists in Chinese and English", () => {
  const zh = attentionCopy("zh");
  const en = attentionCopy("en");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zh.status).sort(), Object.keys(en.status).sort());
  for (const [key, value] of Object.entries(en)) {
    if (typeof value === "function") assert.notEqual(value(3), zh[key](3), key);
    else if (typeof value === "string") {
      assert.notEqual(value, zh[key], key);
      assert.match(zh[key], /[㐀-鿿]/, key);
    }
  }
  for (const key of Object.keys(en.status)) assert.match(zh.status[key], /[㐀-鿿]/, key);
});
