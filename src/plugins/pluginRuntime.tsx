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
