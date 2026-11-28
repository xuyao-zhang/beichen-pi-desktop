import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createRendererEventCoalescer, trimPartial } = require("../electron/workbench/renderer-event-coalescer.cjs");

function harness(options = {}) {
  let now = 0;
  let next = 1;
  const timers = new Map();
  const sent = [];
  const coalescer = createRendererEventCoalescer((channel, payload) => sent.push([channel, payload]), {
    now: () => now,
    setTimer: (callback, ms) => { const id = next++; timers.set(id, { callback, at: now + ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    ...options,
  });
  const advance = (ms) => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  };
  return { coalescer, sent, advance, timers };
}

const update = (id, text) => ({ type: "tool_execution_update", toolCallId: id, toolName: "powershell", partialResult: { content: [{ type: "text", text }] } });
const texts = (sent) => sent.map(([, payload]) => payload.type === "tool_execution_update" ? `${payload.toolCallId}:${payload.partialResult.content[0].text}` : payload.type);

test("a burst of accumulated updates reaches the renderer at most once per interval, newest output wins", () => {
  const { coalescer, sent, advance } = harness();
  coalescer.send("pi:event", update("a", "1"));
  for (let index = 2; index <= 50; index++) coalescer.send("pi:event", update("a", "1".repeat(index)));
  assert.deepEqual(texts(sent), ["a:1"], "the first update is immediate");
  advance(100);
  assert.deepEqual(texts(sent), ["a:1", `a:${"1".repeat(50)}`]);
  advance(1000);
  assert.equal(sent.length, 2, "nothing more is sent once the burst ends");
});

test("other events flush pending updates first so the renderer keeps the original order", () => {
  const { coalescer, sent, advance, timers } = harness();
  coalescer.send("pi:event", update("a", "x"));
  coalescer.send("pi:event", update("a", "xy"));
  coalescer.send("pi:event", update("b", "q"));
  coalescer.send("pi:event", { type: "tool_execution_end", toolCallId: "a", result: { content: [{ type: "text", text: "xyz" }] } });
  coalescer.send("backend:status", { state: "ready" });
  assert.deepEqual(texts(sent.slice(0, 4)), ["a:x", "a:xy", "b:q", "tool_execution_end"], "pending updates go out before the end");
  assert.deepEqual(sent[4], ["backend:status", { state: "ready" }]);
  assert.equal(timers.size, 0, "the flush cancelled the pending timer");
  advance(500);
  assert.equal(sent.length, 5);
});

test("main-process observers are unaffected: only the renderer copy is trimmed", () => {
  const big = "x".repeat(200_000);
  const payload = update("a", big);
  const { coalescer, sent } = harness({ textLimit: 64 * 1024 });
  coalescer.send("pi:event", payload);
  assert.equal(payload.partialResult.content[0].text.length, 200_000, "the original event object is not modified");
  const forwarded = sent[0][1].partialResult;
  assert.equal(forwarded.content[0].text.length, 64 * 1024);
  assert.equal(forwarded.rendererOmittedCharacters, 200_000 - 64 * 1024);
  assert.equal(trimPartial({ content: [{ type: "text", text: "short" }] }, 10).rendererOmittedCharacters, undefined);
  assert.equal(trimPartial("plain", 1), "plain");
});

test("dispose drops pending updates (the backend is gone)", () => {
  const { coalescer, sent, advance } = harness();
  coalescer.send("pi:event", update("a", "1"));
  coalescer.send("pi:event", update("a", "12"));
  coalescer.dispose();
  advance(1000);
  assert.deepEqual(texts(sent), ["a:1"]);
  assert.equal(coalescer.pendingCount, 0);
});
