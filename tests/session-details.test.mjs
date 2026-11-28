import assert from "node:assert/strict";
import test from "node:test";
import { sessionTelemetry } from "../src/sessionDetails/sessionTelemetry.ts";
import { formatActiveTime, sessionDetailsCopy } from "../src/sessionDetails/sessionDetailsCopy.ts";

const call = (name, args) => ({ type: "toolCall", id: `${name}-${JSON.stringify(args).length}`, name, arguments: args });

test("telemetry counts the session's prompts, tool calls by kind, failures and the files its edit tools changed", () => {
  const start = Date.UTC(2026, 10, 28, 9, 0, 0);
  const messages = [
    { role: "user", content: "Refactor the parser", timestamp: start },
    { role: "assistant", timestamp: start + 5_000, content: [
      call("read", { path: "src/parser.ts" }), call("grep", { pattern: "parse(" }), call("bash", { command: "npm test" }),
    ] },
    { role: "toolResult", toolName: "bash", isError: true, content: "1 failing", timestamp: start + 9_000 },
    { role: "assistant", timestamp: start + 60_000, content: [
      call("edit", { path: "src\\parser.ts", edits: [] }),
      call("apply_patch", { patch: "*** Begin Patch\n*** Update File: src/lexer.ts\n@@\n-a\n+b\n*** Add File: src/new.ts\n+x\n*** Update File: src/old.ts\n*** Move to: src/renamed.ts\n*** End Patch" }),
      call("multi_edit", { files: [{ path: "src/lexer.ts", edits: [] }, { path: "README.md", edits: [] }] }),
      call("write", { path: "SRC/Parser.ts", content: "" }),
    ] },
    { role: "assistant", stopReason: "aborted", timestamp: start + 125_000, content: [{ type: "text", text: "Stopped." }] },
    { role: "user", content: "Try again", timestamp: start + 130_000 },
  ];
  const stats = { sessionId: "s-1", userMessages: 2, assistantMessages: 3, toolCalls: 7, toolResults: 7, totalMessages: 6,
    tokens: { input: 1200, output: 340, cacheRead: 800, cacheWrite: 100, total: 2440 }, cost: 0.0123,
    contextUsage: { tokens: 3000, contextWindow: 128000, percent: 2.34 } };
  const telemetry = sessionTelemetry(messages, stats);
  assert.equal(telemetry.prompts, 2);
  assert.equal(telemetry.replies, 3);
  assert.equal(telemetry.toolCalls, 7);
  assert.equal(telemetry.toolFailures, 1);
  assert.deepEqual(telemetry.toolKinds, [{ kind: "read", count: 1 }, { kind: "search", count: 1 }, { kind: "test", count: 1 }, { kind: "edit", count: 4 }]);
  // First-touch order, case-insensitive and slash-normalised (Windows paths), patch moves included.
  assert.deepEqual(telemetry.editedFiles, ["src/parser.ts", "src/lexer.ts", "src/new.ts", "src/old.ts", "src/renamed.ts", "README.md"]);
  assert.equal(telemetry.stopped, 1);
  assert.equal(telemetry.startedAt, start);
  assert.equal(telemetry.lastActivityAt, start + 130_000);
  assert.deepEqual(telemetry.context, { tokens: 3000, window: 128000, percent: 2.34 });
  assert.equal(telemetry.cost, 0.0123);
  assert.deepEqual(telemetry.tokens, stats.tokens);
});

test("telemetry without statistics or messages is empty, and Pi's counts win when the transcript is partial", () => {
  const empty = sessionTelemetry([], null);
  assert.deepEqual([empty.prompts, empty.toolCalls, empty.editedFiles.length, empty.tokens, empty.context, empty.startedAt], [0, 0, 0, undefined, undefined, undefined]);
  // A compacted transcript holds fewer messages than Pi counted.
  const compacted = sessionTelemetry([{ role: "user", content: "after compaction" }], { sessionId: "s", userMessages: 9, assistantMessages: 9, toolCalls: 40,
    toolResults: 40, totalMessages: 58, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: 0,
    contextUsage: { tokens: null, contextWindow: 200000, percent: null } });
  assert.equal(compacted.prompts, 9);
  assert.equal(compacted.toolCalls, 40);
  assert.equal(compacted.context, undefined, "unknown context use is not shown as zero");
});

test("Session Details copy is in parity and durations read naturally", () => {
  const shape = (value) => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item]));
  assert.deepEqual(shape(sessionDetailsCopy("zh")), shape(sessionDetailsCopy("en")));
  const en = sessionDetailsCopy("en");
  assert.equal(formatActiveTime(en, 20_000), "less than a minute");
  assert.equal(formatActiveTime(en, 12 * 60_000), "12 min");
  assert.equal(formatActiveTime(en, 135 * 60_000), "2 h 15 min");
  assert.equal(formatActiveTime(sessionDetailsCopy("zh"), 135 * 60_000), "2 小时 15 分钟");
  for (const [key, value] of Object.entries(en)) {
    const sample = typeof value === "function" ? value(3, 4) : value;
    assert.doesNotMatch(String(sample), /[一-鿿]/, key);
  }
});
