import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/sideChatState.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { acceptSideChatStatus, applySideChatEvent } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const running = {
  id: "side", sequence: 4, state: "streaming", parentSessionId: "primary",
  turns: [{ id: "turn", question: "Side question", answer: "A", state: "streaming" }],
};

test("Side Chat keeps each native stream scoped to a single side slot and parent", () => {
  const delta = { type: "delta", id: "side", sequence: 5, turnId: "turn", text: "B" };
  const accepted = applySideChatEvent(running, delta).status;
  assert.equal(accepted.turns[0].answer, "AB");
  assert.equal(accepted.sequence, 5);
  assert.equal(applySideChatEvent(accepted, delta).status, accepted);
  assert.equal(applySideChatEvent(accepted, { ...delta, id: "old-slot", sequence: 6 }).status, accepted);
  assert.equal(acceptSideChatStatus(accepted, { ...running, parentSessionId: "other", sequence: 8 }), accepted);
  assert.equal(acceptSideChatStatus(accepted, running), accepted);
});

test("a missing delta or turn requests the native snapshot and leaves the visible answer intact", () => {
  const delta = { type: "delta", id: "side", sequence: 7, turnId: "turn", text: "C" };
  assert.deepEqual(applySideChatEvent(running, delta), { status: running, refresh: true });
  assert.deepEqual(applySideChatEvent(running, { ...delta, sequence: 5, turnId: "wrong-turn" }), { status: running, refresh: true });
  const latest = { ...running, sequence: 8, state: "ready", turns: [{ ...running.turns[0], answer: "ABC", state: "completed" }] };
  assert.equal(applySideChatEvent(running, { type: "status", status: latest }).status, latest);
  assert.deepEqual(applySideChatEvent(latest, { ...delta, sequence: 9 }), { status: latest, refresh: true });
});
