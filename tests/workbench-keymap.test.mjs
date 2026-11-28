import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  chordText, leavesTerminal, matchShortcuts, REFERENCE_SHORTCUTS, SHORTCUT_GROUPS, shortcutRows, shortcutText, WORKBENCH_SHORTCUTS,
} from "../src/keyboard/workbenchKeymap.ts";
import { keyboardCopy } from "../src/keyboard/keyboardCopy.ts";
import { COMMAND_SCOPES, nextCommandScope, parseCommandQuery } from "../src/keyboard/commandScopes.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const key = (value, modifiers = {}) => ({ type: "keydown", key: value, code: modifiers.code, ctrlKey: false, metaKey: false, shiftKey: false,
  altKey: false, ...modifiers });

test("every window shortcut in the keymap is dispatched by the shell and nothing else is", () => {
  const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const block = app.slice(app.indexOf("const runShortcut = (id: ShortcutId): boolean => {"), app.indexOf("// ---- end window shortcuts ----"));
  assert.ok(block.length > 100, "the dispatch block exists");
  const handled = [...block.matchAll(/case "([a-z-]+)":/g)].map((match) => match[1]).sort();
  assert.deepEqual(handled, WORKBENCH_SHORTCUTS.map((binding) => binding.id).sort());
  // The old hard-coded chords and hints are gone: the command center reads its hints from the keymap.
  assert.doesNotMatch(app, /Shift M`|Shift T`|Shift L`|Alt A`|"Shift Esc"/);
  assert.doesNotMatch(app, /key === "k"\)|key === "m" && !secondaryViewVisible/);
});

test("maximize moved to Ctrl+Alt+M and Ctrl+Shift+M opens the permission mode, as in Claude Desktop", () => {
  assert.deepEqual(matchShortcuts(key("m", { ctrlKey: true, altKey: true, code: "KeyM" })), ["maximize"]);
  assert.deepEqual(matchShortcuts(key("M", { ctrlKey: true, shiftKey: true, code: "KeyM" })), ["permission-mode"]);
  assert.deepEqual(matchShortcuts(key("µ", { ctrlKey: true, altKey: true, code: "KeyM", altGraph: true })), [], "AltGr types a character");
  assert.deepEqual(matchShortcuts(key("m", { metaKey: true, altKey: true, code: "KeyM" })), ["maximize"], "Cmd+Option+M on macOS");
  assert.equal(shortcutText("maximize"), "Ctrl+Alt+M");
  assert.equal(shortcutText("maximize", true), "⌘⌥M");
  assert.equal(shortcutText("permission-mode"), "Ctrl+Shift+M");
});

test("chords match exact modifiers, layout-independent codes and the documented Escape order", () => {
  assert.deepEqual(matchShortcuts(key("k", { metaKey: true })), ["command-center"]);
  assert.deepEqual(matchShortcuts(key("K", { ctrlKey: true, shiftKey: true })), [], "Ctrl+Shift+K is not the command center");
  assert.deepEqual(matchShortcuts(key("/", { ctrlKey: true, code: "Slash" })), ["shortcuts"]);
  assert.deepEqual(matchShortcuts(key(";", { ctrlKey: true, code: "Semicolon" })), ["side-chat"]);
  assert.deepEqual(matchShortcuts(key("ö", { ctrlKey: true, code: "Semicolon" })), ["side-chat"], "the same physical key on a German layout");
  assert.deepEqual(matchShortcuts(key("`", { ctrlKey: true, code: "Backquote" })), ["terminal"]);
  assert.deepEqual(matchShortcuts(key("Escape")), ["stop", "restore-layout"], "Stop wins while running; otherwise Esc restores a maximized pane");
  assert.deepEqual(matchShortcuts(key("Escape", { shiftKey: true })), ["mark-all-read"]);
  assert.deepEqual(matchShortcuts(key("F6")), ["pane-next"]);
  assert.deepEqual(matchShortcuts(key("F6", { shiftKey: true })), ["pane-previous"]);
  assert.deepEqual(matchShortcuts(key("a", { ctrlKey: true, altKey: true, code: "KeyA" })), ["attention-next"]);
  assert.deepEqual(matchShortcuts(key("[")), ["turn-previous"]);
  assert.deepEqual(matchShortcuts(key("]", { ctrlKey: true, altKey: true, altGraph: true })), ["turn-next"], "AltGr-typed brackets still move turns");
  assert.deepEqual(matchShortcuts(key("[", { ctrlKey: true })), []);
  assert.deepEqual(matchShortcuts(key("k", { ctrlKey: true, type: "keyup" })), []);
  // No two bindings claim the same chord, except Escape whose handlers are conditional (Stop, then restore).
  const seen = new Map();
  for (const binding of WORKBENCH_SHORTCUTS) {
    for (const chord of binding.chords) {
      const id = chordText(chord);
      if (seen.has(id)) assert.deepEqual([seen.get(id), binding.id], ["stop", "restore-layout"], `${id} is bound twice`);
      seen.set(id, binding.id);
    }
  }
});

test("only workbench chords leave the integrated terminal", () => {
  const leaving = WORKBENCH_SHORTCUTS.filter((binding) => binding.leavesTerminal).map((binding) => binding.id).sort();
  assert.deepEqual(leaving, ["maximize", "pane-next", "pane-previous", "permission-mode", "restore-pane", "toggle-view"]);
  assert.equal(leavesTerminal(key("k", { ctrlKey: true })), false, "Ctrl+K stays the shell's kill-line");
  assert.equal(leavesTerminal(key("l", { ctrlKey: true })), false, "Ctrl+L clears the shell");
  assert.equal(leavesTerminal(key("L", { ctrlKey: true, shiftKey: true })), true);
});

test("the cheat sheet lists every binding and reference in both languages, grouped and platform-aware", () => {
  for (const locale of ["zh", "en"]) {
    const rows = shortcutRows(locale);
    assert.deepEqual(rows.map((row) => row.id).sort(),
      [...WORKBENCH_SHORTCUTS.map((binding) => binding.id), ...REFERENCE_SHORTCUTS.map((item) => item.id)].sort());
    for (const row of rows) {
      assert.ok(row.label.trim(), `${locale} ${row.id} label`);
      assert.ok(row.keys.length && row.keys.every((sequence) => sequence.every((chord) => chord.length)), `${row.id} keys`);
      assert.ok(SHORTCUT_GROUPS.includes(row.group));
    }
    const groups = rows.map((row) => row.group);
    assert.deepEqual(groups, [...groups].sort((a, b) => SHORTCUT_GROUPS.indexOf(a) - SHORTCUT_GROUPS.indexOf(b)), "rows are in group order");
  }
  for (const binding of [...WORKBENCH_SHORTCUTS, ...REFERENCE_SHORTCUTS]) {
    assert.equal(Boolean(binding.when?.zh), Boolean(binding.when?.en), `${binding.id} condition in both languages`);
    if (/[一-鿿]/.test(binding.label.en)) assert.fail(`${binding.id} English label has Chinese text`);
  }
  const rewind = shortcutRows("en").find((row) => row.id === "rewind");
  assert.deepEqual(rewind.keys, [[["Esc"], ["Esc"]]], "a key sequence keeps its steps");
  const mac = shortcutRows("en", true).find((row) => row.id === "command-center");
  assert.deepEqual(mac.keys, [[["⌘", "K"]]]);
});

test("keyboard copy is in parity and the command center scopes cycle and parse prefixes", () => {
  const shape = (value) => Object.fromEntries(Object.entries(value).map(([name, item]) =>
    [name, typeof item === "object" ? Object.keys(item).sort() : typeof item]));
  assert.deepEqual(shape(keyboardCopy("zh")), shape(keyboardCopy("en")));
  for (const scope of COMMAND_SCOPES) assert.ok(keyboardCopy("zh").scopes[scope] && keyboardCopy("en").scopes[scope]);
  assert.equal(nextCommandScope("all", 1), "actions");
  assert.equal(nextCommandScope("all", -1), "worktrees");
  assert.equal(nextCommandScope("worktrees", 1), "all");
  assert.deepEqual(parseCommandQuery("> maxim"), { scope: "actions", text: "maxim" });
  assert.deepEqual(parseCommandQuery("#review"), { scope: "sessions", text: "review" });
  assert.deepEqual(parseCommandQuery("fix #12"), { text: "fix #12" });
});
