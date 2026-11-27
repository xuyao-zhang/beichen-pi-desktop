import assert from "node:assert/strict";
import test from "node:test";
import { canSummarizeCheckpoint, chronologicalCheckpoints, rewindEscapeTap, savedSummarySession } from "../src/rewindState.ts";
import { buildConversationEntries } from "../src/reasoningView.ts";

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

test("summary requires a real suffix on the selected current session branch", () => {
  const node = (id, parentId, role) => ({ id, parentId, role });
  const tree = {
    sessionId: "current",
    leafId: "model",
    nodes: [node("root", null, "user"), node("reply", "root", "assistant"),
      node("model", "reply", "model_change"), node("other", "root", "user")],
  };
  assert.equal(canSummarizeCheckpoint(tree, { sessionId: "current", entryId: "root" }), true);
  assert.equal(canSummarizeCheckpoint(tree, { sessionId: "current", entryId: "reply" }), false);
  assert.equal(canSummarizeCheckpoint(tree, { sessionId: "current", entryId: "other" }), false);
  assert.equal(canSummarizeCheckpoint(tree, { sessionId: "current", entryId: null }), false);
  assert.equal(canSummarizeCheckpoint(tree, { sessionId: "stale", entryId: "root" }), false);
});

test("summary success requires a matching checkpoint and native summary receipt", () => {
  const session = { id: "new-branch" };
  const receipt = { checkpointId: "point", session, summaryEntryId: "native-summary", cancelled: false };
  assert.equal(savedSummarySession(receipt, "point"), session);
  assert.equal(savedSummarySession(receipt, "other"), null);
  assert.equal(savedSummarySession({ ...receipt, cancelled: true }, "point"), null);
  assert.equal(savedSummarySession({ ...receipt, summaryEntryId: undefined }, "point"), null);
});

test("only the workbench opts in to display a persisted native summary, including in a silent profile", () => {
  const summary = { role: "branchSummary", summary: "Evidence retained in this branch.", timestamp: 2 };
  const user = { role: "user", content: "Continue from this state.", timestamp: 3 };
  assert.deepEqual(buildConversationEntries([summary, user], false).map((entry) => entry.message), [user]);
  assert.deepEqual(buildConversationEntries([summary, user], true, false, true).map((entry) => entry.message), [summary, user]);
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
