import assert from "node:assert/strict";
import test from "node:test";
import { expandPluginCommand, matchPluginCommand, pluginSlashCommands, resolvePluginKeybindings, unambiguousBareNames } from "../src/plugins/pluginCommands.ts";
import { slashSections, flattenSlashSections, builtinSlashCommands } from "../src/slashCommands.ts";

const command = (pluginId, id, body = "Review $ARGUMENTS now") => ({ pluginId, name: `${pluginId}:${id}`, title: id, body });

test("$ARGUMENTS is replaced by the text after the command; without it the text is appended", () => {
  assert.equal(expandPluginCommand("Review $ARGUMENTS now", "  src/app.ts "), "Review src/app.ts now");
  assert.equal(expandPluginCommand("Focus: $ARGUMENTS\nEnd", ""), "Focus:\nEnd");
  assert.equal(expandPluginCommand("Explain the failure.", "test_login"), "Explain the failure.\n\ntest_login");
  assert.equal(expandPluginCommand("A $ARGUMENTS and $ARGUMENTS", "x"), "A x and x");
});

test("plugin slash entries are namespaced, insert (never send) and accept an unambiguous bare name", () => {
  const inserted = [];
  const commands = [command("git-kit", "review"), command("git-kit", "plan"), command("docs", "review"), command("docs", "outline")];
  const builtins = builtinSlashCommands("en", { plan: true });
  const reserved = builtins.flatMap((item) => [item.name, ...(item.aliases ?? [])]);
  const entries = pluginSlashCommands(commands, (item) => inserted.push(item.name), reserved);
  assert.deepEqual(entries.map((entry) => entry.name), ["git-kit:review", "git-kit:plan", "docs:review", "docs:outline"]);
  assert.ok(entries.every((entry) => entry.mode === "run" && entry.group === "extension" && entry.source === "plugin"));
  assert.deepEqual(entries.find((entry) => entry.name === "docs:outline").aliases, ["outline"], "unique bare name");
  assert.equal(entries.find((entry) => entry.name === "docs:review").aliases, undefined, "two plugins share 'review'");
  assert.equal(entries.find((entry) => entry.name === "git-kit:plan").aliases, undefined, "a built-in owns 'plan'");
  entries[0].run();
  assert.deepEqual(inserted, ["git-kit:review"]);
  const shown = flattenSlashSections(slashSections([...builtins, ...entries], "outline"));
  assert.equal(shown[0].name, "docs:outline");
  assert.deepEqual([...unambiguousBareNames(commands, reserved)].sort(), ["outline"]);
});

test("typed commands match by full name or unambiguous bare name, with arguments", () => {
  const commands = [command("git-kit", "review"), command("docs", "review"), command("docs", "outline")];
  assert.deepEqual(matchPluginCommand("/git-kit:review src/a.ts", commands)?.args, "src/a.ts");
  assert.equal(matchPluginCommand("/outline chapter 2", commands)?.command.name, "docs:outline");
  assert.equal(matchPluginCommand("/review x", commands), undefined, "ambiguous bare names do nothing");
  assert.equal(matchPluginCommand("/outline", commands, ["outline"]), undefined, "a host command with that name wins");
  assert.equal(matchPluginCommand("please /docs:outline", commands), undefined);
});

test("plugin keybindings never take a host chord, a user override or another plugin's chord", () => {
  const bindings = [
    { pluginId: "a", command: "plugin:a:x", key: "ctrl+k" },            // host: command center
    { pluginId: "a", command: "plugin:a:y", key: "ctrl+shift+u" },      // user override below
    { pluginId: "a", command: "plugin:a:z", key: "ctrl+alt+r" },
    { pluginId: "b", command: "plugin:b:z", key: "ctrl+alt+r" },        // second plugin, same chord
    { pluginId: "b", command: "plugin:b:w", key: "ctrl+alt+m" },        // host: maximise pane
  ];
  const { active, conflicts } = resolvePluginKeybindings(bindings, { "new-session": "Ctrl+Shift+U" });
  assert.deepEqual(active.map((item) => item.binding.command), ["plugin:a:z"]);
  assert.deepEqual(conflicts.map((item) => [item.binding.command, item.reason]),
    [["plugin:a:x", "host"], ["plugin:a:y", "user"], ["plugin:b:z", "plugin"], ["plugin:b:w", "host"]]);
  // Round-4 overrides are recorded chords; a remapped host shortcut also keeps its new chord.
  const recorded = resolvePluginKeybindings(bindings.slice(1, 3), { "new-session": { key: "u", code: "KeyU", mod: true, shift: true },
    terminal: { key: "r", code: "KeyR", mod: true, alt: true } });
  assert.deepEqual(recorded.conflicts.map((item) => [item.binding.command, item.reason]), [["plugin:a:y", "user"], ["plugin:a:z", "user"]]);
  assert.deepEqual(recorded.active, []);
});
