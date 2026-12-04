"use strict";

const path = require("node:path");
const { createSideChatTransport } = require("../side-chat/transport.cjs");
const { envNameForProvider } = require("../custom-api.cjs");
const { ArenaRunner, persistArenaOutcomeToSession } = require("./runner.cjs");

const CHANNELS = [
  "arena:start",
  "arena:cancel",
  "arena:pick-winner",
  "arena:status",
];

function installArenaDomain(ctx) {
  const {
    ipcMain,
    recordForEvent,
    ensureBackend,
    getModelRuntime,
    readAppSettings,
    readJson,
    piAgentDir,
    resolveNodeRuntime,
    resolvePiCli,
    resolveContextExtension,
    resolveSideChatResource,
    configuredChildEnvironment,
  } = ctx;

  const openReadOnlyPiTransport =
    typeof resolveNodeRuntime === "function" &&
    typeof resolvePiCli === "function" &&
    typeof resolveSideChatResource === "function" &&
    typeof resolveContextExtension === "function"
      ? createSideChatTransport({
          resolveNodeRuntime,
          resolvePiCli,
          resolveHost: () => resolveSideChatResource("side-chat-host.mjs"),
          resolveScopeExtension: () => resolveSideChatResource("side-chat-scope.ts"),
          resolveContextExtension,
          agentDirectory: () => piAgentDir,
          settingsForRecord: () => (typeof readJson === "function" ? readJson(path.join(piAgentDir, "settings.json"), {}) : {}),
          childEnvironment: () => (typeof configuredChildEnvironment === "function" ? configuredChildEnvironment() : process.env),
        })
      : null;

  async function resolvePrivacyMode() {
    if (typeof ctx.wave4?.localCompute?.getPrivacyMode === "function") {
      return await ctx.wave4.localCompute.getPrivacyMode();
    }
    const gate = typeof ctx.getPrivacyGate === "function" ? ctx.getPrivacyGate() : ctx.getLocalCompute?.()?.privacyGate;
    if (gate && typeof gate.getMode === "function") {
      return gate.getMode();
    }
    if (gate && typeof gate.isAirGapped === "function" && gate.isAirGapped()) {
      return "air-gapped";
    }
    return "cloud";
  }

  async function resolveTarget(rawTarget) {
    const settings = typeof readAppSettings === "function" ? readAppSettings() : null;
    const customList = Array.isArray(settings?.customApis) ? settings.customApis : [];
    const custom = customList.find((c) => c.providerId === rawTarget.provider);
    if (custom) {
      const envKey = process.env[envNameForProvider(custom.providerId)] || "";
      return {
        baseUrl: custom.baseUrl,
        api: custom.api || "openai-completions",
        apiKey: envKey,
        label: rawTarget.label || custom.name || custom.modelName || rawTarget.modelId,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    }

    try {
      const runtime = typeof getModelRuntime === "function" ? await getModelRuntime() : null;
      const model = runtime?.getModel?.(rawTarget.provider, rawTarget.modelId);
      if (model) {
        return {
          baseUrl: model.baseUrl || "",
          api: model.api || "openai-completions",
          label: rawTarget.label || model.name || `${model.provider}/${model.id}`,
          cost: model.cost || null,
        };
      }
    } catch {
      // Model runtime lookup is best-effort when target carries explicit baseUrl.
    }

    return {
      baseUrl: rawTarget.baseUrl || "",
      api: rawTarget.api || "openai-completions",
      label: rawTarget.label || `${rawTarget.provider}/${rawTarget.modelId}`,
    };
  }

  async function captureSnapshot(record) {
    const cwd = record?.config?.cwd || process.cwd();
    const backend = record?.backend || (typeof ensureBackend === "function" ? ensureBackend(record) : null);
    if (!backend || typeof backend.command !== "function") {
      return { cwd, sessionId: null, sessionFile: null, timeline: { entries: [], leafId: null } };
    }
    try {
      const state = await backend.command({ type: "get_state" }, 10_000);
      const timeline = await backend.command({ type: "get_entries" }, 10_000);
      return {
        cwd,
        sessionId: state?.sessionId || null,
        sessionFile: state?.sessionFile || null,
        timeline: timeline && Array.isArray(timeline.entries) ? timeline : { entries: [], leafId: null },
      };
    } catch {
      return { cwd, sessionId: null, sessionFile: null, timeline: { entries: [], leafId: null } };
    }
  }

  async function commitWinner(record, payload) {
    const backend = record?.backend || (typeof ensureBackend === "function" ? ensureBackend(record) : null);
    if (!backend || typeof backend.command !== "function") {
      throw new Error("arena_backend_unavailable");
    }
    const state = await backend.command({ type: "get_state" }, 12_000);
    const timeline = await backend.command({ type: "get_entries" }, 12_000);
    if (state?.isStreaming || state?.isCompacting) {
      throw new Error("arena_session_busy");
    }
    const sessionFile = state?.sessionFile || payload.parentSessionFile;
    if (!sessionFile) throw new Error("arena_session_file_unavailable");

    const existingEntryIds = new Set((timeline?.entries || []).map((e) => e.id).filter(Boolean));
    const baseLeafId = typeof timeline?.leafId === "string" ? timeline.leafId : payload.parentLeafId;

    const committed = await persistArenaOutcomeToSession({
      sessionFile,
      sessionId: state?.sessionId || payload.parentSessionId,
      cwd: record?.config?.cwd || payload.cwd,
      existingEntryIds,
      parentLeafId: baseLeafId,
      arenaId: payload.arenaId,
      prompt: payload.prompt,
      winnerSide: payload.winnerSide,
      runnerUpSide: payload.runnerUpSide,
      winner: payload.winner,
      runnerUp: payload.runnerUp,
    });

    await backend.command({ type: "switch_session", sessionPath: sessionFile }, 15_000);

    // Notify Branch DAG UI immediately so the Title Bar pill & SVG rail bloom on the very next frame!
    if (!record.closed && !record.window?.isDestroyed?.()) {
      try {
        record.window.webContents.send("branch-dag:changed", {
          reason: "arena-winner",
          arenaId: payload.arenaId,
          winnerEntryId: committed.winnerEntryId,
          runnerUpEntryId: committed.runnerUpEntryId,
        });
      } catch {
        // Ignore destroyed window.
      }
    }

    return committed;
  }

  const runner = new ArenaRunner({
    resolveTarget,
    getPrivacyMode: resolvePrivacyMode,
    captureSnapshot,
    openReadOnlyPiTransport,
    commitWinner,
    sendEvent(record, event) {
      if (!record || record.closed || record.window?.isDestroyed?.()) return;
      try {
        record.window.webContents.send("arena:event", event);
      } catch {
        // Ignore destroyed window.
      }
    },
  });

  ipcMain.handle("arena:start", async (event, input) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    const record = recordForEvent(event);
    return runner.start(record, input);
  });

  ipcMain.handle("arena:cancel", async (event, arenaId) => {
    const record = recordForEvent(event);
    return runner.cancel(record, arenaId);
  });

  ipcMain.handle("arena:pick-winner", async (event, input) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    const record = recordForEvent(event);
    return runner.pickWinner(record, input || {});
  });

  ipcMain.handle("arena:status", async (event) => {
    const record = recordForEvent(event);
    return runner.status(record);
  });

  return {
    runner,
    async dispose() {
      for (const channel of CHANNELS) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          // Ignore already removed handlers.
        }
      }
      await runner.dispose();
    },
  };
}

module.exports = { installArenaDomain };
