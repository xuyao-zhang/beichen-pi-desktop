import assert from "node:assert/strict";
import test from "node:test";
import { chronologicalCheckpoints, rewindEscapeTap } from "../src/rewindState.ts";

const emptyComposer = {
  key: "Escape",
  composerFocused: true,
  draft: "",
  attachments: 0,
  modal: false,
  busy: false,
  composing: false,
  repeat: false,
  modified: false,
};

test("only a second Escape within the interval opens Rewind", () => {
  assert.deepEqual(rewindEscapeTap(null, 300, emptyComposer), { previous: 300, open: false });
  assert.deepEqual(rewindEscapeTap(300, 500, emptyComposer), { previous: null, open: true });
  assert.deepEqual(rewindEscapeTap(300, 1200, emptyComposer), { previous: 1200, open: false });
  assert.deepEqual(rewindEscapeTap(300, 250, emptyComposer), { previous: 250, open: false });
});

test("Rewind shortcut resets for a draft, attachments, modal, IME, repeats, focus changes and busy state", () => {
  for (const override of [
    { draft: "/rewind" }, { attachments: 1 }, { modal: true }, { busy: true }, { composing: true },
    { repeat: true }, { modified: true }, { composerFocused: false }, { key: "A" },
  ]) {
    assert.deepEqual(rewindEscapeTap(300, 500, { ...emptyComposer, ...override }), { previous: null, open: false });
  }
});

test("the Rewind chronology keeps the start of conversation and excludes other sessions", () => {
  const source = [
    { id: "latest", sessionId: "current", entryId: "entry-2", createdAt: 50 },
    { id: "other", sessionId: "unrelated", entryId: null, createdAt: 20 },
    { id: "start", sessionId: "current", entryId: null, createdAt: 10 },
    { id: "earlier", sessionId: "current", entryId: "entry-1", createdAt: 30 },
  ];
  assert.deepEqual(chronologicalCheckpoints(source, "current").map(({ id, entryId }) => [id, entryId]), [
    ["start", null], ["earlier", "entry-1"], ["latest", "entry-2"],
  ]);
});
