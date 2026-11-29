/**
 * Renderer-side contract of the plugin system (see docs/REDESIGN_SPEC.md §6).
 *
 * A plugin is a folder with a beichen-plugin.json manifest. The main process (electron/plugins/) finds,
 * validates and enables plugins and hands the renderer one PluginSnapshot: what is installed, its state,
 * and the merged contributions of every enabled plugin. Declarative contributions (themes, commands,
 * keybindings, settings, skills, prompt templates) need no approval; executable ones (Pi extensions, MCP
 * servers) are disclosed and approved before they run.
 */

export type PluginScope = "builtin" | "user" | "project";
export type PluginStatus = "enabled" | "disabled" | "needs-approval" | "error" | "incompatible" | "untrusted-workspace";
export type PluginCapability =
  | "fs.read.workspace" | "fs.write.workspace" | "fs.read.outside" | "exec.process"
  | `net.host:${string}` | `env.read:${string}` | "mcp.stdio" | "mcp.http";

export interface PluginProblem {
  severity: "error" | "warning";
  /** JSON pointer into the manifest, e.g. "/contributes/themes/0/tokens". */
  pointer?: string;
  message: string;
}

export interface PluginContributionCounts {
  themes: number;
  commands: number;
  skills: number;
  promptTemplates: number;
  keybindings: number;
  settings: number;
  extensions: number;
  mcpServers: number;
}

export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: { name: string; url?: string };
  homepage?: string;
  /** data: URL of the plugin icon, if it has one. */
  icon?: string;
  scope: PluginScope;
  status: PluginStatus;
  enabled: boolean;
  /** Folder that holds the manifest. */
  path: string;
  capabilities: PluginCapability[];
  contributes: PluginContributionCounts;
  /** True when the plugin contributes anything that runs code (Pi extensions, MCP servers). */
  executable: boolean;
  problems: PluginProblem[];
}

export interface PluginThemeContribution {
  /** "plugin:<pluginId>/<themeId>", the value stored in appearance.theme. */
  id: `plugin:${string}`;
  pluginId: string;
  label: string;
  mode: "light" | "dark";
  /** Allow-listed --wb-* colour tokens, already validated. */
  tokens: Record<string, string>;
}

export interface PluginCommandContribution {
  pluginId: string;
  /** Slash name without the slash, namespaced "<pluginId>:<command>". */
  name: string;
  title: string;
  description?: string;
  argumentHint?: string;
  /** Prompt text inserted into the composer ($ARGUMENTS is replaced by what follows the command). */
  body: string;
}

export interface PluginKeybindingContribution {
  pluginId: string;
  /** "plugin:<pluginId>:<command>" for a plugin command, or a host shortcut id. */
  command: string;
  key: string;
}

export interface PluginSettingContribution {
  pluginId: string;
  /** Namespaced "<pluginId>.<key>". */
  key: string;
  type: "string" | "number" | "boolean" | "enum";
  title: string;
  description?: string;
  default: string | number | boolean;
  enum?: string[];
  value: string | number | boolean;
}

export interface PluginSnapshot {
  plugins: PluginSummary[];
  themes: PluginThemeContribution[];
  commands: PluginCommandContribution[];
  keybindings: PluginKeybindingContribution[];
  settings: PluginSettingContribution[];
  /** Restricted mode: every executable contribution is off regardless of approval. */
  restricted: boolean;
  /** Folder where user plugins are installed. */
  userRoot: string;
}

export interface PluginApproval {
  /** Must equal the manifest hash the disclosure dialog showed; a changed plugin needs a new approval. */
  manifestSha256: string;
  capabilities: PluginCapability[];
}

/** window.beichen.plugins, absent in builds without the plugin host. */
export interface PluginApi {
  list(): Promise<PluginSnapshot>;
  /** Shows the disclosure for an executable plugin; resolves with what enabling it would approve. */
  describe(id: string): Promise<{ manifestSha256: string; capabilities: PluginCapability[]; executables: Array<{ kind: "extension" | "mcp"; id: string; detail: string }> }>;
  setEnabled(id: string, enabled: boolean, approval?: PluginApproval): Promise<PluginSnapshot>;
  /** Opens a folder picker; validates and copies the plugin into the user root. Resolves null when cancelled. */
  installFromFolder(): Promise<{ snapshot: PluginSnapshot; installed: string } | null>;
  uninstall(id: string): Promise<PluginSnapshot>;
  setSetting(key: string, value: string | number | boolean): Promise<PluginSnapshot>;
  setRestricted(restricted: boolean): Promise<PluginSnapshot>;
  reload(): Promise<PluginSnapshot>;
  openFolder(id?: string): Promise<boolean>;
  onChanged(listener: (snapshot: PluginSnapshot) => void): () => void;
}

export const EMPTY_PLUGIN_SNAPSHOT: PluginSnapshot = Object.freeze({
  plugins: [], themes: [], commands: [], keybindings: [], settings: [], restricted: false, userRoot: "",
}) as PluginSnapshot;
