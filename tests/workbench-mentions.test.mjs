import assert from "node:assert/strict";
import test from "node:test";
import { locateMention, mentionKey, reconcileReferences, replaceMention, verifiedReferences } from "../src/workbenchMentionState.ts";
import { workspaceReferenceTarget } from "../src/workspaceIndexApi.ts";

const project = "project-a";
const file = { kind: "file", label: "guide note.md", path: "docs/guide note.md" };
const initial = (text) => ({ text, references: [] });

test("locates the active @ token by UTF-16 caret without treating addresses or selections as commands", () => {
  assert.equal(locateMention(initial("mail a@example.test"), 12, 12, project), undefined);
  assert.equal(locateMention(initial("read @src/name.ts"), 8, 10, project), undefined);
  const text = "🚀 read @src/part-line.ts then review";
  const caret = "🚀 read @src/part".length;
  const range = locateMention(initial(text), caret, caret, project);
  assert.deepEqual(range, { start: text.indexOf("@"), end: text.indexOf(" then"), query: "src/part" });
  const quotes = 'see @"guides/@this and @these.md"';
  const selected = locateMention(initial(quotes), quotes.indexOf("@these") + 4, quotes.indexOf("@these") + 4, project);
  assert.equal(selected.query, "guides/@this and @the");
  assert.equal(selected.end, quotes.length);
});

test("releases only the requested token and restores the caret after inserting a quoted path", () => {
  const text = "inspect (@guidance), then finish";
  const caret = "inspect (@gui".length;
  const range = locateMention(initial(text), caret, caret, project);
  const next = replaceMention(initial(text), range, file, project, "confirmed-file");
  assert.equal(next.draft.text, 'inspect (@"docs/guide note.md"), then finish');
  assert.equal(next.draft.text[next.caret], ")");
  assert.deepEqual(next.draft.references[0], {
    id: "confirmed-file", scopeKey: project, token: '@"docs/guide note.md"', start: 9, end: next.caret, target: file,
  });
  assert.equal(locateMention(next.draft, next.caret, next.caret, project), undefined);
});

test("retains verified disjoint spans across edits and rejects refs after a project switch", () => {
  const draft = replaceMention(initial("look @"), { start: 5, end: 6, query: "" }, file, project, "scope");
  const moved = reconcileReferences(draft.draft, "In code: " + draft.draft.text, project);
  assert.equal(moved.references[0].start, draft.draft.references[0].start + 9);
  assert.equal(verifiedReferences(moved, "project-b").length, 0);
  const changed = reconcileReferences(moved, moved.text.replace("guide note", "other note"), project);
  assert.equal(changed.references.length, 0);
  assert.notEqual(mentionKey(project, { start: 5, end: 6, query: "" }), mentionKey("project-b", { start: 5, end: 6, query: "" }));
});

test("a session reference inserts its native ID and keeps the display label out of the draft", () => {
  const draft = initial("review @old later");
  const range = locateMention(draft, "review @old".length, "review @old".length, project);
  const target = { kind: "session", sessionId: "fixture-session-2026", label: "Do not copy the displayed history title" };
  const result = replaceMention(draft, range, target, project, "selected-session");
  assert.equal(result.draft.text, "review @fixture-session-2026 later");
  assert.equal(result.draft.text[result.caret], " ");
  assert.deepEqual(verifiedReferences(result.draft, project).map((reference) => reference.target), [target]);
  assert.deepEqual(workspaceReferenceTarget(target), { kind: "session", sessionId: "fixture-session-2026" });
});
