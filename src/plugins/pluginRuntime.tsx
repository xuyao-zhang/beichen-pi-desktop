/**
 * The composer side of plugins, loaded as its own chunk right after first paint so the entry bundle
 * only carries the snapshot hook: slash entries, typed-command expansion and plugin key chords.
 */
import { usePluginKeybindings } from "./usePluginKeybindings.ts";
import type { PluginCommandContribution, PluginSnapshot } from "./pluginTypes.ts";

export { expandPluginCommand, matchPluginCommand, pluginSlashCommands } from "./pluginCommands.ts";

/** Mount once: runs plugin commands from their chords while `enabled`. Renders nothing. */
export function PluginKeybindings(props: { snapshot: PluginSnapshot; run: (command: PluginCommandContribution) => void; enabled: boolean }) {
  usePluginKeybindings(props.snapshot, props.run, props.enabled);
  return null;
}

/** Command center entries: open Customize, and one entry per plugin command (inserting its prompt). */
export function pluginCommandActions(commands: readonly PluginCommandContribution[], locale: "zh" | "en",
  insert: (command: PluginCommandContribution) => void, openCustomize: () => void) {
  const zh = locale === "zh";
  return [
    { id: "customize", label: zh ? "自定义：插件、技能、MCP、指令、命令" : "Customize: plugins, skills, MCP, instructions, commands", action: openCustomize },
    ...commands.map((command) => ({ id: "plugin-command-" + command.name, group: zh ? "插件命令" : "Plugin commands",
      label: command.title, detail: "/" + command.name, action: () => insert(command) })),
  ];
}
