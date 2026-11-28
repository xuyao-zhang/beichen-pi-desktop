import assert from "node:assert/strict";
import test from "node:test";
import { activeTerminal, terminalInput, terminalScopeMatches, terminalSize } from "../src/terminalTypes.ts";
import { terminalKeyRoute } from "../src/terminalKeys.ts";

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

test("workbench chords and F6 leave the terminal while shell keys and clipboard chords stay inside", () => {
  const press = (key, modifiers = {}, type = "keydown") => terminalKeyRoute({ type, key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers });
  for (const key of ["M", "m", "T", "L"]) {
    assert.equal(press(key, { ctrlKey: true, shiftKey: true }), "window", "Ctrl+Shift+" + key);
    assert.equal(press(key, { metaKey: true, shiftKey: true }), "window", "Cmd+Shift+" + key);
    assert.equal(press(key, { ctrlKey: true, shiftKey: true, altKey: true }), "shell", "Ctrl+Alt+Shift+" + key + " stays with the shell");
  }
  // Maximize moved to Ctrl/Cmd+Alt+M (Ctrl+Shift+M is the permission-mode menu); AltGr characters stay with the shell.
  assert.equal(press("m", { ctrlKey: true, altKey: true, code: "KeyM" }), "window", "Ctrl+Alt+M maximizes from the terminal");
  assert.equal(press("m", { metaKey: true, altKey: true, code: "KeyM" }), "window", "Cmd+Option+M");
  assert.equal(press("µ", { ctrlKey: true, altKey: true, code: "KeyM", altGraph: true }), "shell", "AltGr+M types its character");
  assert.equal(press("µ", { ctrlKey: true, altKey: true, code: "KeyM", getModifierState: (key) => key === "AltGraph" }), "shell",
    "AltGr is read from the DOM event too");
  assert.equal(press("F6"), "window", "F6 cycles panes instead of trapping focus");
  assert.equal(press("F6", { shiftKey: true }), "window");
  assert.equal(press("F6", { ctrlKey: true }), "shell");
  assert.equal(press("C", { ctrlKey: true, shiftKey: true }), "clipboard");
  assert.equal(press("v", { ctrlKey: true, shiftKey: true }), "clipboard");
  assert.equal(press("c", { ctrlKey: true }), "shell", "Ctrl+C interrupts the shell");
  assert.equal(press("m", { ctrlKey: true }), "shell", "Ctrl+M without Shift is Enter for the shell");
  assert.equal(press("M", { ctrlKey: true, shiftKey: true }, "keyup"), "shell", "only keydown is routed");
  assert.equal(press("a"), "shell");
});
