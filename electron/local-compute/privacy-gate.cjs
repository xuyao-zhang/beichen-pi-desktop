"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readState, writeJsonAtomic } = require("../config/atomic-json.cjs");
const { isLoopbackUrl, isLoopbackTarget } = require("./local-compat.cjs");

const PRIVACY_MODES = Object.freeze(["air-gapped", "hybrid", "cloud"]);
const PRIVACY_MODE_SET = new Set(PRIVACY_MODES);
const GLOBAL_PRIVACY_KEY = Symbol.for("beichen.main.privacyGate");

function normalizePrivacyMode(value, fallback = "cloud") {
  const cleaned = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (PRIVACY_MODE_SET.has(cleaned)) return cleaned;
  return fallback;
}

function getActivePrivacyGate() {
  return globalThis[GLOBAL_PRIVACY_KEY] || null;
}

function setActivePrivacyGate(gate) {
  if (gate) globalThis[GLOBAL_PRIVACY_KEY] = gate;
  else delete globalThis[GLOBAL_PRIVACY_KEY];
}

/**
 * 5-Way Fail-Closed Air-Gapped Privacy Gate (VETO-4):
 * 1. Block non-loopback model requests & cloud fallback
 * 2. Disable web_search / web_fetch
 * 3. Lock AppContainer network: blocked
 * 4. Block remote HTTP MCP servers (allow stdio + strictly loopback HTTP/SSE)
 * 5. Hide cloud/relay presets & block non-loopback custom API saves in Air-Gapped mode
 */
function createPrivacyGate({ filePath, modeFilePath, initialMode, onChanged, registerGlobal = false } = {}) {
  let mode = normalizePrivacyMode(initialMode, "cloud");

  if (filePath && !initialMode) {
    try {
      const read = readState(filePath);
      if (read?.value && typeof read.value === "object") {
        mode = normalizePrivacyMode(read.value.mode, "cloud");
      }
    } catch {
      mode = "cloud";
    }
  }

  function syncSidecarFile() {
    if (!modeFilePath) return;
    try {
      fs.mkdirSync(path.dirname(modeFilePath), { recursive: true, mode: 0o700 });
      writeJsonAtomic(modeFilePath, { mode, updatedAt: Date.now() }, { backup: false });
    } catch {
      // Sidecar sync failure must not crash main process; env fallback remains active.
    }
  }

  syncSidecarFile();

  function getMode() {
    return mode;
  }

  function isAirGapped() {
    return mode === "air-gapped";
  }

  function setMode(nextMode) {
    const normalized = normalizePrivacyMode(nextMode, "");
    if (!normalized) {
      throw new Error(`Invalid privacy mode: ${String(nextMode)}`);
    }
    mode = normalized;
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      writeJsonAtomic(filePath, { mode, updatedAt: Date.now() }, { backup: false });
    }
    syncSidecarFile();
    const status = getStatus();
    try {
      onChanged?.(status);
    } catch {
      // Listener errors never block mode transitions.
    }
    return status;
  }

  // Lock 1: Block non-loopback model requests & cloud fallback.
  function assertModelAllowed(target) {
    if (!isAirGapped()) return { allowed: true, mode };
    if (!target || typeof target !== "object") {
      return {
        allowed: false,
        code: "airgap_cloud_model_blocked",
        reason: "Air-Gapped mode requires an explicit loopback local model target.",
      };
    }
    if (isLoopbackTarget(target)) return { allowed: true, mode };
    return {
      allowed: false,
      code: "airgap_cloud_model_blocked",
      reason: `Air-Gapped privacy mode blocks non-loopback model ${target.provider || "unknown"}/${target.modelId || "unknown"}.`,
    };
  }

  function filterRouteCandidates(candidates) {
    if (!Array.isArray(candidates)) return [];
    if (!isAirGapped()) return candidates;
    return candidates.filter((entry) => {
      const target = entry?.selection ?? entry;
      return isLoopbackTarget(target);
    });
  }

  // Lock 2: Disable web_search / web_fetch.
  function assertWebToolAllowed(action = "web") {
    if (!isAirGapped()) return { allowed: true, mode };
    return {
      allowed: false,
      code: "airgap_web_blocked",
      reason: `Air-Gapped privacy mode blocks ${action}.`,
    };
  }

  // Lock 3: Lock AppContainer network: blocked.
  function resolveSandboxNetwork(requestedPolicy = "blocked") {
    if (isAirGapped()) return "blocked";
    return requestedPolicy === "internet-client" ? "internet-client" : "blocked";
  }

  // Lock 4: Block remote HTTP/SSE MCP servers (stdio + strictly loopback HTTP allowed).
  function assertMcpServerAllowed(serverLike) {
    if (!isAirGapped()) return { allowed: true, mode };
    if (!serverLike || typeof serverLike !== "object") {
      return { allowed: false, code: "airgap_remote_mcp_blocked", reason: "Invalid MCP server config in Air-Gapped mode." };
    }
    const item = serverLike.item || serverLike;
    const config = serverLike.config || serverLike;
    const transport = String(item.transport || config.transport || "").toLowerCase();
    if (transport === "stdio") return { allowed: true, mode };

    const endpoint = String(config.url || item.endpointOrigin || config.endpointOrigin || "").trim();
    if (endpoint && isLoopbackUrl(endpoint)) return { allowed: true, mode };

    return {
      allowed: false,
      code: "airgap_remote_mcp_blocked",
      reason: `Air-Gapped privacy mode blocks remote HTTP MCP server (${endpoint || transport || "remote"}).`,
    };
  }

  // Lock 5: Hide cloud/relay presets & block non-loopback custom API endpoints in Air-Gapped mode.
  function shouldHideCloudPresets() {
    return isAirGapped();
  }

  function assertCustomApiAllowed(input) {
    if (!isAirGapped()) return { allowed: true, mode };
    if (input && typeof input.baseUrl === "string" && isLoopbackUrl(input.baseUrl)) {
      return { allowed: true, mode };
    }
    return {
      allowed: false,
      code: "airgap_cloud_preset_blocked",
      reason: "Air-Gapped privacy mode only allows loopback (127.0.0.1 / localhost) custom API endpoints.",
    };
  }

  function getStatus() {
    return {
      mode,
      airGapped: isAirGapped(),
      locks: {
        cloudModelsBlocked: isAirGapped(),
        webToolsBlocked: isAirGapped(),
        sandboxNetworkLocked: isAirGapped(),
        remoteMcpBlocked: isAirGapped(),
        cloudPresetsHidden: isAirGapped(),
      },
      modeFilePath: modeFilePath || null,
    };
  }

  const gate = {
    getMode,
    setMode,
    isAirGapped,
    getStatus,
    assertModelAllowed,
    filterRouteCandidates,
    assertWebToolAllowed,
    resolveSandboxNetwork,
    assertMcpServerAllowed,
    shouldHideCloudPresets,
    assertCustomApiAllowed,
    dispose() {
      if (registerGlobal && getActivePrivacyGate() === gate) {
        setActivePrivacyGate(null);
      }
      if (modeFilePath) {
        try { fs.rmSync(modeFilePath, { force: true }); } catch { /* ignore */ }
      }
    },
  };

  if (registerGlobal) setActivePrivacyGate(gate);
  return gate;
}

module.exports = {
  PRIVACY_MODES,
  normalizePrivacyMode,
  createPrivacyGate,
  getActivePrivacyGate,
  setActivePrivacyGate,
};
