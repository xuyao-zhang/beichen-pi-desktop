"use strict";

/**
 * Phase 3.0 plugin-style domain registrar for Wave 3 main-process domains.
 * Safely optional-loads Wave 3 domain registrars when present and degrades
 * cleanly to no-ops before their corresponding builder branches land.
 */

function loadOptionalModule(specifier) {
  try {
    return require(specifier);
  } catch (error) {
    if (error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND")) {
      const msg = String(error.message || "");
      if (msg.includes(specifier)) return null;
    }
    throw error;
  }
}

const NOOP_AGENT_STUDIO = Object.freeze({
  listAgents() {
    return [];
  },
  resolveAgent(_id) {
    return null;
  },
  dispose() {},
});

const NOOP_AMBIENT = Object.freeze({
  handleDeepLink(_url) {
    return false;
  },
  toggleQuickChat() {
    return { open: false };
  },
  dispose() {},
});

function installWave3Domains(ctx) {
  const agentsMod = loadOptionalModule("./agents/desktop.cjs");
  const agentStudio = agentsMod && typeof agentsMod.installAgentStudioDomain === "function"
    ? agentsMod.installAgentStudioDomain(ctx)
    : NOOP_AGENT_STUDIO;

  const ambientMod = loadOptionalModule("./ambient/desktop.cjs");
  const ambient = ambientMod && typeof ambientMod.installAmbientDesktopDomain === "function"
    ? ambientMod.installAmbientDesktopDomain(ctx)
    : NOOP_AMBIENT;

  const scaffoldMod = loadOptionalModule("./plugins/scaffold-ipc.cjs");
  const pluginScaffold = scaffoldMod && typeof scaffoldMod.installPluginScaffoldIpc === "function"
    ? scaffoldMod.installPluginScaffoldIpc(ctx)
    : null;

  function listAgents(cwd) {
    return agentStudio && typeof agentStudio.listAgents === "function"
      ? agentStudio.listAgents(cwd)
      : [];
  }

  function resolveAgent(id, cwd) {
    return agentStudio && typeof agentStudio.resolveAgent === "function"
      ? agentStudio.resolveAgent(id, cwd)
      : null;
  }

  function handleDeepLink(url) {
    return ambient && typeof ambient.handleDeepLink === "function"
      ? Boolean(ambient.handleDeepLink(url))
      : false;
  }

  function toggleQuickChat() {
    return ambient && typeof ambient.toggleQuickChat === "function"
      ? ambient.toggleQuickChat()
      : { open: false };
  }

  async function dispose() {
    const disposers = [
      () => pluginScaffold && typeof pluginScaffold.dispose === "function" ? pluginScaffold.dispose() : undefined,
      () => ambient && typeof ambient.dispose === "function" ? ambient.dispose() : undefined,
      () => agentStudio && typeof agentStudio.dispose === "function" ? agentStudio.dispose() : undefined,
    ];
    for (const run of disposers) {
      try {
        await run();
      } catch {
        // Individual domain teardown errors never block app shutdown.
      }
    }
  }

  return {
    agentStudio,
    ambient,
    pluginScaffold,
    listAgents,
    resolveAgent,
    handleDeepLink,
    toggleQuickChat,
    dispose,
  };
}

module.exports = { installWave3Domains };
