import assert from "node:assert/strict";
import test from "node:test";
import {
  clampMenuPosition, describeRunError, EMPTY_STEERING_QUEUE, formatCharacterCount, formatTokens, isStoppedMessage, mergeQueuedIntoDraft,
  nextMenuIndex, parseCompactCommand, queuedCount, sessionLineage, steeringQueueFromEvent, transcriptRowForEntry,
} from "../src/sessionControlsState.ts";
import { sessionControlsCopy } from "../src/sessionControlsCopy.ts";
import { matchWorkbenchSessionNodes } from "../src/workbenchState.ts";
import { createConversationRows } from "../src/transcript/conversationRows.ts";
import { buildConversationEntries } from "../src/reasoningView.ts";

test("session lineage walks listed parents from the current session and survives cycles", () => {
  const sessions = [
    { id: "root" }, { id: "child", parentSessionId: "root" }, { id: "grandchild", parentSessionId: "child" },
    { id: "sibling", parentSessionId: "root" }, { id: "orphan", parentSessionId: "missing" },
    { id: "loop-a", parentSessionId: "loop-b" }, { id: "loop-b", parentSessionId: "loop-a" },
  ];
  assert.deepEqual([...sessionLineage(sessions, "grandchild")], ["grandchild", "child", "root"]);
  assert.deepEqual([...sessionLineage(sessions, "orphan")], ["orphan"]);
  assert.deepEqual([...sessionLineage(sessions, "loop-a")], ["loop-a", "loop-b"]);
  assert.equal(sessionLineage(sessions, undefined).size, 0);
  assert.equal(sessionLineage(sessions, "unlisted").size, 0);
});

test("queue updates keep only real text, cap size and restore drafts ahead of the composer", () => {
  assert.equal(steeringQueueFromEvent(null), EMPTY_STEERING_QUEUE);
  assert.equal(steeringQueueFromEvent({ type: "queue_update", steering: [], followUp: [] }), EMPTY_STEERING_QUEUE);
  const queue = steeringQueueFromEvent({ steering: ["Use the fixture", "", 7, "  "], followUp: ["Then summarize"] });
  assert.deepEqual(queue, { steering: ["Use the fixture"], followUp: ["Then summarize"] });
  assert.equal(queuedCount(queue), 2);
  const long = steeringQueueFromEvent({ steering: Array.from({ length: 50 }, (_, index) => "x".repeat(index === 0 ? 5000 : 1)) });
  assert.equal(long.steering.length, 32);
  assert.equal(long.steering[0].length, 4000);
  assert(long.steering[0].endsWith("…"));
  assert.equal(mergeQueuedIntoDraft(queue, "current draft"), "Use the fixture\n\nThen summarize\n\ncurrent draft");
  assert.equal(mergeQueuedIntoDraft(queue, "   "), "Use the fixture\n\nThen summarize");
});

test("history jumps resolve native entries to rendered rows on the active branch only", () => {
  const user = { role: "user", content: [{ type: "text", text: "find cobalt" }], timestamp: 10 };
  const assistant = { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read" }], timestamp: 11 };
  const later = { role: "user", content: [{ type: "text", text: "later" }], timestamp: 13 };
  const tree = {
    sessionId: "s", leafId: "u2",
    nodes: [
      { id: "m", parentId: null, role: "model_change", text: "", timestamp: "" },
      { id: "u1", parentId: "m", role: "user", text: "find cobalt", timestamp: "", messageTimestamp: 10 },
      { id: "a1", parentId: "u1", role: "assistant", text: "", timestamp: "", messageTimestamp: 11 },
      { id: "r1", parentId: "a1", role: "toolResult", text: "tool output", timestamp: "", messageTimestamp: 12 },
      { id: "c1", parentId: "r1", role: "compaction", text: "summary", timestamp: "" },
      { id: "u2", parentId: "c1", role: "user", text: "later", timestamp: "", messageTimestamp: 13 },
      { id: "abandoned", parentId: "a1", role: "user", text: "old branch", timestamp: "", messageTimestamp: 99 },
    ],
  };
  const messages = [user, assistant, later];
  const nodes = matchWorkbenchSessionNodes(messages, tree);
  const { rows } = createConversationRows(messages.map((message) => ({ message, thinkingOnly: false, contextSettled: true })));
  const list = rows.map((row) => ({ id: row.id, message: row.value.entry.message }));
  assert.equal(transcriptRowForEntry("u1", tree, list, nodes), rows[0].id);
  assert.equal(transcriptRowForEntry("r1", tree, list, nodes), rows[1].id, "tool results reveal the owning assistant turn");
  assert.equal(transcriptRowForEntry("c1", tree, list, nodes), rows[1].id, "compaction markers reveal the nearest earlier row");
  assert.equal(transcriptRowForEntry("u2", tree, list, nodes), rows[2].id);
  assert.equal(transcriptRowForEntry("m", tree, list, nodes), rows[0].id, "a root-level match lands on the first row");
  assert.equal(transcriptRowForEntry("abandoned", tree, list, nodes), undefined);
  assert.equal(transcriptRowForEntry("u1", null, list, nodes), undefined);
});

test("compact, stop and formatting helpers follow the visible contracts", () => {
  assert.deepEqual(parseCompactCommand("/compact"), {});
  assert.deepEqual(parseCompactCommand("  /COMPACT   keep the failing test names  "), { instructions: "keep the failing test names" });
  assert.deepEqual(parseCompactCommand("/compact\nline one\nline two"), { instructions: "line one\nline two" });
  assert.equal(parseCompactCommand("/compaction"), undefined);
  assert.equal(parseCompactCommand("please /compact"), undefined);
  assert.equal(parseCompactCommand("/compact " + "x".repeat(3000)).instructions.length, 2000);
  assert.equal(isStoppedMessage({ role: "assistant", stopReason: "aborted" }), true);
  assert.equal(isStoppedMessage({ role: "assistant", stopReason: "error" }), false);
  assert.equal(isStoppedMessage({ role: "user", stopReason: "aborted" }), false);
  assert.equal(formatCharacterCount(12345.7, "en"), "12,345");
  assert.equal(formatCharacterCount(-4, "zh"), "0");
  assert.equal(formatTokens(950, "en"), "950");
  assert.equal(formatTokens(15_400, "en"), "15.4K");
  assert.equal(formatTokens(undefined, "en"), undefined);
  assert.equal(formatTokens(Number.NaN, "zh"), undefined);
});

test("menu navigation wraps, jumps and stays inside the viewport", () => {
  assert.equal(nextMenuIndex(-1, "ArrowDown", 2), 0);
  assert.equal(nextMenuIndex(1, "ArrowDown", 2), 0);
  assert.equal(nextMenuIndex(0, "ArrowUp", 2), 1);
  assert.equal(nextMenuIndex(0, "End", 3), 2);
  assert.equal(nextMenuIndex(2, "Home", 3), 0);
  assert.equal(nextMenuIndex(1, "a", 3), 1);
  assert.equal(nextMenuIndex(0, "ArrowDown", 0), -1);
  assert.deepEqual(clampMenuPosition(1190, 790, 200, 80, 1200, 800), { left: 992, top: 712 });
  assert.deepEqual(clampMenuPosition(-20, -5, 200, 80, 1200, 800), { left: 8, top: 8 });
});

test("every session control string exists in Chinese and English", () => {
  const zh = sessionControlsCopy("zh");
  const en = sessionControlsCopy("en");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zh.roles).sort(), Object.keys(en.roles).sort());
  for (const [key, value] of Object.entries(en)) {
    if (typeof value === "function") {
      const sample = value.length === 2 ? [value("1", "2"), zh[key]("1", "2")] : [value(3), zh[key](3)];
      assert(sample.every((text) => typeof text === "string" && text.length > 0), key);
      assert.notEqual(sample[0], sample[1], key + " is translated");
    } else if (typeof value === "string") {
      assert(value.length > 0 && zh[key].length > 0, key);
      assert.notEqual(value, zh[key], key + " is translated");
      assert.match(zh[key], /[㐀-鿿]/, key + " has Chinese copy");
    }
  }
});

test("run-control failures become bilingual copy without the IPC wrapper", () => {
  const ipc = (message) => new Error("Error invoking remote method 'workbench:prompt': Error: " + message);
  assert.equal(describeRunError(ipc("消息发送已取消"), "en"), sessionControlsCopy("en").sendCancelled);
  assert.equal(describeRunError(ipc("正在停止当前运行"), "zh"), sessionControlsCopy("zh").stopInProgress);
  assert.equal(describeRunError(ipc("会话正在切换，请稍后"), "en"), sessionControlsCopy("en").sessionSwitching);
  assert.equal(describeRunError(ipc("请在当前回合结束后再切换模型或思考强度"), "en"), sessionControlsCopy("en").selectionBusy);
  assert.equal(describeRunError(new Error("Nothing to compact (session too small)"), "zh"), sessionControlsCopy("zh").compactNothing);
  assert.equal(describeRunError("Already compacted", "en"), sessionControlsCopy("en").compactAlready);
  assert.equal(describeRunError(new Error("Compaction cancelled"), "en"), sessionControlsCopy("en").compactCancelled);
  assert.equal(describeRunError(ipc("disk is full"), "en"), "disk is full", "unknown messages keep their text");
  assert.equal(describeRunError(undefined, "en"), "The action failed.");
  assert.equal(describeRunError({}, "zh"), "操作失败");
});

test("compaction summaries render as transcript rows only where branch summaries do", () => {
  const messages = [
    { role: "compactionSummary", summary: "## Goal\nkeep the notes", tokensBefore: 21_000, timestamp: 1 },
    { role: "user", content: [{ type: "text", text: "next" }], timestamp: 2 },
    { role: "compactionSummary", summary: "   ", timestamp: 3 },
  ];
  assert.deepEqual(buildConversationEntries(messages, false).map((entry) => entry.message.role), ["user"]);
  const entries = buildConversationEntries(messages, false, false, true);
  assert.deepEqual(entries.map((entry) => entry.message.role), ["compactionSummary", "user"], "blank summaries stay hidden");
  const { rows } = createConversationRows(entries);
  assert.equal(rows[0].estimatedHeight, 60);
});

test("local slash commands that cannot run keep the draft instead of reaching the model", async () => {
  const { blockedLocalCommand } = await import("../src/localCommandGuard.ts");
  const all = { attachments: false, sideChat: true, rewind: true, fork: true };
  assert.equal(blockedLocalCommand("/btw what is running?", all), undefined, "a runnable command passes through");
  assert.equal(blockedLocalCommand("explain /btw in prose", all), undefined, "only a leading command counts");
  assert.equal(blockedLocalCommand("/btwx", all), undefined);
  assert.deepEqual(blockedLocalCommand("/btw private question", { ...all, attachments: true }), { command: "btw", reason: "attachments" });
  assert.deepEqual(blockedLocalCommand("/BTW private", { ...all, sideChat: false }), { command: "btw", reason: "unavailable" });
  assert.deepEqual(blockedLocalCommand("  /rewind ", { ...all, rewind: false }), { command: "rewind", reason: "unavailable" });
  assert.equal(blockedLocalCommand("/rewind now", { ...all, rewind: false }), undefined, "/rewind takes no argument");
  assert.deepEqual(blockedLocalCommand("/fork", { ...all, fork: false, attachments: true }), { command: "fork", reason: "unavailable" });
  assert.deepEqual(blockedLocalCommand("/branch try-redis", { ...all, attachments: true }), { command: "branch", reason: "attachments" });
  const en = sessionControlsCopy("en");
  assert.match(en.commandUnavailable("btw"), /^\/btw is not available here, so nothing was sent/);
  assert.match(sessionControlsCopy("zh").commandAttachments("fork"), /运行 \/fork 前请先移除附件/);
});
