"use strict";

// The effective policy of one window's current session, as independent rows:
// permission mode (and where it comes from), what that mode does with each kind
// of action, protected paths, network, workspace trust and the sandbox. Every
// row names its source. Read-only: nothing here changes a setting.
//
// The action rows are computed with permissionFor itself, so the card can never
// describe a policy that differs from the one the extension enforces.

const permissionPreferences = require("./permission-preferences.cjs");
const { normalizePermissionMode, permissionFor, protectedPathCatalog, POWERSHELL_TOOL } = require("./permissions.cjs");
const { readRules } = require("./permission-rules.cjs");
const { resolveWorkspaceRules } = require("./project-permission-rules.cjs");

// Representative calls for each kind of action. The workspace-relative paths never touch the disk.
const ACTIONS = Object.freeze([
  { action: "read", tool: "read", input: { path: "src/index.ts" } },
  { action: "search", tool: "grep", input: { pattern: "x" } },
  { action: "edit", tool: "write", input: { path: "src/index.ts", content: "" } },
  { action: "protected-edit", tool: "write", input: { path: ".env", content: "" } },
  { action: "read-only-command", tool: POWERSHELL_TOOL, input: { command: "Get-ChildItem" } },
  { action: "command", tool: POWERSHELL_TOOL, input: { command: "npm test" } },
  { action: "web", tool: "web_fetch", input: { url: "https://example.invalid/" } },
  { action: "mcp", tool: "mcp_call", input: { serverId: "0".repeat(64), name: "tool" } },
]);

function actionRows(mode) {
  return ACTIONS.map(({ action, tool, input }) => ({ action, decision: permissionFor(mode, tool, input, undefined) }));
}

/** Where the window's mode comes from: this session (Plan, Bypass, a pick not yet stored) or the folder/global default. */
function modeSource(mode, settings, cwd) {
  if (mode === "plan" || mode === "bypass") return "session";
  const remembered = permissionPreferences.resolveStartupMode(settings, cwd);
  return remembered.mode === mode ? remembered.source : "session";
}

/**
 * Builds the snapshot from already gathered facts. `shell`, `network`, `trust` and `environment` may be
 * undefined when unavailable; the row then says so instead of guessing.
 */
function buildEffectiveRules({ mode: requested, settings, cwd, workbench, sessionId, shell, network, trust, environment, at = Date.now() }) {
  const mode = normalizePermissionMode(requested);
  const trusted = trust?.state === "trusted";
  const effectivePermissionRules = trusted
    ? resolveWorkspaceRules(settings?.permissionRules, cwd, true)
    : readRules(settings?.permissionRules);
  return {
    at,
    cwd,
    sessionId: sessionId ?? null,
    mode: { value: mode, source: modeSource(mode, settings, cwd), bypassUnlocked: permissionPreferences.bypassUnlocked(settings) },
    actions: workbench ? actionRows(mode) : [],
    rules: { ...effectivePermissionRules, source: "settings" },
    protected: { source: "product", categories: protectedPathCatalog(), git: "denied",
      planBehavior: mode === "plan" ? "denied" : mode === "bypass" ? "allowed" : "asks" },
    network: network
      ? { policy: network.policy === "internet-client" ? "internet-client" : "blocked", granted: network.granted ?? network.policy,
        source: network.grantId ? "session-grant" : "default", ...(network.reason ? { reason: String(network.reason) } : {}) }
      : { policy: "blocked", granted: "blocked", source: "default", unavailable: true },
    trust: trust
      ? { state: trust.state, source: trust.state === "none" ? "product" : trust.decidedAt ? "folder" : "product",
        resources: Array.isArray(trust.resources) ? trust.resources.slice(0, 20).map((item) => ({ id: String(item?.id ?? ""), effect: item?.effect === "text" ? "text" : "never" })) : [] }
      : { state: "unavailable", source: "product", resources: [] },
    sandbox: {
      available: Boolean(shell?.shell?.available),
      ...(shell?.shell?.reason ? { reason: String(shell.shell.reason) } : {}),
      managedWorktree: Boolean(shell?.managedWorktree),
      isolation: "windows-appcontainer",
      writable: shell?.managedWorktree ? [cwd] : [],
      inherit: environment?.inherit ?? "core",
      toolchains: Array.isArray(environment?.toolchains) ? environment.toolchains.map(({ directory, tools }) => ({ directory, tools })) : [],
      source: environment ? "settings" : "product",
    },
  };
}

/**
 * describe(record) gathers the facts for the window's current session. Every source may fail on its own;
 * the snapshot then marks that row unavailable.
 */
function createEffectiveRules({ readAppSettings, workspaceToolsEnabled, sessionIdFor, powerShellHost, trustView }) {
  for (const [name, value] of Object.entries({ readAppSettings, workspaceToolsEnabled, sessionIdFor, powerShellHost, trustView })) {
    if (typeof value !== "function") throw new TypeError(`${name} is required`);
  }
  async function describe(record) {
    const cwd = record.config.cwd;
    const settings = readAppSettings();
    const workbench = workspaceToolsEnabled(record.config);
    const sessionId = workbench ? await sessionIdFor(record).catch(() => undefined) : undefined;
    const host = workbench ? powerShellHost() : undefined;
    const [shell, network, environment] = await Promise.all([
      host ? host.inspect({ sessionId, cwd }).catch(() => undefined) : undefined,
      host && sessionId ? host.networkPolicy({ sessionId, cwd }).catch(() => undefined) : undefined,
      host ? host.sandboxEnvironmentSummary().catch(() => undefined) : undefined,
    ]);
    let trust;
    try { trust = trustView(cwd); } catch { trust = undefined; }
    return buildEffectiveRules({ mode: record.config.permissionMode, settings, cwd, workbench, sessionId, shell, network, trust, environment });
  }
  return Object.freeze({ describe });
}

module.exports = { createEffectiveRules, buildEffectiveRules, ACTIONS };
