import assert from "node:assert/strict";
import { test } from "node:test";
import { TranscriptLayout } from "../src/transcript/transcriptLayout.ts";
import { createConversationRows } from "../src/transcript/conversationRows.ts";

function layout(...heights) {
  return new TranscriptLayout(heights.map((estimatedHeight, index) => ({ id: "row-" + index, estimatedHeight })));
}

test("the visible transcript uses real measured heights and exact pixel boundaries", () => {
  const deck = layout(20, 70, 30, 80);
  assert.deepEqual(deck.visible(25, 55, 0), { start: 1, end: 2 });
  assert.equal(deck.rowAt(90), 2);
  assert.equal(deck.totalHeight, 200);
  assert(deck.setMeasured("row-1", 102.75));
  assert.equal(deck.totalHeight, 232.75);
  assert.equal(deck.rowAt(122.74), 1);
  assert.equal(deck.rowAt(122.75), 2);
  assert(!deck.setMeasured("row-1", 102.8));
  assert.deepEqual(deck.visible(120, 20, 12), { start: 1, end: 3 });
});

test("an anchor survives inserts, previous tool expansion, row removal and invalid sizes", () => {
  const deck = layout(60, 60, 92, 50);
  const anchor = deck.anchor(137.5);
  assert.deepEqual(anchor, { id: "row-2", index: 2, offset: 17.5 });
  assert(deck.setMeasured("row-1", 720));
  assert.equal(deck.offset(anchor), 797.5);
  const refreshed = new TranscriptLayout([
    { id: "prepended", estimatedHeight: 24 },
    { id: "row-0", estimatedHeight: 60 },
    { id: "row-1", estimatedHeight: 60 },
    { id: "row-2", estimatedHeight: 5 },
  ], new Map([["row-1", 720]]));
  assert.equal(refreshed.offset(anchor), 808.5);
  const removed = new TranscriptLayout([
    { id: "row-0", estimatedHeight: 60 }, { id: "row-1", estimatedHeight: 60 }, { id: "nearest", estimatedHeight: 40 },
  ]);
  assert.equal(removed.offset(anchor), 137.5);
  assert(!removed.setMeasured("nearest", 0));
  assert(!removed.setMeasured("nearest", Number.NaN));
});

test("large transcripts bound mounted slots around the viewport", () => {
  const rows = Array.from({ length: 30_000 }, (_, index) => ({
    id: String(index), estimatedHeight: 35 + index % 17 * 11,
  }));
  const deck = new TranscriptLayout(rows);
  for (const index of [0, 1, 17, 449, 12_345, 29_999]) {
    assert.equal(deck.rowAt(deck.top(index)), index);
    const visible = deck.visible(deck.top(index), 700, 600);
    assert(visible.start <= index && visible.end > index && visible.end - visible.start < 60);
  }
  assert.deepEqual(layout().visible(0, 700, 600), { start: 0, end: 0 });
});

test("live message promotion and history reload preserve row identity with timestamp collisions", () => {
  const entry = (role, text) => ({ contextSettled: true, thinkingOnly: false, message: {
    role, content: [{ type: "text", text }], timestamp: 123,
  } });
  const rows = [entry("user", "Question"), entry("assistant", "Earlier answer")];
  const initial = createConversationRows(rows);
  const live = initial.live(entry("assistant", "Begin"));
  const final = createConversationRows([...structuredClone(rows), entry("assistant", "Finished")]);
  assert.deepEqual(final.rows.map((row) => row.id), [...initial.rows.map((row) => row.id), live.id]);
  assert.equal(new Set(final.rows.map((row) => row.id)).size, final.rows.length);
});
