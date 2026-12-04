"use strict";

const { execFile } = require("node:child_process");

const DEFAULT_POLL_INTERVAL_MS = 2_500;
const NVIDIA_SMI_TIMEOUT_MS = 1_500;
const VRAM_LOW_THRESHOLD_MB = 1_228; // 1.2 GB
const CONTEXT_CLIFF_RATIO = 0.80;
const DECODE_DROP_RATIO = 0.45;

const NVIDIA_QUERY_FIELDS = [
  "index",
  "name",
  "memory.used",
  "memory.total",
  "memory.free",
  "utilization.gpu",
  "temperature.gpu",
];

function parseNvidiaSmiCsv(stdout) {
  const gpus = [];
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 7) continue;
    const index = Number.parseInt(parts[0], 10);
    const name = parts[1] || `GPU ${index}`;
    const usedMb = Number.parseFloat(parts[2]);
    const totalMb = Number.parseFloat(parts[3]);
    const freeMb = Number.parseFloat(parts[4]);
    const utilPct = Number.parseFloat(parts[5]);
    const tempC = Number.parseFloat(parts[6]);
    if (!Number.isFinite(usedMb) || !Number.isFinite(totalMb) || totalMb <= 0) continue;
    gpus.push({
      index: Number.isFinite(index) ? index : gpus.length,
      name,
      usedMb: Math.round(usedMb),
      totalMb: Math.round(totalMb),
      freeMb: Number.isFinite(freeMb) ? Math.round(freeMb) : Math.max(0, Math.round(totalMb - usedMb)),
      utilizationPct: Number.isFinite(utilPct) ? Math.round(utilPct) : 0,
      temperatureC: Number.isFinite(tempC) ? Math.round(tempC) : null,
      usedPct: Math.max(0, Math.min(100, Math.round((usedMb / totalMb) * 100))),
    });
  }
  return gpus;
}

/**
 * Strictly read-only GPU/VRAM probe using child_process.execFile(..., { shell: false }).
 * Never uses shell: true, never runs mutating commands, degrades gracefully when unavailable.
 */
function readGpuSnapshot({ execFileFn = execFile } = {}) {
  return new Promise((resolve) => {
    const args = [`--query-gpu=${NVIDIA_QUERY_FIELDS.join(",")}`, "--format=csv,noheader,nounits"];
    try {
      execFileFn(
        "nvidia-smi",
        args,
        { shell: false, timeout: NVIDIA_SMI_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
        (error, stdout) => {
          if (error) {
            resolve({
              available: false,
              vendor: "none",
              gpus: [],
              primary: null,
              timestamp: Date.now(),
            });
            return;
          }
          const gpus = parseNvidiaSmiCsv(stdout);
          const primary = gpus[0] || null;
          resolve({
            available: gpus.length > 0,
            vendor: gpus.length > 0 ? "nvidia" : "none",
            gpus,
            primary,
            timestamp: Date.now(),
          });
        },
      );
    } catch {
      resolve({
        available: false,
        vendor: "none",
        gpus: [],
        primary: null,
        timestamp: Date.now(),
      });
    }
  });
}

/**
 * Evaluates all 4 Context-Cliff & Silent-Truncation signals:
 * 1. Context usage >= 80% of real n_ctx
 * 2. Free VRAM < 1.2 GB (1228 MB)
 * 3. Ollama/local size_vram < size (CPU spillover)
 * 4. Decode tok/s dropped below 45% of session baseline
 */
function evaluateContextCliff({
  gpuSnapshot,
  activeContextTokens = 0,
  realContextWindow = 0,
  sizeBytes = 0,
  sizeVramBytes,
  decodeTokPerSec = 0,
  baselineDecodeTokPerSec = 0,
} = {}) {
  const alerts = [];

  if (realContextWindow > 0 && activeContextTokens > 0) {
    const ratio = activeContextTokens / realContextWindow;
    if (ratio >= CONTEXT_CLIFF_RATIO) {
      alerts.push({
        kind: "context_pressure",
        severity: ratio >= 0.92 ? "critical" : "warning",
        pct: Math.round(ratio * 100),
        activeContextTokens,
        realContextWindow,
        hint: "Enable KV cache quantization (q8_0) or compact old tool outputs to prevent silent truncation.",
      });
    }
  }

  const primaryGpu = gpuSnapshot?.primary;
  if (primaryGpu && Number.isFinite(primaryGpu.freeMb) && primaryGpu.freeMb < VRAM_LOW_THRESHOLD_MB) {
    alerts.push({
      kind: "vram_low",
      severity: primaryGpu.freeMb < 600 ? "critical" : "warning",
      freeMb: primaryGpu.freeMb,
      totalMb: primaryGpu.totalMb,
      hint: "Free VRAM is below 1.2 GB; set OLLAMA_KV_CACHE_TYPE=q8_0 or reduce n_ctx to avoid CPU offload cliff.",
    });
  }

  if (sizeBytes > 0 && typeof sizeVramBytes === "number" && Number.isFinite(sizeVramBytes) && sizeVramBytes < sizeBytes) {
    const offloadPct = Math.round(((sizeBytes - sizeVramBytes) / sizeBytes) * 100);
    alerts.push({
      kind: "cpu_spillover",
      severity: offloadPct >= 20 ? "critical" : "warning",
      sizeBytes,
      sizeVramBytes,
      offloadPct,
      hint: `${offloadPct}% of model weights spilled to system RAM; switch to a smaller quant or enable q8_0 KV cache.`,
    });
  }

  if (baselineDecodeTokPerSec >= 5 && decodeTokPerSec > 0 && decodeTokPerSec < baselineDecodeTokPerSec * DECODE_DROP_RATIO) {
    alerts.push({
      kind: "decode_drop",
      severity: "warning",
      decodeTokPerSec: Math.round(decodeTokPerSec * 10) / 10,
      baselineDecodeTokPerSec: Math.round(baselineDecodeTokPerSec * 10) / 10,
      hint: "Decode speed dropped more than 55% below baseline; context pressure or VRAM spillover likely.",
    });
  }

  return alerts;
}

/**
 * Zero-Idle GPU Telemetry Monitor:
 * Polls strictly at 2.5s ONLY when local compute is active AND (HUD watched OR streaming).
 * Strictly 0 Hz when idle or on cloud-only profiles.
 */
function createGpuTelemetryMonitor({
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  execFileFn = execFile,
  onUpdate,
  onCliffAlert,
} = {}) {
  let watched = false;
  let streaming = false;
  let localActive = false;
  let timer = null;
  let inFlight = false;
  let pollCount = 0;
  let lastSnapshot = null;
  let contextState = {
    activeContextTokens: 0,
    realContextWindow: 0,
    sizeBytes: 0,
    sizeVramBytes: undefined,
    prefillTokPerSec: 0,
    decodeTokPerSec: 0,
    baselineDecodeTokPerSec: 0,
    ttftMs: 0,
  };

  function shouldPoll() {
    return localActive && (watched || streaming);
  }

  async function sampleNow() {
    if (inFlight) return lastSnapshot;
    inFlight = true;
    try {
      pollCount += 1;
      const snapshot = await readGpuSnapshot({ execFileFn });
      const alerts = evaluateContextCliff({
        gpuSnapshot: snapshot,
        ...contextState,
      });
      const enriched = {
        ...snapshot,
        metrics: {
          prefillTokPerSec: contextState.prefillTokPerSec,
          decodeTokPerSec: contextState.decodeTokPerSec,
          baselineDecodeTokPerSec: contextState.baselineDecodeTokPerSec,
          ttftMs: contextState.ttftMs,
          activeContextTokens: contextState.activeContextTokens,
          realContextWindow: contextState.realContextWindow,
        },
        alerts,
      };
      lastSnapshot = enriched;
      try { onUpdate?.(enriched); } catch { /* ignore listener errors */ }
      if (alerts.length > 0) {
        try { onCliffAlert?.({ alerts, snapshot: enriched }); } catch { /* ignore listener errors */ }
      }
      return enriched;
    } finally {
      inFlight = false;
    }
  }

  function reconcileTimer() {
    if (shouldPoll()) {
      if (!timer) {
        timer = setInterval(() => {
          if (!shouldPoll()) {
            stopTimer();
            return;
          }
          void sampleNow();
        }, pollIntervalMs);
        timer.unref?.();
        void sampleNow();
      }
    } else {
      stopTimer();
    }
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    setWatch(active) {
      watched = Boolean(active);
      reconcileTimer();
      return { active: shouldPoll(), watched };
    },
    setStreaming(active) {
      streaming = Boolean(active);
      reconcileTimer();
    },
    setLocalActive(active) {
      localActive = Boolean(active);
      reconcileTimer();
    },
    updateContextMetrics(patch = {}) {
      contextState = { ...contextState, ...patch };
      if (patch.decodeTokPerSec > 0 && contextState.baselineDecodeTokPerSec === 0) {
        contextState.baselineDecodeTokPerSec = patch.decodeTokPerSec;
      }
      const alerts = evaluateContextCliff({ gpuSnapshot: lastSnapshot, ...contextState });
      if (alerts.length > 0) {
        try { onCliffAlert?.({ alerts, snapshot: lastSnapshot }); } catch { /* ignore */ }
      }
      return alerts;
    },
    snapshot() {
      return sampleNow();
    },
    getLastSnapshot() {
      return lastSnapshot;
    },
    isPolling() {
      return timer !== null;
    },
    getPollCount() {
      return pollCount;
    },
    dispose() {
      watched = false;
      streaming = false;
      localActive = false;
      stopTimer();
    },
  };
}

module.exports = {
  DEFAULT_POLL_INTERVAL_MS,
  VRAM_LOW_THRESHOLD_MB,
  CONTEXT_CLIFF_RATIO,
  DECODE_DROP_RATIO,
  parseNvidiaSmiCsv,
  readGpuSnapshot,
  evaluateContextCliff,
  createGpuTelemetryMonitor,
};
