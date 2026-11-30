import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as core from "../src/keyboard/workbenchKeymap.ts";
import { effectiveShortcuts, isFixedShortcut, isProtectedChord, WORKBENCH_SHORTCUTS } from "../src/keyboard/keymapTable.ts";
import {
  allowedPluginChord, chordFromEvent, conflictsFor, findShortcutConflicts, formatChord, parseChordText, REFERENCE_SHORTCUTS, reservedChord,
  SHORTCUT_COPY, SHORTCUT_GROUPS, shortcutRows,
} from "../src/keyboard/keymapTools.ts";
import { keyboardCopy } from "../src/keyboard/keyboardCopy.ts";
import { COMMAND_SCOPES, nextCommandScope, parseCommandQuery } from "../src/keyboard/commandScopes.ts";

// The core takes the effective bindings from its caller (useEffectiveShortcuts); the tests default to the shipped table.
const { chordText } = core;
const matchShortcuts = (event, bindings = WORKBENCH_SHORTCUTS) => core.matchShortcuts(event, bindings);
const leavesTerminal = (event, bindings = WORKBENCH_SHORTCUTS) => core.leavesTerminal(event, bindings);
const shortcutText = (id, mac = false, bindings = WORKBENCH_SHORTCUTS) => core.shortcutText(id, mac, bindings);

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const key = (value, modifiers = {}) => ({ type: "keydown", key: value, code: modifiers.code, ctrlKey: false, metaKey: false, shiftKey: false,
  altKey: false, ...modifiers });

test("every window shortcut in the keymap is dispatched by the shell and nothing else is", () => {
  const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const block = app.slice(app.indexOf("const runShortcut = (id: ShortcutId): boolean => {"), app.indexOf("// ---- end window shortcuts ----"));
  assert.ok(block.length > 100, "the dispatch block exists");
  // Shortcuts that only need the shell's state are dispatched by src/keyboard/shortcutActions.ts (default branch).
  const actions = fs.readFileSync(path.join(root, "src", "keyboard", "shortcutActions.ts"), "utf8");
  assert.match(block, /default: return runLoadedShortcut\(id,/);
  const handled = [...block.matchAll(/case "([a-z-]+)":/g), ...actions.matchAll(/case "([a-z-]+)":/g)].map((match) => match[1]).sort();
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
  assert.deepEqual(matchShortcuts(key("Escape")), ["restore-layout", "stop"], "Esc restores a maximized pane first; otherwise it stops a run from the composer");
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
      if (seen.has(id) && seen.get(id) !== binding.id) assert.deepEqual([seen.get(id), binding.id], ["restore-layout", "stop"], `${id} is bound twice`);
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
  for (const binding of [...WORKBENCH_SHORTCUTS.map((item) => ({ id: item.id, ...SHORTCUT_COPY[item.id] })), ...REFERENCE_SHORTCUTS]) {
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
  assert.equal(nextCommandScope("all", 1), "sessions");
  assert.equal(nextCommandScope("all", -1), "settings");
  assert.equal(nextCommandScope("settings", 1), "all");
  assert.deepEqual([...COMMAND_SCOPES], ["all", "sessions", "actions", "files", "settings"]);
  assert.deepEqual(parseCommandQuery("> maxim"), { scope: "actions", text: "maxim" });
  assert.deepEqual(parseCommandQuery("#review"), { scope: "sessions", text: "review" });
  assert.deepEqual(parseCommandQuery("fix #12"), { text: "fix #12" });
});


test("Settings, the sidebar, the inspector and the reference apps' common chords are bound", () => {
  const cases = [
    [key(",", { ctrlKey: true, code: "Comma" }), "settings"],
    [key("b", { ctrlKey: true, code: "KeyB" }), "toggle-sidebar"],
    [key("b", { ctrlKey: true, altKey: true, code: "KeyB" }), "toggle-inspector"],
    [key("B", { ctrlKey: true, shiftKey: true, code: "KeyB" }), "browser"],
    [key("D", { ctrlKey: true, shiftKey: true, code: "KeyD" }), "changes"],
    [key("I", { ctrlKey: true, shiftKey: true, code: "KeyI" }), "model-menu"],
    [key("f", { ctrlKey: true, code: "KeyF" }), "find"],
    [key("w", { ctrlKey: true, code: "KeyW" }), "close-pane"],
    [key("Tab", { ctrlKey: true }), "session-next"],
    [key("Tab", { ctrlKey: true, shiftKey: true }), "session-previous"],
    [key("3", { ctrlKey: true, code: "Digit3" }), "go-to-session"],
    [key("F2"), "rename-session"],
    [key("=", { ctrlKey: true, code: "Equal" }), "zoom-in"],
    [key("+", { ctrlKey: true, code: "NumpadAdd" }), "zoom-in"],
    [key("-", { ctrlKey: true, code: "Minus" }), "zoom-out"],
    [key("0", { ctrlKey: true, code: "Digit0" }), "zoom-reset"],
  ];
  for (const [event, id] of cases) assert.deepEqual(matchShortcuts(event), [id], id);
  assert.deepEqual(matchShortcuts(key("b", { ctrlKey: true, altKey: true, code: "KeyB", altGraph: true })), [], "AltGr+B types a character");
  assert.equal(shortcutText("settings"), "Ctrl+,");
  assert.equal(shortcutText("toggle-inspector", true), "⌘⌥B");
});

test("chord text parses into chords and the recorder names the physical key", () => {
  assert.deepEqual(parseChordText("Ctrl+Shift+K"), { mod: true, shift: true, key: "k", code: "KeyK" });
  assert.deepEqual(parseChordText(" ctrl + alt + m "), { mod: true, alt: true, key: "m", code: "KeyM" });
  assert.deepEqual(parseChordText("Cmd+,"), { mod: true, key: ",", code: "Comma" });
  assert.deepEqual(parseChordText("Shift+Esc"), { shift: true, key: "escape" });
  assert.deepEqual(parseChordText("Ctrl++"), { mod: true, key: "+" });
  for (const bad of ["", "Ctrl", "Ctrl+Shift", "Ctrl+K+L", "Ctrl+Ctrl+K", "Hyper+K", "Ctrl+Banana", "F25"]) {
    assert.equal(parseChordText(bad), null, `${JSON.stringify(bad)} is not a chord`);
  }
  for (const text of ["Ctrl+Shift+K", "Ctrl+Alt+B", "Ctrl+,", "Shift+Esc", "F6", "Ctrl+`", "Alt+Space", "Ctrl+Shift+/"]) {
    assert.equal(formatChord(parseChordText(text)), text, `${text} round-trips`);
  }
  const record = (event) => chordFromEvent({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...event });
  assert.deepEqual(record({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }), { key: "k", code: "KeyK", mod: true, shift: true });
  assert.equal(formatChord(record({ key: "?", code: "Slash", ctrlKey: true, shiftKey: true })), "Ctrl+Shift+/");
  assert.deepEqual(record({ key: "ö", code: "Semicolon", ctrlKey: true }), { key: ";", code: "Semicolon", mod: true }, "a German layout records the same key");
  assert.deepEqual(record({ key: "a", code: "KeyQ", ctrlKey: true }), { key: "a", code: "KeyA", mod: true }, "AZERTY: the letter that was typed, not the QWERTY position");
  assert.equal(record({ key: "Control", code: "ControlLeft", ctrlKey: true }), null);
  assert.equal(record({ key: "Dead", code: "Quote" }), null);
  assert.equal(record({ key: "Process", code: "KeyA" }), null, "IME composition keys are ignored");
});

test("structured overrides remap and unbind shortcuts; the old chord stops working and every reader sees the new one", () => {
  const bindings = effectiveShortcuts({
    "command-center": { key: "k", code: "KeyK", mod: true, shift: true }, "side-chat": null, "turn-previous": { key: "[", code: "BracketLeft", alt: true },
    nonsense: { key: "j", mod: true }, terminal: { mod: true },
  });
  assert.deepEqual(matchShortcuts(key("K", { ctrlKey: true, shiftKey: true, code: "KeyK" }), bindings), ["command-center"]);
  assert.deepEqual(matchShortcuts(key("k", { ctrlKey: true, code: "KeyK" }), bindings), [], "the old chord no longer opens it");
  assert.deepEqual(matchShortcuts(key(";", { ctrlKey: true, code: "Semicolon" }), bindings), [], "an unbound shortcut matches nothing");
  assert.deepEqual(matchShortcuts(key("[", { code: "BracketLeft" }), bindings), [], "a remap replaces the custom bracket rule");
  assert.deepEqual(matchShortcuts(key("[", { altKey: true, code: "BracketLeft" }), bindings), ["turn-previous"]);
  assert.deepEqual(matchShortcuts(key("`", { ctrlKey: true, code: "Backquote" }), bindings), ["terminal"], "a malformed override keeps the default");
  assert.equal(bindings.length, WORKBENCH_SHORTCUTS.length, "unknown ids are ignored");
  assert.equal(shortcutText("command-center", false, bindings), "Ctrl+Shift+K");
  assert.equal(shortcutText("side-chat", false, bindings), "");
  const rows = shortcutRows("en", false, { bindings });
  assert.deepEqual(rows.find((row) => row.id === "command-center").keys, [[["Ctrl", "Shift", "K"]]]);
  assert.equal(rows.some((row) => row.id === "side-chat"), false, "the cheat sheet leaves unbound shortcuts out");
  // A remapped chord that leaves the terminal keeps doing so; the default chord returns to the shell.
  const moved = effectiveShortcuts({ maximize: { key: "j", code: "KeyJ", mod: true, alt: true } });
  assert.equal(leavesTerminal(key("j", { ctrlKey: true, altKey: true, code: "KeyJ" }), moved), true);
  assert.equal(leavesTerminal(key("m", { ctrlKey: true, altKey: true, code: "KeyM" }), moved), false);
});

test("protected keys can never be rebound or taken, and fixed shortcuts keep their keys", () => {
  for (const id of ["stop", "restore-layout", "pane-next", "pane-previous", "undo", "mark-all-read", "go-to-session"]) assert.equal(isFixedShortcut(id), true, id);
  assert.equal(isFixedShortcut("command-center"), false);
  const hostile = effectiveShortcuts({ stop: { key: "s", mod: true }, "pane-next": null, terminal: { key: "escape" }, settings: { key: "c", code: "KeyC", mod: true } });
  assert.deepEqual(matchShortcuts(key("Escape"), hostile), ["restore-layout", "stop"], "Stop keeps Esc");
  assert.deepEqual(matchShortcuts(key("F6"), hostile), ["pane-next"], "F6 cannot be unbound");
  assert.deepEqual(matchShortcuts(key("`", { ctrlKey: true, code: "Backquote" }), hostile), ["terminal"], "nothing can take Esc");
  assert.deepEqual(matchShortcuts(key("c", { ctrlKey: true, code: "KeyC" }), hostile), [], "nothing can take Ctrl+C");
  for (const text of ["Esc", "Enter", "Shift+Enter", "F6", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+A", "Ctrl+Shift+Z", "Alt+F4"]) {
    assert.equal(isProtectedChord(parseChordText(text)), true, text);
    assert.equal(reservedChord(parseChordText(text)), "protected", text);
  }
  assert.equal(reservedChord(parseChordText("K")), "plain");
  assert.equal(reservedChord(parseChordText("Shift+K")), "plain");
  for (const text of ["Ctrl+Shift+C", "Ctrl+Alt+C", "F2", "Alt+K", "Ctrl+J"]) assert.equal(reservedChord(parseChordText(text)), null, text);
  // Plugins bind only their own commands, never to a protected chord or one a host shortcut uses.
  assert.equal(allowedPluginChord(parseChordText("Ctrl+K"), WORKBENCH_SHORTCUTS), false);
  assert.equal(allowedPluginChord(parseChordText("Esc"), WORKBENCH_SHORTCUTS), false);
  assert.equal(allowedPluginChord(parseChordText("Ctrl+Alt+J"), WORKBENCH_SHORTCUTS), true);
});

test("the composer send key changes the cheat sheet's send and new-line rows", () => {
  const rows = shortcutRows("en", false, { sendKey: "mod-enter" });
  assert.deepEqual(rows.find((row) => row.id === "send").keys, [[["Ctrl", "Enter"]]]);
  assert.deepEqual(rows.find((row) => row.id === "newline").keys, [[["Enter"]], [["Shift", "Enter"]]]);
  assert.deepEqual(shortcutRows("en").find((row) => row.id === "send").keys, [[["Enter"]]]);
});

test("conflicts are found across window shortcuts and the keys focused controls handle", () => {
  assert.deepEqual(findShortcutConflicts(WORKBENCH_SHORTCUTS), [], "the shipped keymap has no conflicts");
  const clash = effectiveShortcuts({ terminal: { key: "k", mod: true } });
  assert.deepEqual(findShortcutConflicts(clash), [{ chord: "Ctrl+K", ids: ["command-center", "terminal"], references: [] }]);
  assert.deepEqual(conflictsFor("terminal", parseChordText("Ctrl+K"), WORKBENCH_SHORTCUTS), { ids: ["command-center"], references: [] });
  assert.deepEqual(conflictsFor("terminal", parseChordText("Ctrl+Home"), WORKBENCH_SHORTCUTS), { ids: [], references: ["list-page"] });
  const ontoTab = effectiveShortcuts({ "toggle-view": { key: "tab", shift: true } });
  assert.deepEqual(findShortcutConflicts(ontoTab), [{ chord: "Shift+Tab", ids: ["toggle-view"], references: ["list-scope"] }]);
});

test("a typed Latin letter wins over the physical code, so AZERTY Ctrl+Z never closes a pane", () => {
  // AZERTY: the key at the QWERTY W position types "z".
  assert.deepEqual(matchShortcuts(key("z", { ctrlKey: true, code: "KeyW" })).filter((id) => id === "close-pane"), []);
  assert.ok(!matchShortcuts(key("Z", { ctrlKey: true, code: "KeyW", shiftKey: true })).includes("close-pane"));
  // The real Ctrl+W on AZERTY types "z" at the QWERTY Z position and still closes.
  assert.ok(matchShortcuts(key("w", { ctrlKey: true, code: "KeyZ" })).includes("close-pane"));
  // Non-Latin layouts keep working through the physical key, and a shifted digit still matches its digit chord.
  assert.ok(matchShortcuts(key("ц", { ctrlKey: true, code: "KeyW" })).includes("close-pane"));
  assert.ok(matchShortcuts(key("w", { ctrlKey: true, code: "KeyW" })).includes("close-pane"));
});

test("B9-01: a letter shortcut recorded on a non-QWERTY layout fires on the same press", () => {
  const press = (event) => ({ type: "keydown", ctrlKey: true, metaKey: false, shiftKey: false, altKey: true, ...event });
  const record = (event) => chordFromEvent({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...event });
  for (const [label, event] of [["AZERTY z at KeyW", { key: "z", code: "KeyW" }], ["Dvorak k at KeyV", { key: "k", code: "KeyV" }],
    ["Colemak f at KeyE", { key: "f", code: "KeyE" }], ["QWERTY control", { key: "k", code: "KeyK" }]]) {
    const recorded = record({ ...event, ctrlKey: true, altKey: true });
    assert.equal(recorded.key, event.key, `${label}: records the typed letter`);
    assert.equal(core.chordMatches(recorded, press(event)), true, `${label}: the recorded chord matches the press that made it`);
    assert.equal(formatChord(recorded), `Ctrl+Alt+${event.key.toUpperCase()}`, `${label}: the list shows the letter on the key cap`);
    const reparsed = parseChordText(formatChord(recorded));
    assert.equal(core.chordMatches(reparsed, press(event)), true, `${label}: still matches after it is stored as text and read back`);
  }
  // A non-Latin layout keeps working through the physical key.
  const cyrillic = record({ key: "ц", code: "KeyW", ctrlKey: true });
  assert.equal(cyrillic.key, "w");
  assert.equal(core.chordMatches(cyrillic, key("ц", { ctrlKey: true, code: "KeyW" })), true);
});

test("B9-02: a chord with only a code still matches a letter key", () => {
  assert.equal(core.chordMatches({ code: "KeyK", mod: true }, key("k", { ctrlKey: true, code: "KeyK" })), true);
  assert.equal(core.chordMatches({ code: "KeyK", mod: true }, key("k", { ctrlKey: true, code: "KeyJ" })), false);
  // With a key present the typed letter still wins (AZERTY Ctrl+Z is not close-pane).
  assert.equal(core.chordMatches({ key: "w", code: "KeyW", mod: true }, key("z", { ctrlKey: true, code: "KeyW" })), false);
});
