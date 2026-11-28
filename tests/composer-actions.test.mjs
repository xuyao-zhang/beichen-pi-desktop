import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appendPrompt, historyStep, loadPromptHistory, PROMPT_HISTORY_LIMIT, promptHistoryKey, savePromptHistory } from "../src/composer/promptHistory.ts";
import { planQueueEdit, queuedMessages, requeueCommand } from "../src/composer/steeringQueueEdit.ts";
import { composerCopy } from "../src/composer/composerCopy.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arrow = (key, extra = {}) => ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, keyCode: key === "ArrowUp" ? 38 : 40, ...extra });
const at = (value, caret = value.length) => ({ value, selectionStart: caret, selectionEnd: caret });

test("Up in an empty composer walks back through sent prompts and Down returns to the empty draft", () => {
  const entries = ["first prompt", "second\nwith two lines", "third"];
  let step = historyStep(arrow("ArrowUp"), at(""), entries, null);
  assert.deepEqual(step, { browsing: { index: 0, text: "third" }, text: "third" });
  step = historyStep(arrow("ArrowUp"), at("third"), entries, step.browsing);
  assert.equal(step.text, "second\nwith two lines");
  // The caret lands at the end: Up first moves inside a multi-line prompt, then continues back.
  assert.equal(historyStep(arrow("ArrowUp"), at(step.text), entries, step.browsing), undefined, "the caret moves to the first line first");
  step = historyStep(arrow("ArrowUp"), at(step.text, 3), entries, step.browsing);
  assert.equal(step.text, "first prompt");
  assert.deepEqual(historyStep(arrow("ArrowUp"), at("first prompt"), entries, step.browsing), step, "the oldest entry stays put");
  step = historyStep(arrow("ArrowDown"), at("first prompt"), entries, step.browsing);
  assert.equal(step.text, "second\nwith two lines");
  assert.equal(historyStep(arrow("ArrowDown"), at(step.text, 2), entries, step.browsing), undefined, "Down moves inside the text before the last line");
  step = historyStep(arrow("ArrowDown"), at(step.text), entries, step.browsing);
  assert.equal(step.text, "third");
  assert.deepEqual(historyStep(arrow("ArrowDown"), at("third"), entries, step.browsing), { browsing: null, text: "" }, "past the newest the draft is empty again");
});

test("history never takes keys from a draft, an IME composition, a selection or a modifier chord", () => {
  const entries = ["sent"];
  assert.equal(historyStep(arrow("ArrowUp"), at("typing a new prompt"), entries, null), undefined, "a draft keeps its arrow keys");
  assert.equal(historyStep(arrow("ArrowUp", { isComposing: true }), at(""), entries, null), undefined);
  assert.equal(historyStep(arrow("ArrowUp", { keyCode: 229 }), at(""), entries, null), undefined, "IME process key");
  assert.equal(historyStep(arrow("ArrowUp", { shiftKey: true }), at(""), entries, null), undefined);
  assert.equal(historyStep(arrow("ArrowUp", { ctrlKey: true }), at(""), entries, null), undefined);
  assert.equal(historyStep(arrow("ArrowDown"), at(""), entries, null), undefined, "Down does nothing until browsing");
  assert.equal(historyStep(arrow("ArrowUp"), at(""), [], null), undefined, "no history yet");
  assert.equal(historyStep(arrow("ArrowUp"), { value: "sent", selectionStart: 0, selectionEnd: 4 }, entries, { index: 0, text: "sent" }), undefined);
  // Editing a recalled prompt ends browsing: Up now belongs to the text.
  assert.equal(historyStep(arrow("ArrowUp"), at("sent, edited"), entries, { index: 0, text: "sent" }), undefined);
  assert.equal(historyStep(arrow("Enter"), at(""), entries, null), undefined);
});

test("prompts are stored per workspace, newest last, without repeats and within the limit", () => {
  const values = new Map();
  const store = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  let entries = [];
  for (const text of ["a", "b", "b", "   ", "c"]) entries = appendPrompt(entries, text);
  assert.deepEqual(entries, ["a", "b", "c"]);
  savePromptHistory("c:\\work\\one", entries, store);
  assert.deepEqual(loadPromptHistory("c:\\work\\one", store), ["a", "b", "c"]);
  assert.deepEqual(loadPromptHistory("c:\\work\\two", store), [], "another workspace has its own history");
  let many = [];
  for (let index = 0; index < PROMPT_HISTORY_LIMIT + 25; index++) many = appendPrompt(many, `prompt ${index}`);
  assert.equal(many.length, PROMPT_HISTORY_LIMIT);
  assert.equal(many.at(-1), `prompt ${PROMPT_HISTORY_LIMIT + 24}`);
  values.set(promptHistoryKey("broken"), "{not json");
  assert.deepEqual(loadPromptHistory("broken", store), [], "a damaged entry reads as empty");
  const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
  assert.deepEqual(loadPromptHistory("x", throwing), []);
  assert.doesNotThrow(() => savePromptHistory("x", ["kept"], throwing));
});

test("one queued message is taken back or removed and the rest are queued again in order and kind", () => {
  const shown = { steering: ["use tabs", "keep tests"], followUp: ["then summarize"] };
  assert.deepEqual(queuedMessages(shown).map((item) => item.kind), ["steer", "steer", "followUp"]);
  const plan = planQueueEdit(shown, 1, shown);
  assert.deepEqual(plan.taken, { kind: "steer", text: "keep tests" });
  assert.deepEqual(plan.requeue, [{ kind: "steer", text: "use tabs" }, { kind: "followUp", text: "then summarize" }]);
  assert.deepEqual(requeueCommand(plan.requeue[1]), { type: "prompt", message: "then summarize", streamingBehavior: "followUp" });
  // Pi delivered the first steering message before the queue was taken back: the target is found by content.
  const later = planQueueEdit(shown, 1, { steering: ["keep tests"], followUp: ["then summarize"] });
  assert.deepEqual(later.taken, { kind: "steer", text: "keep tests" });
  assert.deepEqual(later.requeue, [{ kind: "followUp", text: "then summarize" }]);
  // The target itself was already delivered: nothing is taken and everything returned is queued again.
  const gone = planQueueEdit(shown, 1, { steering: [], followUp: ["then summarize"] });
  assert.equal(gone.taken, undefined);
  assert.deepEqual(gone.requeue, [{ kind: "followUp", text: "then summarize" }]);
  // Duplicate texts: only one copy is taken.
  const twice = planQueueEdit({ steering: ["same", "same"], followUp: [] }, 1, { steering: ["same", "same"], followUp: [] });
  assert.deepEqual(twice.requeue, [{ kind: "steer", text: "same" }]);
});

test("composer copy is in parity and the shell wires history, queue edits and undo", () => {
  const shape = (value) => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item]));
  assert.deepEqual(shape(composerCopy("zh")), shape(composerCopy("en")));
  for (const [key, value] of Object.entries(composerCopy("en"))) {
    const text = typeof value === "function" ? value("photo.png") : value;
    assert.doesNotMatch(text, /[\u4e00-\u9fff]/, `${key} English copy`);
  }
  const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert.match(app, /if \(workbench && promptHistory\.keyDown\(event\)\) return;/);
  // History runs after the ghost suggestion, mentions and slash menu had their turn, and before Enter submits.
  const keys = app.slice(app.indexOf("const onComposerKeyDown"), app.indexOf("const addAttachments"));
  assert.ok(keys.indexOf("slash.keyDown(event)") < keys.indexOf("promptHistory.keyDown(event)"));
  assert.ok(keys.indexOf("promptHistory.keyDown(event)") < keys.indexOf("shouldSubmitComposer("));
  assert.match(app, /onRemoveItem=\{\(index\) => void takeQueuedMessage\(index, "remove"\)\}/);
});
