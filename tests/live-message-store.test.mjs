import assert from "node:assert/strict";
import test from "node:test";
import { applyAssistantStreamEvent } from "../src/liveMessage.ts";
import { createLiveMessageStore } from "../src/streaming/liveMessageStore.ts";
import { createToolUpdateBatcher } from "../src/streaming/toolUpdateBatcher.ts";

function fakeScheduler() {
  let next = 1;
  const frames = new Map();
  const timeouts = new Map();
  return {
    frames, timeouts,
    frame: (callback) => { const id = next++; frames.set(id, callback); return id; },
    cancelFrame: (id) => frames.delete(id),
    timeout: (callback) => { const id = next++; timeouts.set(id, callback); return id; },
    cancelTimeout: (id) => timeouts.delete(id),
    runFrame() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(); },
    runTimeouts() { const pending = [...timeouts.values()]; timeouts.clear(); for (const callback of pending) callback(); },
  };
}

const assistantStart = (timestamp = 1) => ({ role: "assistant", content: [], timestamp });

test("hundreds of deltas publish one snapshot per animation frame", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  let notified = 0;
  store.subscribe(() => notified++);
  store.start(assistantStart());
  const afterStart = store.publishes;
  let expected = "";
  for (let index = 0; index < 500; index++) {
    const delta = `w${index} `;
    expected += delta;
    store.push({ type: "text_delta", contentIndex: 0, delta });
  }
  assert.equal(store.publishes, afterStart, "nothing is published between frames");
  assert.equal(scheduler.frames.size, 1, "one frame is requested for the whole burst");
  scheduler.runFrame();
  assert.equal(store.publishes, afterStart + 1);
  assert.equal(notified, afterStart + 1);
  assert.deepEqual(store.getSnapshot().content, [{ type: "text", text: expected }]);
  assert.equal(scheduler.timeouts.size, 0, "the fallback timer is cancelled by the frame");
});

test("published snapshots are immutable while later deltas arrive", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  store.start(assistantStart());
  store.push({ type: "thinking_delta", contentIndex: 0, delta: "plan" });
  scheduler.runFrame();
  const first = store.getSnapshot();
  store.push({ type: "thinking_delta", contentIndex: 0, delta: " more" });
  scheduler.runFrame();
  assert.equal(first.content[0].thinking, "plan");
  assert.equal(store.getSnapshot().content[0].thinking, "plan more");
  assert.notEqual(store.getSnapshot(), first);
});

test("batched application matches the per-delta reducer for any flush points", () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 40; round++) {
    const events = [{ type: "thinking_start", contentIndex: 0 }];
    // Pi streams one JSON object per tool call in order; its chunks are spread between other deltas.
    let toolChunks = [];
    for (let index = 0; index < 60; index++) {
      const roll = random();
      if (roll < 0.35) events.push({ type: "thinking_delta", contentIndex: 0, delta: `t${index}` });
      else if (roll < 0.7) events.push({ type: "text_delta", contentIndex: 1, delta: `x${index} ` });
      else if (roll < 0.78 && !toolChunks.length) {
        events.push({ type: "toolcall_start", contentIndex: 2, id: `call-${index}`, toolName: "read" });
        const json = JSON.stringify({ path: `src/file-${index}.ts`, offset: index, limit: 40 });
        toolChunks = [json.slice(0, 7), json.slice(7, 19), json.slice(19)];
      } else if (roll < 0.9 && toolChunks.length) events.push({ type: "toolcall_delta", contentIndex: 2, delta: toolChunks.shift() });
      else events.push({ type: "text_end", contentIndex: 1, content: `final ${index}` });
    }
    while (toolChunks.length) events.push({ type: "toolcall_delta", contentIndex: 2, delta: toolChunks.shift() });
    events.push({ type: "thinking_end", contentIndex: 0, content: "settled" });
    let reduced = applyAssistantStreamEvent(null, undefined);
    reduced = { ...reduced, timestamp: 5 };
    const scheduler = fakeScheduler();
    const store = createLiveMessageStore(scheduler);
    store.start(assistantStart(5));
    for (const event of events) {
      reduced = applyAssistantStreamEvent(reduced, event);
      store.push(event);
      if (random() < 0.2) scheduler.runFrame();
    }
    scheduler.runFrame();
    assert.deepEqual(store.getSnapshot().content, reduced.content, `round ${round}`);
  }
});

test("tool arguments are parsed once per frame and the final tool call wins", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  store.start(assistantStart());
  store.push({ type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "edit" });
  store.push({ type: "toolcall_delta", contentIndex: 0, delta: '{"path":"src/a.ts",' });
  store.push({ type: "toolcall_delta", contentIndex: 0, delta: '"line":3}' });
  const parse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => { parses++; return parse(...args); };
  try {
    scheduler.runFrame();
  } finally {
    JSON.parse = parse;
  }
  assert.equal(parses, 1, "two deltas, one parse");
  assert.deepEqual(store.getSnapshot().content[0].arguments, { path: "src/a.ts", line: 3 });
  store.push({ type: "toolcall_end", contentIndex: 0, toolCall: { type: "toolCall", id: "call-1", name: "edit", arguments: { path: "src/b.ts" } } });
  scheduler.runFrame();
  assert.deepEqual(store.getSnapshot().content[0], { type: "toolCall", id: "call-1", name: "edit", arguments: { path: "src/b.ts" } });
});

test("the shell hears about shape changes only: start, first reasoning, end", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  const shapes = [];
  store.onShape((shape) => shapes.push(shape && { timestamp: shape.message.timestamp, hasThinking: shape.hasThinking }));
  store.start(assistantStart(42));
  assert.deepEqual(shapes, [{ timestamp: 42, hasThinking: false }], "start is reported synchronously");
  for (let index = 0; index < 20; index++) store.push({ type: "text_delta", contentIndex: 1, delta: "a" });
  scheduler.runFrame();
  assert.equal(shapes.length, 1, "text deltas do not change the shape");
  store.push({ type: "thinking_delta", contentIndex: 0, delta: "why" });
  scheduler.runFrame();
  assert.deepEqual(shapes.at(-1), { timestamp: 42, hasThinking: true });
  for (let index = 0; index < 20; index++) store.push({ type: "thinking_delta", contentIndex: 0, delta: "b" });
  scheduler.runFrame();
  assert.equal(shapes.length, 2);
  const last = store.getSnapshot();
  store.push({ type: "text_delta", contentIndex: 1, delta: "dropped" });
  store.clear();
  assert.equal(shapes.at(-1), null, "end is reported synchronously so it batches with the final message");
  assert.equal(scheduler.frames.size, 0, "pending work is cancelled");
  assert.equal(store.getSnapshot(), last, "the row being removed keeps its last content for the same render");
  assert.equal(store.getShape(), null);
});

test("a hidden window still flushes through the fallback timer", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  store.start(assistantStart());
  store.push({ type: "text_delta", contentIndex: 0, delta: "background" });
  scheduler.runTimeouts();
  assert.equal(store.getSnapshot().content[0].text, "background");
  assert.equal(scheduler.frames.size, 0, "the frame request is cancelled by the timer flush");
});

test("deltas without message_start still assemble an assistant message, with usage", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  const shapes = [];
  store.onShape((shape) => shapes.push(shape));
  store.push({ type: "text_delta", contentIndex: 0, delta: "hi" }, { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5 });
  scheduler.runFrame();
  assert.equal(store.getSnapshot().role, "assistant");
  assert.equal(store.getSnapshot().content[0].text, "hi");
  assert.equal(store.getSnapshot().usage.output, 2);
  assert.equal(shapes.length, 1);
});

test("tool partial results reach state at most once per interval, newest wins and the end drops a stale partial", () => {
  let now = 0;
  const timers = new Map();
  let next = 1;
  const applied = [];
  const batcher = createToolUpdateBatcher((updates) => applied.push(Object.fromEntries(updates)), 100, {
    now: () => now,
    timeout: (callback, ms) => { const id = next++; timers.set(id, { callback, at: now + ms }); return id; },
    cancel: (id) => timers.delete(id),
  });
  const advance = (ms) => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  };
  batcher.push("a", "1");
  assert.deepEqual(applied, [{ a: "1" }], "the first update shows at once");
  batcher.push("a", "12");
  batcher.push("b", "x");
  batcher.push("a", "123");
  assert.equal(applied.length, 1);
  advance(99);
  assert.equal(applied.length, 1);
  advance(1);
  assert.deepEqual(applied[1], { a: "123", b: "x" }, "one update with the newest partial per tool");
  batcher.push("a", "1234");
  batcher.drop("a");
  advance(200);
  assert.equal(applied.length, 2, "a dropped partial never overwrites the final result");
  batcher.push("b", "xy");
  assert.deepEqual(applied.at(-1), { b: "xy" }, "after an idle interval the next update is immediate");
  batcher.push("b", "xyz");
  batcher.cancel();
  advance(200);
  assert.equal(applied.length, 3, "a cancelled batch (new turn, restart) is never applied");
});
