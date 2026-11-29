/**
 * Plugin commands in the composer: slash menu entries, typed "/plugin:command args" expansion and the
 * key chords plugins may use. A plugin command only ever inserts its prompt into the composer; the
 * person reads it and sends it (never auto-sent). No runtime imports beyond the keymap, so it stays
 * small in the entry bundle and testable under plain Node.
 */
import type { SlashCommand } from "../slashCommands.ts";
import { chordMatches, type Chord, type ShortcutKey } from "../keyboard/workbenchKeymap.ts";
import { codeFor } from "../keyboard/keymapTools.ts";
import { WORKBENCH_SHORTCUTS, effectiveShortcuts, normalizeChord } from "../keyboard/keymapTable.ts";
import type { PluginCommandContribution, PluginKeybindingContribution } from "./pluginTypes.ts";

/** The prompt a command inserts: $ARGUMENTS becomes the text typed after the command. */
export function expandPluginCommand(body: string, args = "") {
  const value = args.trim();
  if (body.includes("$ARGUMENTS")) return body.split("$ARGUMENTS").join(value).replace(/[ \t]+$/gm, "").trimEnd();
  return value ? `${body.trimEnd()}\n\n${value}` : body.trimEnd();
}

const bareName = (command: PluginCommandContribution) => command.name.slice(command.pluginId.length + 1);

/** Bare command names ("review-diff") that identify exactly one plugin command and no other command. */
export function unambiguousBareNames(commands: readonly PluginCommandContribution[], reserved: Iterable<string> = []) {
  const taken = new Set([...reserved].map((name) => name.toLowerCase()));
  const counts = new Map<string, number>();
  for (const command of commands) counts.set(bareName(command).toLowerCase(), (counts.get(bareName(command).toLowerCase()) ?? 0) + 1);
  return new Set([...counts].filter(([name, count]) => count === 1 && !taken.has(name)).map(([name]) => name));
}

/** Slash-menu entries for plugin commands; choosing one puts its prompt in the composer. */
export function pluginSlashCommands(commands: readonly PluginCommandContribution[], insert: (command: PluginCommandContribution) => void,
  reserved: Iterable<string> = []): SlashCommand[] {
  const bare = unambiguousBareNames(commands, reserved);
  return commands.map((command) => ({
    id: "plugin-" + command.name,
    name: command.name,
    group: "extension" as const,
    description: command.description || command.title,
    ...(bare.has(bareName(command).toLowerCase()) ? { aliases: [bareName(command)] } : {}),
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    source: "plugin",
    mode: "run" as const,
    run: () => insert(command),
  }));
}

/** "/plugin:command args" (or the unambiguous bare name) typed in the composer, or undefined. */
export function matchPluginCommand(draft: string, commands: readonly PluginCommandContribution[], reserved: Iterable<string> = []) {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/u.exec(draft.trim());
  if (!match) return undefined;
  const name = match[1].toLowerCase();
  const bare = unambiguousBareNames(commands, reserved);
  const command = commands.find((item) => item.name.toLowerCase() === name)
    ?? (bare.has(name) ? commands.find((item) => bareName(item).toLowerCase() === name) : undefined);
  return command ? { command, args: match[2] ?? "" } : undefined;
}

/** "ctrl+alt+r" → a keymap chord. */
export function chordOf(key: string): Chord | undefined {
  const parts = key.toLowerCase().split("+");
  const last = parts.pop();
  if (!last) return undefined;
  // With Shift the event's key is the shifted character ("!" for 1), so record the physical key too.
  const code = codeFor(last);
  return { key: last, ...(code ? { code } : {}), mod: parts.includes("ctrl"), shift: parts.includes("shift"), alt: parts.includes("alt") };
}

/** Same shape as a key event, so a binding can be compared with the host's chords. */
function eventOf(chord: Chord): ShortcutKey {
  return { type: "keydown", key: chord.key ?? "", code: chord.code, ctrlKey: Boolean(chord.mod), metaKey: false, shiftKey: Boolean(chord.shift),
    altKey: Boolean(chord.alt) } as ShortcutKey;
}

/** A user override as a chord: a recorded chord object (round 4) or legacy chord text ("Ctrl+Shift+K"). */
function overrideChord(value: unknown): Chord | null {
  if (typeof value === "string") return value ? chordOf(value.toLowerCase().replace(/\s+/g, "")) ?? null : null;
  return normalizeChord(value);
}

export interface PluginKeyConflict { binding: PluginKeybindingContribution; reason: "host" | "user" | "plugin" }

/**
 * Plugin bindings that may run and those that may not: a chord used by a host shortcut (default or remapped),
 * a user override or an earlier plugin binding stays with its owner. The details page lists the conflicts.
 */
export function resolvePluginKeybindings(bindings: readonly PluginKeybindingContribution[], overrides: Readonly<Record<string, unknown>> = {}) {
  const userChords = Object.values(overrides).map(overrideChord).filter((chord): chord is Chord => chord !== null);
  const recorded: Record<string, Chord | null> = {};
  for (const [id, value] of Object.entries(overrides)) recorded[id] = value === null ? null : overrideChord(value);
  const hostChords = [...WORKBENCH_SHORTCUTS, ...effectiveShortcuts(recorded)].flatMap((shortcut) => shortcut.chords);
  const active: Array<{ binding: PluginKeybindingContribution; chord: Chord }> = [];
  const conflicts: PluginKeyConflict[] = [];
  const used = new Set<string>();
  for (const binding of bindings) {
    const chord = chordOf(binding.key);
    if (!chord) continue;
    const event = eventOf(chord);
    if (userChords.some((userChord) => chordMatches(userChord, event))) {
      conflicts.push({ binding, reason: "user" });
    } else if (hostChords.some((hostChord) => chordMatches(hostChord, event))) {
      conflicts.push({ binding, reason: "host" });
    } else if (used.has(binding.key)) {
      conflicts.push({ binding, reason: "plugin" });
    } else {
      used.add(binding.key);
      active.push({ binding, chord });
    }
  }
  return { active, conflicts };
}
