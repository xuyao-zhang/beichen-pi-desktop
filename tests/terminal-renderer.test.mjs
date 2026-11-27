import assert from "node:assert/strict";
import test from "node:test";
import { activeTerminal, terminalInput, terminalScopeMatches, terminalSize } from "../src/terminalTypes.ts";

test("Windows terminal events retain exact session and case-normalized checkout ownership", () => {
  const event = { sessionId: "session-one", sessionCwd: "C:\\Projects\\Example\\Folder" };
  assert.equal(terminalScopeMatches(event, "session-one", "c:/projects/example/folder/"), true);
  assert.equal(terminalScopeMatches(event, "session-two", event.sessionCwd), false);
  assert.equal(terminalScopeMatches(event, "session-one", "C:\\Projects\\Example"), false);
});

test("terminal input frames preserve Unicode and stay inside the native input budget", () => {
  const raw = "text ".repeat(3500) + "终端😀".repeat(9000);
  const framed = terminalInput(raw);
  assert.equal(framed.chunks.join(""), raw);
  assert.equal(framed.bytes, Buffer.byteLength(raw));
  assert.ok(framed.chunks.every((chunk) => Buffer.byteLength(chunk) <= 65536));
  assert.equal(terminalInput("😀".repeat(100000)), undefined);
});

test("the pane clamps native char dimensions and distinguishes saved from live tabs", () => {
  assert.deepEqual(terminalSize(8, 10), { columns: 20, rows: 10 });
  assert.deepEqual(terminalSize(300, 140), { columns: 240, rows: 120 });
  for (const state of ["starting", "running", "closing"]) assert.equal(activeTerminal({ state }), true);
  for (const state of ["closed", "interrupted", "failed"]) assert.equal(activeTerminal({ state }), false);
});
