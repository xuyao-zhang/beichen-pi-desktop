/**
 * Renderer-side contract of the plugin system (see docs/REDESIGN_SPEC.md §6).
 *
 * A plugin is a folder with a beichen-plugin.json manifest. The main process (electron/plugins/) finds,
 * validates and enables plugins and hands the renderer one PluginSnapshot: what is installed, its state,
 * and the merged contributions of every enabled plugin. Declarative contributions (themes, commands,
 * keybindings, settings, skills, prompt templates) need no approval; executable ones (Pi extensions, MCP
 * servers) are disclosed and approved before they run.
 */

/** Display text from a manifest: one string, or one per language. The snapshot strings are English-first; i18n holds the map. */
export type LocalizedText = string | { en?: string; zh?: string };
type I18n<K extends string> = { i18n?: Partial<Record<K, LocalizedText>> };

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

export interface PluginSummary extends I18n<"name" | "description"> {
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
  /** Additive (r4): what the plugin adds, with file paths and, for commands and skills, the full text. */
  inventory?: PluginInventoryItem[];
  /** Additive (r4): true while its extensions / MCP servers / executable skills actually run. */
  executableActive?: boolean;
  manifestSha256?: string;
  /** Additive (r4): every executable item, as the disclosure dialog lists it. */
  executables?: PluginExecutable[];
}

export interface PluginInventoryItem extends I18n<"label"> {
  kind: "theme" | "command" | "skill" | "promptTemplate" | "keybinding" | "setting" | "extension" | "mcp" | "executableFiles";
  id: string;
  label: string;
  /** Path relative to the plugin folder (or "beichen-plugin.json#/pointer"). */
  path: string;
  /** Full Markdown of a command or skill file. */
  body?: string;
  /** Non-Markdown files of an executable skill folder. */
  files?: string[];
  /** Keybinding rows: the chord ("ctrl+alt+r") and the local command id it runs. */
  key?: string;
  command?: string;
}

export interface PluginExecutable {
  kind: "extension" | "mcp" | "skill";
  id: string;
  detail: string;
}

export interface PluginThemeContribution extends I18n<"label"> {
  /** "plugin:<pluginId>/<themeId>", the value stored in appearance.theme. */
  id: `plugin:${string}`;
  pluginId: string;
  label: string;
  mode: "light" | "dark";
  /** Allow-listed --wb-* colour tokens, already validated. */
  tokens: Record<string, string>;
}

export interface PluginCommandContribution extends I18n<"title" | "description"> {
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
  /** Always "plugin:<pluginId>:<command>": plugins bind only their own commands (host shortcuts stay the host's). */
  command: `plugin:${string}:${string}`;
  key: string;
}

export interface PluginSettingContribution extends I18n<"title" | "description"> {
  pluginId: string;
  /** Namespaced "<pluginId>.<key>". */
  key: string;
  type: "string" | "number" | "boolean" | "enum";
  title: string;
  description?: string;
  default: string | number | boolean;
  enum?: string[];
  value: string | number | boolean;
  /** Sealed with the OS credential store; value is always "" and hasValue says whether one is stored. */
  sensitive?: boolean;
  hasValue?: boolean;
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
  /** Tree hash the disclosure showed; when given it must still match. */
  filesSha256?: string;
}

export interface PluginDowngrade {
  id: string;
  from: string;
  to: string;
  /** Pass back as installFromFolder({ confirmDowngrade }) to go ahead. */
  token: string;
}

/** window.beichen.plugins, absent in builds without the plugin host. */
export interface PluginApi {
  list(): Promise<PluginSnapshot>;
  /** Shows the disclosure for an executable plugin; resolves with what enabling it would approve. */
  describe(id: string): Promise<{ manifestSha256: string; filesSha256?: string; capabilities: PluginCapability[]; executables: PluginExecutable[] }>;
  setEnabled(id: string, enabled: boolean, approval?: PluginApproval): Promise<PluginSnapshot>;
  /** Opens a folder picker; validates and copies the plugin into the user root. Resolves null when cancelled. */
  installFromFolder(options?: { confirmDowngrade: string }): Promise<{ snapshot: PluginSnapshot; installed: string } | { downgrade: PluginDowngrade } | null>;
  uninstall(id: string, options?: { keepData: boolean }): Promise<PluginSnapshot>;
  setSetting(key: string, value: string | number | boolean): Promise<PluginSnapshot>;
  setRestricted(restricted: boolean): Promise<PluginSnapshot>;
  reload(): Promise<PluginSnapshot>;
  openFolder(id?: string): Promise<boolean>;
  gallery?(): Promise<PluginGalleryTemplate[]>;
  scaffold?(input: PluginScaffoldInput): Promise<{ ok: boolean; id?: string; folder?: string; error?: string }>;
  validateDraft?(manifestJson: string): Promise<{ valid: boolean; errors: Array<{ pointer: string; message: string }> }>;
  onChanged(listener: (snapshot: PluginSnapshot) => void): () => void;
}

export const EMPTY_PLUGIN_SNAPSHOT: PluginSnapshot = Object.freeze({
  plugins: [], themes: [], commands: [], keybindings: [], settings: [], restricted: false, userRoot: "",
}) as PluginSnapshot;
