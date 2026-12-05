"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createReceiptStore } = require("./store.cjs");
const { analyzeSpecGuard } = require("./spec-guard.cjs");
const { resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");

const DEFAULT_CONFIG = Object.freeze({
  thinkNormalizer: true,
  thinkMaxChars: 24_000,
  trigramBreaker: true,
  toolArgRepair: true,
  fuzzyPatch: true,
  loopBreaker: true,
  identicalErrorLimit: 3,
  pingPongCycles: 2,
  consecutiveErrorLimit: 5,
  specGuard: true,
});

function sanitizeConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const clampInt = (val, min, max, fallback) => {
    const n = Number(val);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
  };
  return {
    thinkNormalizer: typeof src.thinkNormalizer === "boolean" ? src.thinkNormalizer : DEFAULT_CONFIG.thinkNormalizer,
    thinkMaxChars: clampInt(src.thinkMaxChars, 0, 200_000, DEFAULT_CONFIG.thinkMaxChars),
    trigramBreaker: typeof src.trigramBreaker === "boolean" ? src.trigramBreaker : DEFAULT_CONFIG.trigramBreaker,
    toolArgRepair: typeof src.toolArgRepair === "boolean" ? src.toolArgRepair : DEFAULT_CONFIG.toolArgRepair,
    fuzzyPatch: typeof src.fuzzyPatch === "boolean" ? src.fuzzyPatch : DEFAULT_CONFIG.fuzzyPatch,
    loopBreaker: typeof src.loopBreaker === "boolean" ? src.loopBreaker : DEFAULT_CONFIG.loopBreaker,
    identicalErrorLimit: clampInt(src.identicalErrorLimit, 2, 10, DEFAULT_CONFIG.identicalErrorLimit),
    pingPongCycles: clampInt(src.pingPongCycles, 2, 8, DEFAULT_CONFIG.pingPongCycles),
    consecutiveErrorLimit: clampInt(src.consecutiveErrorLimit, 3, 20, DEFAULT_CONFIG.consecutiveErrorLimit),
    specGuard: typeof src.specGuard === "boolean" ? src.specGuard : DEFAULT_CONFIG.specGuard,
  };
}

function readConfigFile(configPath) {
  try {
    if (!fs.existsSync(configPath)) return { ...DEFAULT_CONFIG };
    return sanitizeConfig(JSON.parse(fs.readFileSync(configPath, "utf8")));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfigAtomic(configPath, config) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, configPath);
}

function sha256File(filePath) {
  try {
    const data = fs.readFileSync(filePath);
    return createHash("sha256").update(data).digest("hex");
  } catch {
    return null;
  }
}

function parseSentinelLine(line, prefix) {
  const idx = line.indexOf(prefix);
  if (idx < 0) return null;
  const raw = line.slice(idx + prefix.length).trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sendToRecord(record, channel, payload) {
  try {
    if (record && !record.closed && record.window && !record.window.isDestroyed()) {
      record.window.webContents.send(channel, payload);
    }
  } catch {
    // Window closed during event delivery.
  }
}

/**
 * Installs the Wave 4 Receipts & Reliability Shield desktop domain.
 * Matches the frozen seam in `electron/wave4-registry.cjs` and `electron/preload.cjs`.
 */
function installReceiptsDomain(ctx = {}) {
  const ipcMain = ctx.ipcMain;
  const recordForEvent = ctx.recordForEvent;
  const userData = ctx.userData || path.join(ctx.rootDir || process.cwd(), ".beichen-state");
  const workbenchDir = path.join(userData, "workbench");
  const configPath = path.join(workbenchDir, "reliability-config.json");
  const store = createReceiptStore({ stateDir: workbenchDir });

  let config = readConfigFile(configPath);
  const turnBuffers = new WeakMap();

  const getTurnBuffer = (record) => {
    let buf = turnBuffers.get(record);
    if (!buf) {
      buf = {
        repairs: [],
        commands: [],
        files: [],
        diff: "",
        kvStabilityPct: null,
        stopReason: null,
        errorMessage: null,
      };
      turnBuffers.set(record, buf);
    }
    return buf;
  };

  const resolveConfiguredBaseUrl = (provider, modelId) => {
    if (typeof ctx.readAppSettings !== "function") return "";
    try {
      const settings = ctx.readAppSettings();
      const apis = Array.isArray(settings?.customApis) ? settings.customApis : [];
      const found = apis.find((api) =>
        api && (
          (provider && api.providerId === provider) ||
          (modelId && api.modelId === modelId)
        ),
      );
      return typeof found?.baseUrl === "string" ? found.baseUrl.trim() : "";
    } catch {
      return "";
    }
  };

  const observeEvent = (record, payload) => {
    if (!record || !payload || typeof payload !== "object") return;
    const buf = getTurnBuffer(record);
    if (payload.type === "agent_start") {
      buf.stopReason = null;
      buf.errorMessage = null;
      return;
    }
    if ((payload.type === "message_end" || payload.type === "turn_end") && payload.message?.role === "assistant") {
      if (payload.message.stopReason) buf.stopReason = String(payload.message.stopReason);
      if (payload.message.errorMessage) buf.errorMessage = String(payload.message.errorMessage);
      return;
    }
    if (payload.type === "auto_retry_end" && payload.success === false) {
      buf.stopReason = "error";
      buf.errorMessage = String(payload.finalError || payload.error || "auto_retry_failed");
      return;
    }
    if (payload.type === "agent_end" && Array.isArray(payload.messages)) {
      const lastAssistant = [...payload.messages].reverse().find((m) => m && m.role === "assistant");
      if (lastAssistant?.stopReason) buf.stopReason = String(lastAssistant.stopReason);
      if (lastAssistant?.errorMessage) buf.errorMessage = String(lastAssistant.errorMessage);
    }
  };

  const resolveSessionId = (record, explicitSessionId) => {
    if (typeof explicitSessionId === "string" && explicitSessionId.trim()) return explicitSessionId.trim();
    try {
      const life = ctx.getWorkbenchRuntime?.()?.life?.(record);
      if (life?.session?.id) return life.session.id;
    } catch {
      // Fallback below.
    }
    return record?.config?.cwd ? `cwd:${createHash("sha256").update(String(record.config.cwd)).digest("hex").slice(0, 12)}` : "default";
  };

  const handleReliabilityLine = (record, line) => {
    const rel = parseSentinelLine(line, "BEICHEN_RELIABILITY_EVENT ");
    if (rel) {
      const buf = getTurnBuffer(record);
      if (rel.type === "loop-tripped") {
        buf.repairs.push({ kind: "loop-tripped", toolName: rel.toolName, detail: rel.summary });
        sendToRecord(record, "reliability:loop-tripped", rel);
      } else if (rel.type === "tool-repaired") {
        buf.repairs.push({ kind: "tool-arg-repair", toolName: rel.toolName, stages: rel.stages });
      } else if (rel.type === "loop-nudge") {
        buf.repairs.push({ kind: "loop-nudge", toolName: rel.toolName, detail: rel.kind });
      } else if (rel.type === "command-finished") {
        buf.commands.push({ command: rel.command, exitCode: rel.exitCode });
      }
      return;
    }
    const ctxReport = parseSentinelLine(line, "BEICHEN_CONTEXT_REPORT ");
    if (ctxReport && typeof ctxReport.prefixStabilityPct === "number") {
      getTurnBuffer(record).kvStabilityPct = ctxReport.prefixStabilityPct;
    }
  };

  // Register frozen IPC handlers (`electron/preload.cjs` window.beichen.reliability).
  if (ipcMain && typeof ipcMain.handle === "function") {
    ipcMain.handle("reliability:config-get", async () => ({ ...config }));
    ipcMain.handle("reliability:config-save", async (_event, patch) => {
      config = sanitizeConfig({ ...config, ...(patch && typeof patch === "object" ? patch : {}) });
      writeConfigAtomic(configPath, config);
      return { ...config };
    });
    ipcMain.handle("reliability:receipts-list", async (event, sessionId) => {
      const record = typeof recordForEvent === "function" ? recordForEvent(event) : undefined;
      const targetSession = resolveSessionId(record, sessionId);
      return store.list(targetSession);
    });
  }

  function bindBackend(record, backend) {
    const closers = [];
    if (backend && typeof backend.onStderr === "function") {
      const off = backend.onStderr((chunk) => {
        for (const line of String(chunk || "").split(/\r?\n/)) {
          if (line.includes("BEICHEN_RELIABILITY_EVENT ") || line.includes("BEICHEN_CONTEXT_REPORT ")) {
            handleReliabilityLine(record, line);
          }
        }
      });
      if (typeof off === "function") closers.push(off);
    }
    return {
      environment: {
        BEICHEN_RELIABILITY_CONFIG: JSON.stringify(config),
      },
      close() {
        for (const fn of closers) {
          try { fn(); } catch { /* ignore */ }
        }
      },
    };
  }

  function recordTurn(record, payload = {}) {
    if (!record) return null;
    const buf = getTurnBuffer(record);
    const sessionId = resolveSessionId(record, payload.sessionId);
    const cwd = record?.config?.cwd || payload.cwd;

    const files = Array.isArray(payload.files)
      ? payload.files.map((item) => {
        const relPath = String(item.path || "");
        const abs = cwd && relPath ? path.resolve(cwd, relPath) : null;
        return {
          path: relPath,
          action: item.action || "update",
          beforeSha256: item.beforeSha256 ?? null,
          afterSha256: item.afterSha256 ?? (abs ? sha256File(abs) : null),
          ...(item.matchMode ? { matchMode: item.matchMode } : {}),
        };
      })
      : buf.files;

    const diff = typeof payload.diff === "string" ? payload.diff : buf.diff;
    const commands = Array.isArray(payload.commands) ? payload.commands : buf.commands;
    const repairs = Array.isArray(payload.repairs) ? [...buf.repairs, ...payload.repairs] : buf.repairs;
    const kvStabilityPct = typeof payload.kvStabilityPct === "number" ? payload.kvStabilityPct : buf.kvStabilityPct;

    let specGuard = config.specGuard
      ? analyzeSpecGuard({ diff, files })
      : { status: "pass", findings: [], summary: { total: 0, failCount: 0, warnCount: 0, weakenedAssertions: 0, secretTouches: 0 } };

    let run = null;
    try {
      run = ctx.getWorkbenchRuntime?.()?.life?.(record)?.run || null;
    } catch {
      run = null;
    }

    const stopReason = String(
      payload.stopReason || payload.message?.stopReason || buf.stopReason || run?.stopReason || "",
    ).toLowerCase();
    const errorMessage = String(
      payload.errorMessage || payload.error || payload.message?.errorMessage || buf.errorMessage || "",
    ).trim();
    const isAborted =
      payload.status === "aborted" ||
      payload.status === "cancelled" ||
      payload.aborted === true ||
      payload.cancelled === true ||
      stopReason === "aborted" ||
      run?.cancelled === true;
    const isFailed =
      !isAborted && (
        payload.status === "failed" ||
        payload.status === "error" ||
        Boolean(errorMessage) ||
        stopReason === "error" ||
        stopReason === "length" ||
        run?.task?.state === "failed"
      );
    const status = isAborted ? "aborted" : isFailed ? "failed" : "passed";

    if (status === "failed" && specGuard.status !== "fail") {
      const detail = errorMessage || "Turn failed";
      specGuard = {
        status: "fail",
        findings: [
          ...(specGuard.findings || []),
          {
            id: "turn-failed",
            severity: "fail",
            rule: "turn-error",
            file: "",
            summaryZh: `回合执行失败：${detail}`,
            summaryEn: `Turn failed: ${detail}`,
          },
        ],
        summary: {
          ...(specGuard.summary || { total: 0, failCount: 0, warnCount: 0, weakenedAssertions: 0, secretTouches: 0 }),
          total: (specGuard.summary?.total || 0) + 1,
          failCount: (specGuard.summary?.failCount || 0) + 1,
        },
      };
    } else if (status === "aborted" && specGuard.status === "pass") {
      specGuard = {
        status: "warn",
        findings: [
          ...(specGuard.findings || []),
          {
            id: "turn-aborted",
            severity: "warn",
            rule: "turn-aborted",
            file: "",
            summaryZh: "回合已中止",
            summaryEn: "Turn aborted",
          },
        ],
        summary: {
          ...(specGuard.summary || { total: 0, failCount: 0, warnCount: 0, weakenedAssertions: 0, secretTouches: 0 }),
          total: (specGuard.summary?.total || 0) + 1,
          warnCount: (specGuard.summary?.warnCount || 0) + 1,
        },
      };
    }

    const rawOrigin = payload.origin && typeof payload.origin === "object"
      ? payload.origin
      : {
        provider: record?.config?.provider || "unknown",
        modelId: record?.config?.modelId || "unknown",
        baseUrl: record?.config?.baseUrl,
      };
    const resolvedBaseUrl = rawOrigin.baseUrl
      || resolveModelTargetWithBaseUrl(rawOrigin, {
        readAppSettings: ctx.readAppSettings,
        piAgentDir: ctx.piAgentDir,
      }).baseUrl
      || undefined;
    const origin = {
      ...rawOrigin,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
    };

    const receipt = store.append(sessionId, {
      turnId: payload.turnId || payload.id || `turn-${Date.now()}`,
      status,
      origin,
      kvStabilityPct,
      files,
      commands,
      repairs,
      diff,
      specGuard,
    });

    // Reset per-turn accumulator for the next turn.
    buf.repairs = [];
    buf.commands = [];
    buf.files = [];
    buf.diff = "";
    buf.stopReason = null;
    buf.errorMessage = null;

    sendToRecord(record, "reliability:receipt-ready", receipt);
    return receipt;
  }

  function dispose() {
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of ["reliability:config-get", "reliability:config-save", "reliability:receipts-list"]) {
        try { ipcMain.removeHandler(channel); } catch { /* ignore */ }
      }
    }
  }

  return {
    getConfig: () => ({ ...config }),
    saveConfig(patch) {
      config = sanitizeConfig({ ...config, ...(patch && typeof patch === "object" ? patch : {}) });
      writeConfigAtomic(configPath, config);
      return { ...config };
    },
    getReceipts: (sessionId) => store.list(sessionId),
    verifyChain: (sessionId) => store.verify(sessionId),
    observeLine: handleReliabilityLine,
    observeEvent,
    bindBackend,
    recordTurn,
    dispose,
  };
}

module.exports = {
  DEFAULT_CONFIG,
  sanitizeConfig,
  installReceiptsDomain,
};
