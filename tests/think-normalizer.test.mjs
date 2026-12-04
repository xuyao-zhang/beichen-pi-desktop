import assert from "node:assert/strict";
import test from "node:test";
import {
  createInlineThinkStreamParser,
  createTrigramDegenerationDetector,
  detectTrigramDegeneration,
  extractInlineThinkText,
  normalizeInlineThinkBlocks,
} from "../resources/pi-extensions/think-normalizer.ts";
import { transformContextForMode } from "../resources/pi-extensions/context-modes.ts";
import { createLiveMessageStore } from "../src/streaming/liveMessageStore.ts";
import { reasoningDispositionForMessage, thinkingBlocksFromContent } from "../src/reasoningView.ts";

function fakeScheduler() {
  let next = 1;
  const frames = new Map();
  const timeouts = new Map();
  return {
    frame: (cb) => { const id = next++; frames.set(id, cb); return id; },
    cancelFrame: (id) => frames.delete(id),
    timeout: (cb) => { const id = next++; timeouts.set(id, cb); return id; },
    cancelTimeout: (id) => timeouts.delete(id),
    runFrame() { const list = [...frames.values()]; frames.clear(); for (const cb of list) cb(); },
  };
}

test("extractInlineThinkText handles <think>, <thought>, and <|thought|> while ignoring code blocks", () => {
  const sample = [
    "<think>Inspect auth module first.</think>",
    "Here is an example:",
    "```xml",
    "<think>this is literal code, not thinking</think>",
    "```",
    "Inline `<thought>also literal</thought>` and ``<|thought|>still literal</|thought|>``.",
    "<|thought|>Verify edge case.</|thought|>",
    "Final answer.",
  ].join("\n");

  const extracted = extractInlineThinkText(sample);
  assert.equal(extracted.changed, true);
  assert.equal(extracted.degeneration, null);
  const thinking = extracted.segments.filter((s) => s.type === "thinking").map((s) => s.text);
  const text = extracted.segments.filter((s) => s.type === "text").map((s) => s.text).join("\n");
  assert.deepEqual(thinking, ["Inspect auth module first.", "Verify edge case."]);
  assert.match(text, /<think>this is literal code, not thinking<\/think>/);
  assert.match(text, /`<thought>also literal<\/thought>`/);
  assert.match(text, /Final answer\./);
});

test("streaming parser handles chunk boundaries split mid-tag and mid-fence", () => {
  const parser = createInlineThinkStreamParser();
  const chunks = ["<th", "ink>step ", "1\n```ts\n</th", "ink>\n```\nstep 2</th", "ink>\nAnswer ", "with `<think>` literal"];
  let thinking = "";
  let text = "";
  for (const chunk of chunks) {
    for (const ev of parser.push(chunk)) {
      if (ev.kind === "thinking") thinking += ev.delta;
      if (ev.kind === "text") text += ev.delta;
    }
  }
  for (const ev of parser.finalize()) {
    if (ev.kind === "thinking") thinking += ev.delta;
    if (ev.kind === "text") text += ev.delta;
  }
  assert.equal(parser.sawThinking, true);
  assert.match(thinking, /step 1/);
  assert.match(thinking, /<\/think>/);
  assert.match(thinking, /step 2/);
  assert.match(text, /Answer with `<think>` literal/);
});

test("unclosed <think> closes gracefully without losing partial reasoning", () => {
  const extracted = extractInlineThinkText("<thought>Partial step one\nPartial step two");
  assert.equal(extracted.changed, true);
  assert.equal(extracted.closedGracefully, true);
  assert.deepEqual(extracted.segments, [{ type: "thinking", text: "Partial step one\nPartial step two" }]);
});

test("normalizeInlineThinkBlocks activates ghost and quantum transforms identically to cloud models", () => {
  const localMsg = {
    role: "assistant",
    content: [{
      type: "text",
      text: "<think>Explore file layout.\nRoot cause verified: wrong port.\nTherefore update config.</think>\nUpdated port to 8080.",
    }],
  };

  const normalized = normalizeInlineThinkBlocks(localMsg);
  assert.equal(normalized.content[0].type, "thinking");
  assert.equal(normalized.content[1].type, "text");
  assert.equal(normalized.content[1].text, "Updated port to 8080.");

  const history = [
    { role: "user", content: "fix port" },
    localMsg,
    { role: "user", content: "next task" },
  ];

  const ghosted = transformContextForMode("ghost", history);
  assert.deepEqual(ghosted[1].content, [{ type: "text", text: "Updated port to 8080." }]);

  const quantized = transformContextForMode("quantum", history);
  assert.equal(quantized[1].content[0].type, "text");
  assert.match(quantized[1].content[0].text, /^<reasoning_digest>[\s\S]*Root cause verified[\s\S]*<\/reasoning_digest>$/);
  assert.equal(quantized[1].content[1].text, "Updated port to 8080.");

  // Reasoning view also recognizes inline think tags
  assert.equal(thinkingBlocksFromContent(localMsg.content).length, 1);
  assert.equal(reasoningDispositionForMessage(localMsg.content, "ghost", true)?.kind, "deleted");
});

test("O(1) 3-gram degeneration breaker catches English and Chinese repetition spirals without dropping valid partial output", () => {
  const enLoop = "First inspect package.json and verify scripts. " + "Wait let me check again carefully. ".repeat(8);
  const enHit = detectTrigramDegeneration(enLoop, "thinking");
  assert.ok(enHit, "English spiral should trigger");
  assert.equal(enHit.kind, "trigram-repeat");

  const zhLoop = "先读取配置文件并确认端口。" + "让我再重新核对一遍这个配置项。".repeat(8);
  const zhHit = detectTrigramDegeneration(zhLoop, "thinking");
  assert.ok(zhHit, "Chinese spiral should trigger");
  assert.equal(zhHit.kind, "trigram-repeat");

  // Streaming parser closes degenerate thinking gracefully and still lets valid final answer through
  const parser = createInlineThinkStreamParser({ thinkingRepeatThreshold: 3 });
  const events = [
    ...parser.push("<think>Valid initial plan. "),
    ...parser.push("Check the file again now. ".repeat(10)),
    ...parser.push("</think>\nHere is the final answer."),
    ...parser.finalize(),
  ];
  assert.ok(events.some((e) => e.kind === "degeneration"));
  const thinking = events.filter((e) => e.kind === "thinking").map((e) => e.delta).join("");
  const text = events.filter((e) => e.kind === "text").map((e) => e.delta).join("");
  assert.match(thinking, /Valid initial plan/);
  assert.ok(thinking.length < 300, "degenerate tail was capped");
  assert.match(text, /Here is the final answer\./);

  // Soft thinking char budget closure
  const capped = extractInlineThinkText(`<think>${"a ".repeat(400)}</think>\nDone.`, {
    detectDegeneration: true,
    maxThinkingChars: 60,
    thinkingRepeatThreshold: 99,
  });
  assert.equal(capped.degeneration?.kind, "budget-exceeded");
  assert.equal(capped.segments.find((s) => s.type === "text")?.text, "Done.");

  // Normal varied text never triggers detector
  const detector = createTrigramDegenerationDetector("text");
  assert.equal(detector.push("One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen."), null);
  assert.equal(detector.flush(), null);
});

test("liveMessageStore extracts streaming inline <think> into thinking blocks and flags degeneration", () => {
  const scheduler = fakeScheduler();
  const store = createLiveMessageStore(scheduler);
  const shapes = [];
  store.onShape((s) => shapes.push(s && { hasThinking: s.hasThinking }));

  store.start({ role: "assistant", content: [], timestamp: 100 });
  store.push({ type: "text_delta", contentIndex: 0, delta: "<thi" });
  store.push({ type: "text_delta", contentIndex: 0, delta: "nk>checking code" });
  scheduler.runFrame();

  assert.equal(shapes.at(-1)?.hasThinking, true);
  assert.equal(store.getSnapshot().content[0].type, "thinking");
  assert.equal(store.getSnapshot().content[0].thinking, "checking code");

  store.push({ type: "text_delta", contentIndex: 0, delta: "</think>\nAll clear." });
  scheduler.runFrame();
  assert.deepEqual(store.getSnapshot().content, [
    { type: "thinking", thinking: "checking code" },
    { type: "text", text: "All clear." },
  ]);

  // Code-fenced <think> does NOT become a thinking block
  store.start({ role: "assistant", content: [], timestamp: 200 });
  store.push({ type: "text_delta", contentIndex: 0, delta: "```html\n<think>literal</think>\n```" });
  scheduler.runFrame();
  assert.equal(store.getShape()?.hasThinking, false);
  assert.deepEqual(store.getSnapshot().content, [{ type: "text", text: "```html\n<think>literal</think>\n```" }]);
});
