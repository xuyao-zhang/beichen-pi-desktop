"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("../config/atomic-json.cjs");
const {
  CUSTOM_PROVIDER_PREFIX,
  envNameForProvider,
  mergeManagedProviders,
  normalizeCustomApiInput,
} = require("../custom-api.cjs");
const { isLocalModelUrl, isLocalProviderId } = require("./local-compat.cjs");
const { createPrivacyGate } = require("./privacy-gate.cjs");
const { candidateToCustomApiInput, scanLocalRadar } = require("./radar.cjs");
const { createGpuTelemetryMonitor } = require("./gpu-telemetry.cjs");
const { buildCloudEscalationPreview, distillLocalContextChunk } = require("./cascade.cjs");

function broadcastToWindows(windows, channel, payload) {
  if (!windows) return;
  const records = typeof windows.values === "function" ? windows.values() : Array.isArray(windows) ? windows : [];
  for (const record of records) {
    if (record && !record.closed && record.window && !record.window.isDestroyed?.()) {
      try {
        record.window.webContents.send(channel, payload);
      } catch {
        // Closed renderer window cannot disrupt main-process broadcast.
      }
    }
  }
}

function readModelMetadata(piAgentDir, providerId, modelId) {
  if (!piAgentDir || !providerId) return null;
  try {
    const filePath = path.join(piAgentDir, "models.json");
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const provider = parsed?.providers?.[providerId];
    if (!provider || typeof provider !== "object") return null;
    const model = Array.isArray(provider.models)
      ? provider.models.find((entry) => entry?.id === modelId) || provider.models[0]
      : null;
    return {
      baseUrl: model?.baseUrl || provider.baseUrl || "",
      contextWindow: Number(model?.contextWindow) || 0,
      api: model?.api || provider.api || "",
    };
  } catch {
    return null;
  }
}

/**
 * Frozen Wave 4 main-process registrar contract expected by electron/wave4-registry.cjs:
 * installLocalComputeDomain(ctx): { bindBackend(record, backend), privacyGate, radar, gpu, cascade, dispose() }
 */
function installLocalComputeDomain(ctx = {}) {
  const {
    ipcMain,
    userData,
    windows,
    piAgentDir,
    readAppSettings,
    writeAppSettings,
    readJson,
    clearModelRuntime,
  } = ctx;

  const baseDir = userData || path.join(process.cwd(), ".beichen-local-compute");
  const privacyPath = path.join(baseDir, "privacy-mode.json");
  const privacySidecarPath = path.join(baseDir, "workbench", "privacy-mode-live.json");

  const privacyGate = createPrivacyGate({
    filePath: privacyPath,
    modeFilePath: privacySidecarPath,
    registerGlobal: true,
    onChanged(status) {
      broadcastToWindows(windows, "local-compute:privacy-changed", status);
    },
  });

  const gpu = createGpuTelemetryMonitor({
    onUpdate(snapshot) {
      broadcastToWindows(windows, "local-compute:gpu-update", snapshot);
    },
    onCliffAlert(alertPayload) {
      broadcastToWindows(windows, "local-compute:cliff-alert", alertPayload);
    },
  });

  let lastRadarCandidates = [];

  async function scanRadar(options) {
    const candidates = await scanLocalRadar(options);
    lastRadarCandidates = candidates;
    // Feed Ollama spillover / real n_ctx hints into GPU monitor if a loaded local model exists.
    const loaded = candidates.find((c) => c.loaded) || candidates[0];
    if (loaded) {
      gpu.updateContextMetrics({
        realContextWindow: loaded.contextWindow,
        sizeBytes: loaded.sizeBytes || 0,
        sizeVramBytes: loaded.sizeVramBytes,
      });
    }
    return candidates;
  }

  async function adoptCandidate(candidate) {
    const rawInput = candidateToCustomApiInput(candidate);
    const providerId = `${CUSTOM_PROVIDER_PREFIX}${crypto.createHash("sha256").update(`${rawInput.baseUrl}:${rawInput.modelId}`).digest("hex").slice(0, 10)}`;
    const normalized = normalizeCustomApiInput(rawInput, { providerId });

    // Persist into app settings + Pi models.json when desktop helpers are available.
    if (typeof readAppSettings === "function" && typeof writeAppSettings === "function") {
      const existingSettings = readAppSettings() || {};
      const existingList = Array.isArray(existingSettings.customApis) ? existingSettings.customApis : [];
      const managedIds = [
        ...new Set([
          ...(Array.isArray(existingSettings.managedCustomProviderIds) ? existingSettings.managedCustomProviderIds : []),
          ...existingList.map((item) => item?.providerId).filter(Boolean),
          providerId,
        ]),
      ];
      const entryRecord = {
        ...normalized,
        updatedAt: Date.now(),
        hasApiKey: false,
      };
      const filtered = existingList.filter((item) => item?.providerId !== providerId);
      const nextEntries = [...filtered, entryRecord];

      writeAppSettings((prev) => ({
        ...(prev || {}),
        customApis: nextEntries,
        managedCustomProviderIds: [
          ...new Set([
            ...(Array.isArray(prev?.managedCustomProviderIds) ? prev.managedCustomProviderIds : []),
            providerId,
          ]),
        ],
      }));

      if (piAgentDir) {
        const modelsFile = path.join(piAgentDir, "models.json");
        const existingModels = typeof readJson === "function"
          ? readJson(modelsFile, {})
          : (() => {
              try { return JSON.parse(fs.readFileSync(modelsFile, "utf8")); } catch { return {}; }
            })();
        const merged = mergeManagedProviders(existingModels, nextEntries, managedIds);
        fs.mkdirSync(path.dirname(modelsFile), { recursive: true });
        writeJsonAtomic(modelsFile, merged, { backup: false });
      }
      // Ensure keyless env placeholder is populated so Pi CLI resolves $BEICHEN_CUSTOM_API_*
      const envName = envNameForProvider(providerId);
      if (!process.env[envName]) process.env[envName] = "local-no-key";
      if (typeof clearModelRuntime === "function") clearModelRuntime();
    }

    gpu.setLocalActive(true);
    return {
      ok: true,
      providerId,
      modelId: normalized.modelId,
      baseUrl: normalized.baseUrl,
      contextWindow: normalized.contextWindow,
      entry: normalized,
    };
  }

  function bindBackend(_record, backend) {
    const provider = backend?.config?.provider || "";
    const modelId = backend?.config?.modelId || "";
    const meta = readModelMetadata(piAgentDir, provider, modelId);
    const baseUrl = meta?.baseUrl || "";
    const isLocal = isLocalModelUrl(baseUrl) || isLocalProviderId(provider);

    // Track whether an active local model exists so GPU monitor stays strictly 0 Hz on cloud-only sessions.
    gpu.setLocalActive(isLocal);

    const compactTools = isLocal && meta?.contextWindow > 0 && meta.contextWindow <= 32_768 ? "1" : "0";
    const environment = {
      BEICHEN_PRIVACY_MODE: privacyGate.getMode(),
      BEICHEN_PRIVACY_MODE_FILE: privacySidecarPath,
      BEICHEN_COMPACT_TOOLS: compactTools,
    };

    return {
      environment,
      close() {
        gpu.setStreaming(false);
      },
    };
  }

  const channels = {
    "local-compute:radar-scan": () => scanRadar(),
    "local-compute:radar-adopt": (_event, candidate) => adoptCandidate(candidate),
    "local-compute:gpu-snapshot": () => gpu.snapshot(),
    "local-compute:gpu-watch": (_event, active) => gpu.setWatch(Boolean(active)),
    "local-compute:privacy-get": () => privacyGate.getMode(),
    "local-compute:privacy-set": (_event, nextMode) => privacyGate.setMode(nextMode),
  };

  if (ipcMain && typeof ipcMain.handle === "function") {
    for (const [channel, handler] of Object.entries(channels)) {
      ipcMain.handle(channel, handler);
    }
  }

  return {
    bindBackend,
    privacyGate,
    radar: {
      scan: scanRadar,
      adopt: adoptCandidate,
      getLastCandidates: () => lastRadarCandidates,
    },
    gpu,
    cascade: {
      buildCloudEscalationPreview: (input) => buildCloudEscalationPreview({
        privacyMode: privacyGate.getMode(),
        ...(input || {}),
      }),
      distillLocalContextChunk,
    },
    dispose() {
      if (ipcMain && typeof ipcMain.removeHandler === "function") {
        for (const channel of Object.keys(channels)) {
          ipcMain.removeHandler(channel);
        }
      }
      gpu.dispose();
      privacyGate.dispose();
    },
  };
}

module.exports = { installLocalComputeDomain };
