"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const { replayPlan } = require("../side-chat/snapshot.cjs");
const {
  CUSTOM_ARENA_META,
  isLocalEndpoint,
  generateEntryId,
  appendSessionEntriesAtomic,
} = require("../branch-dag/tree.cjs");

const MAX_PROMPT_BYTES = 32_000;
const MAX_RESPONSE_CHARS = 256_000;
const READ_ONLY_TOOLS = Object.freeze(["read", "grep", "find", "ls", "beichen_recall_tool_result"]);
const STREAM_TIMEOUT_MS = 90_000;

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

function replayEntriesToOpenAiMessages(entries, prompt) {
  const messages = [
    {
      role: "system",
      content: "You are answering inside Beichen Pi Multi-Model Arena in strict read-only isolated snapshot mode. Provide a clear, direct, complete answer without attempting filesystem edits.",
    },
  ];
  for (const entry of entries || []) {
    if (entry.type === "compaction" && typeof entry.summary === "string") {
      messages.push({ role: "system", content: `Previous conversation summary:\n${entry.summary}` });
      continue;
    }
    if (entry.type === "branch_summary" && typeof entry.summary === "string") {
      messages.push({ role: "system", content: `Branch summary:\n${entry.summary}` });
      continue;
    }
    if (entry.type === "custom_message" && entry.display !== false) {
      const txt = textFromContent(entry.content).trim();
      if (txt) messages.push({ role: "user", content: txt });
      continue;
    }
    if (entry.type === "message" && entry.message) {
      const role = entry.message.role;
      if (role === "user" || role === "assistant") {
        const txt = textFromContent(entry.message.content).trim();
        if (txt) messages.push({ role, content: txt });
      }
    }
  }
  messages.push({ role: "user", content: prompt });
  return messages;
}

function estimateCostUsd(contender, inputTokens, outputTokens, cacheReadTokens) {
  if (contender.runtimeKind === "local") return 0;
  const cost = contender.cost;
  if (cost && (Number(cost.input) > 0 || Number(cost.output) > 0)) {
    const inUsd = (inputTokens * (Number(cost.input) || 0)) / 1_000_000;
    const outUsd = (outputTokens * (Number(cost.output) || 0)) / 1_000_000;
    const cacheUsd = (cacheReadTokens * (Number(cost.cacheRead) || 0)) / 1_000_000;
    return Math.round((inUsd + outUsd + cacheUsd) * 1_000_000) / 1_000_000;
  }
  // Fallback conservative frontier pricing when a cloud model lacks explicit metadata.
  const fallback = ((inputTokens * 3) + (outputTokens * 15)) / 1_000_000;
  return Math.round(fallback * 1_000_000) / 1_000_000;
}

function computeKvHitPct(inputTokens, cacheReadTokens) {
  if (!Number.isFinite(inputTokens) || inputTokens <= 0) return null;
  if (!Number.isFinite(cacheReadTokens) || cacheReadTokens <= 0) return 0;
  return Math.min(100, Math.round((cacheReadTokens / inputTokens) * 1000) / 10);
}

/**
 * Direct read-only OpenAI-compatible SSE streaming client (zero tools, zero disk writes).
 */
function streamOpenAiCompatible({ baseUrl, apiKey, modelId, messages, signal, onDelta, onUsage }) {
  return new Promise((resolve, reject) => {
    let endpoint;
    try {
      const normalized = String(baseUrl || "").replace(/\/+$/, "");
      endpoint = new URL(normalized.endsWith("/chat/completions") ? normalized : `${normalized}/chat/completions`);
    } catch {
      reject(new Error("arena_invalid_endpoint"));
      return;
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
      reject(new Error("arena_invalid_endpoint"));
      return;
    }

    const body = JSON.stringify({
      model: modelId,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    });

    const headers = {
      "content-type": "application/json",
      "accept": "text/event-stream",
      "content-length": Buffer.byteLength(body, "utf8"),
    };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const transport = endpoint.protocol === "https:" ? https : http;
    let settled = false;
    let buffer = "";
    let fullText = "";

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve({ text: fullText });
    };

    const req = transport.request(endpoint, { method: "POST", headers }, (res) => {
      if ((res.statusCode || 500) >= 400) {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const detail = Buffer.concat(chunks).toString("utf8").slice(0, 240);
          finish(new Error(`arena_http_${res.statusCode}: ${detail || "request failed"}`));
        });
        return;
      }

      const contentType = String(res.headers["content-type"] || "");
      res.setEncoding("utf8");

      if (!contentType.includes("text/event-stream")) {
        let raw = "";
        res.on("data", (chunk) => { raw += chunk; });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(raw);
            const msg = parsed?.choices?.[0]?.message?.content || "";
            if (typeof msg === "string" && msg) {
              fullText = msg.slice(0, MAX_RESPONSE_CHARS);
              onDelta(fullText);
            }
            if (parsed?.usage) onUsage(parsed.usage);
            finish();
          } catch {
            finish(new Error("arena_invalid_json_response"));
          }
        });
        return;
      }

      const processLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let parsed;
        try {
          parsed = JSON.parse(payload);
        } catch {
          return;
        }
        if (parsed.usage) onUsage(parsed.usage);
        const choice = parsed?.choices?.[0];
        const delta = choice?.delta;
        if (delta && typeof delta.content === "string" && delta.content.length > 0) {
          const remaining = MAX_RESPONSE_CHARS - fullText.length;
          if (remaining > 0) {
            const slice = delta.content.slice(0, remaining);
            fullText += slice;
            onDelta(slice);
          }
        }
      };

      res.on("data", (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          processLine(line);
        }
      });
      res.on("end", () => {
        if (buffer.trim()) processLine(buffer);
        finish();
      });
      res.on("error", (err) => finish(err));
    });

    const onAbort = () => {
      req.destroy(new Error("arena_cancelled"));
      finish(new Error("arena_cancelled"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      req.destroy(new Error("arena_timeout"));
      finish(new Error("arena_timeout"));
    }, STREAM_TIMEOUT_MS);

    req.on("error", (err) => finish(err));
    req.write(body);
    req.end();
  });
}

function publicContender(c) {
  return {
    side: c.side,
    provider: c.provider,
    modelId: c.modelId,
    label: c.label,
    baseUrl: c.baseUrl || null,
    runtimeKind: c.runtimeKind,
    state: c.state,
    text: c.text,
    error: c.error || null,
    metrics: {
      ttftMs: c.ttftMs,
      elapsedMs: c.elapsedMs,
      decodeTokPerSec: c.decodeTokPerSec,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      cacheReadTokens: c.cacheReadTokens,
      kvCacheHitPct: c.kvCacheHitPct,
      estimatedCostUsd: c.estimatedCostUsd,
    },
  };
}

function publicArenaState(run) {
  if (!run) return null;
  return {
    arenaId: run.id,
    prompt: run.prompt,
    state: run.state,
    isolationMode: "read-only-snapshot",
    writeToolsAllowed: false,
    allowedTools: [...READ_ONLY_TOOLS],
    parentSessionId: run.parentSessionId || null,
    parentLeafId: run.parentLeafId || null,
    compareDiff: Boolean(run.compareDiff),
    winnerSide: run.winnerSide || null,
    winnerEntryId: run.winnerEntryId || null,
    runnerUpEntryId: run.runnerUpEntryId || null,
    createdAt: run.createdAt,
    left: publicContender(run.left),
    right: publicContender(run.right),
  };
}

class ArenaRunner {
  constructor({
    resolveTarget,
    getPrivacyMode = () => "cloud",
    captureSnapshot,
    openReadOnlyPiTransport = null,
    commitWinner,
    sendEvent = () => {},
  } = {}) {
    this.resolveTarget = resolveTarget;
    this.getPrivacyMode = getPrivacyMode;
    this.captureSnapshot = captureSnapshot;
    this.openReadOnlyPiTransport = openReadOnlyPiTransport;
    this.commitWinner = commitWinner;
    this.sendEvent = sendEvent;
    this.runs = new Map();
    this.latestByOwner = new Map();
    this.disposed = false;
  }

  emit(owner, event) {
    try {
      this.sendEvent(owner, event);
    } catch {
      // Closed window ignores Arena events.
    }
  }

  status(owner) {
    const id = this.latestByOwner.get(owner);
    return id ? publicArenaState(this.runs.get(id)) : null;
  }

  async resolveContender(rawTarget, side, owner) {
    if (!rawTarget || typeof rawTarget !== "object" || typeof rawTarget.provider !== "string" || !rawTarget.provider.trim() ||
        typeof rawTarget.modelId !== "string" || !rawTarget.modelId.trim()) {
      throw new Error(`arena_invalid_target_${side}`);
    }
    const resolved = (await this.resolveTarget?.(rawTarget, owner)) || {};
    const baseUrl = rawTarget.baseUrl || resolved.baseUrl || "";
    const isLocal = isLocalEndpoint(baseUrl);
    const runtimeKind = rawTarget.runtimeKind === "local" || rawTarget.runtimeKind === "cloud"
      ? (isLocal ? (rawTarget.runtimeKind === "cloud" ? "cloud" : "local") : "cloud")
      : (isLocal ? "local" : (resolved.runtimeKind || "cloud"));

    return {
      side,
      provider: rawTarget.provider.trim(),
      modelId: rawTarget.modelId.trim(),
      label: String(rawTarget.label || resolved.label || `${rawTarget.provider}/${rawTarget.modelId}`).trim().slice(0, 120),
      baseUrl,
      isLocalEndpoint: isLocal,
      api: rawTarget.api || resolved.api || "openai-completions",
      apiKey: resolved.apiKey || "",
      cost: rawTarget.cost || resolved.cost || null,
      thinkingLevel: rawTarget.thinkingLevel || resolved.thinkingLevel || "off",
      runtimeKind,
      state: "queued",
      text: "",
      error: null,
      startedAt: 0,
      firstTokenAt: 0,
      ttftMs: null,
      elapsedMs: 0,
      decodeTokPerSec: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      kvCacheHitPct: null,
      estimatedCostUsd: runtimeKind === "local" ? 0 : 0,
    };
  }

  async start(owner, input) {
    if (this.disposed) throw new Error("arena_disposed");
    if (!input || typeof input !== "object") throw new Error("arena_invalid_input");
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt || prompt.includes("\0") || Buffer.byteLength(prompt, "utf8") > MAX_PROMPT_BYTES) {
      throw new Error("arena_invalid_prompt");
    }

    const left = await this.resolveContender(input.left, "left", owner);
    const right = await this.resolveContender(input.right, "right", owner);

    // BINDING Air-Gap check: when air-gapped is active, BOTH contenders MUST target local/loopback endpoints!
    const privacyMode = await Promise.resolve(this.getPrivacyMode(owner));
    if (privacyMode === "air-gapped") {
      if (!left.isLocalEndpoint || !right.isLocalEndpoint) {
        throw new Error("arena_airgap_cloud_blocked");
      }
    }

    // Cancel any previous running Arena for this owner before starting a new one.
    const previousId = this.latestByOwner.get(owner);
    if (previousId) {
      const prev = this.runs.get(previousId);
      if (prev && prev.state === "running") {
        await this.cancel(owner, previousId).catch(() => undefined);
      }
    }

    // Capture strict read-only isolated parent snapshot (reusing side-chat/snapshot.cjs replayPlan).
    const snapshot = (await this.captureSnapshot?.(owner)) || {
      cwd: process.cwd(),
      sessionId: null,
      sessionFile: null,
      timeline: { entries: [], leafId: null },
    };
    const safeTimeline = snapshot.timeline && Array.isArray(snapshot.timeline.entries)
      ? snapshot.timeline
      : { entries: [], leafId: null };
    const replayed = replayPlan(safeTimeline);

    const run = {
      id: crypto.randomUUID(),
      owner,
      prompt,
      state: "running",
      compareDiff: Boolean(input.compareDiff),
      cwd: snapshot.cwd,
      parentSessionId: snapshot.sessionId || null,
      parentSessionFile: snapshot.sessionFile || null,
      parentLeafId: safeTimeline.leafId ?? null,
      replayedEntries: replayed.entries,
      createdAt: Date.now(),
      controller: new AbortController(),
      transports: [],
      left,
      right,
      winnerSide: null,
      winnerEntryId: null,
      runnerUpEntryId: null,
    };

    this.runs.set(run.id, run);
    this.latestByOwner.set(owner, run.id);
    this.emit(owner, { type: "status", arena: publicArenaState(run) });

    // Stream both contenders concurrently in Strict Read-Only Isolated Snapshot Mode!
    const runPromise = Promise.allSettled([
      this.runContender(run, run.left),
      this.runContender(run, run.right),
    ]).then(() => {
      if (run.controller.signal.aborted) {
        run.state = "cancelled";
      } else if (run.left.state === "failed" && run.right.state === "failed") {
        run.state = "failed";
      } else {
        run.state = "completed";
      }
      this.emit(owner, { type: "completed", arena: publicArenaState(run) });
    });

    run.completion = runPromise;
    return publicArenaState(run);
  }

  async runContender(run, contender) {
    const signal = run.controller.signal;
    contender.state = "streaming";
    contender.startedAt = performance.now();
    this.emit(run.owner, { type: "contender_start", arenaId: run.id, side: contender.side, contender: publicContender(contender) });

    const onDelta = (delta) => {
      if (!delta || signal.aborted) return;
      const now = performance.now();
      if (!contender.firstTokenAt) {
        contender.firstTokenAt = now;
        contender.ttftMs = Math.max(1, Math.round(now - contender.startedAt));
      }
      contender.text += delta;
      contender.elapsedMs = Math.max(1, Math.round(now - contender.startedAt));
      const estTokens = Math.max(1, Math.ceil(contender.text.length / 4));
      if (contender.outputTokens < estTokens) contender.outputTokens = estTokens;
      const decodeSec = Math.max(0.01, (now - contender.firstTokenAt) / 1000);
      contender.decodeTokPerSec = Math.round((contender.outputTokens / decodeSec) * 10) / 10;
      contender.estimatedCostUsd = estimateCostUsd(contender, contender.inputTokens, contender.outputTokens, contender.cacheReadTokens);
      this.emit(run.owner, {
        type: "delta",
        arenaId: run.id,
        side: contender.side,
        delta,
        metrics: publicContender(contender).metrics,
      });
    };

    const onUsage = (usage) => {
      if (!usage || typeof usage !== "object") return;
      const inTok = Number(usage.prompt_tokens ?? usage.input ?? 0);
      const outTok = Number(usage.completion_tokens ?? usage.output ?? 0);
      const cacheTok = Number(
        usage.prompt_tokens_details?.cached_tokens
          ?? usage.cacheRead
          ?? usage.cache_read_input_tokens
          ?? 0,
      );
      if (Number.isFinite(inTok) && inTok > 0) contender.inputTokens = inTok;
      if (Number.isFinite(outTok) && outTok > 0) contender.outputTokens = outTok;
      if (Number.isFinite(cacheTok) && cacheTok >= 0) contender.cacheReadTokens = cacheTok;
      contender.kvCacheHitPct = computeKvHitPct(contender.inputTokens, contender.cacheReadTokens);
      const now = performance.now();
      if (contender.firstTokenAt) {
        const decodeSec = Math.max(0.01, (now - contender.firstTokenAt) / 1000);
        contender.decodeTokPerSec = Math.round((contender.outputTokens / decodeSec) * 10) / 10;
      }
      contender.estimatedCostUsd = estimateCostUsd(contender, contender.inputTokens, contender.outputTokens, contender.cacheReadTokens);
    };

    try {
      const canUseDirectSse = Boolean(
        contender.baseUrl
        && (contender.api === "openai-completions" || !this.openReadOnlyPiTransport),
      );

      if (canUseDirectSse) {
        const messages = replayEntriesToOpenAiMessages(run.replayedEntries, run.prompt);
        await streamOpenAiCompatible({
          baseUrl: contender.baseUrl,
          apiKey: contender.apiKey,
          modelId: contender.modelId,
          messages,
          signal,
          onDelta,
          onUsage,
        });
      } else if (typeof this.openReadOnlyPiTransport === "function" && run.parentSessionId) {
        // Strict Read-Only Isolated Pi Snapshot worker (reusing side-chat-host.mjs + side-chat-scope.ts).
        const transport = await this.openReadOnlyPiTransport({
          cwd: run.cwd,
          entries: run.replayedEntries,
          parentSessionId: run.parentSessionId,
          selection: {
            provider: contender.provider,
            modelId: contender.modelId,
            thinkingLevel: contender.thinkingLevel,
            api: contender.api,
            baseUrl: contender.baseUrl,
          },
        }, run.owner, { signal });
        run.transports.push(transport);
        try {
          await new Promise((resolve, reject) => {
            let streamed = false;
            const unsub = transport.onEvent((event) => {
              if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
                streamed = true;
                onDelta(event.assistantMessageEvent.delta || "");
              } else if (event.type === "message_end" && event.message?.role === "assistant") {
                if (event.message.usage) onUsage(event.message.usage);
                if (!streamed) {
                  const full = textFromContent(event.message.content);
                  if (full) onDelta(full);
                }
              } else if (event.type === "agent_settled") {
                unsub();
                resolve();
              } else if (event.type === "worker_exit") {
                unsub();
                reject(new Error("arena_worker_exited"));
              }
            });
            transport.command({ type: "prompt", message: run.prompt }, 30_000).catch((err) => {
              unsub();
              reject(err);
            });
          });
        } finally {
          await transport.close().catch(() => undefined);
        }
      } else {
        throw new Error("arena_transport_unavailable");
      }

      const endNow = performance.now();
      contender.elapsedMs = Math.max(1, Math.round(endNow - contender.startedAt));
      if (!contender.ttftMs) contender.ttftMs = contender.elapsedMs;
      if (!contender.outputTokens && contender.text) {
        contender.outputTokens = Math.max(1, Math.ceil(contender.text.length / 4));
      }
      const decodeSec = Math.max(0.01, (endNow - (contender.firstTokenAt || contender.startedAt)) / 1000);
      contender.decodeTokPerSec = Math.round((contender.outputTokens / decodeSec) * 10) / 10;
      contender.estimatedCostUsd = estimateCostUsd(contender, contender.inputTokens, contender.outputTokens, contender.cacheReadTokens);
      contender.state = "completed";
    } catch (error) {
      contender.elapsedMs = Math.max(1, Math.round(performance.now() - contender.startedAt));
      contender.state = signal.aborted ? "cancelled" : "failed";
      contender.error = error instanceof Error ? error.message : String(error);
    }

    this.emit(run.owner, {
      type: "contender_end",
      arenaId: run.id,
      side: contender.side,
      contender: publicContender(contender),
    });
  }

  async cancel(owner, arenaId) {
    const id = arenaId || this.latestByOwner.get(owner);
    const run = id ? this.runs.get(id) : null;
    if (!run || run.owner !== owner) return { ok: false, cancelled: false };
    run.controller.abort();
    await Promise.allSettled(run.transports.map((t) => t.close?.()));
    run.state = "cancelled";
    this.emit(owner, { type: "cancelled", arena: publicArenaState(run) });
    return { ok: true, cancelled: true, arenaId: run.id };
  }

  async pickWinner(owner, { arenaId, side }) {
    if (side !== "left" && side !== "right") throw new Error("arena_invalid_side");
    const id = arenaId || this.latestByOwner.get(owner);
    const run = id ? this.runs.get(id) : null;
    if (!run || run.owner !== owner) throw new Error("arena_not_found");
    if (run.winnerSide) {
      return {
        ok: true,
        alreadyPicked: true,
        arenaId: run.id,
        winnerSide: run.winnerSide,
        winnerEntryId: run.winnerEntryId,
        runnerUpEntryId: run.runnerUpEntryId,
        arena: publicArenaState(run),
      };
    }

    if (run.state === "running") {
      run.controller.abort();
      await run.completion?.catch(() => undefined);
    }

    const winnerSide = side;
    const runnerUpSide = side === "left" ? "right" : "left";
    const winner = run[winnerSide];
    const runnerUp = run[runnerUpSide];
    if (!winner.text.trim()) throw new Error("arena_winner_empty");

    const committed = await this.commitWinner(owner, {
      arenaId: run.id,
      prompt: run.prompt,
      parentSessionId: run.parentSessionId,
      parentSessionFile: run.parentSessionFile,
      parentLeafId: run.parentLeafId,
      cwd: run.cwd,
      winnerSide,
      runnerUpSide,
      winner: publicContender(winner),
      runnerUp: publicContender(runnerUp),
    });

    run.winnerSide = winnerSide;
    run.winnerEntryId = committed.winnerEntryId;
    run.runnerUpEntryId = committed.runnerUpEntryId;
    run.state = "promoted";
    const state = publicArenaState(run);
    this.emit(owner, { type: "winner_picked", arena: state, ...committed });
    return { ok: true, arenaId: run.id, ...committed, arena: state };
  }

  async dispose() {
    this.disposed = true;
    const active = [...this.runs.values()];
    for (const run of active) {
      run.controller.abort();
      await Promise.allSettled(run.transports.map((t) => t.close?.()));
    }
    this.runs.clear();
    this.latestByOwner.clear();
  }
}

/**
 * Pure helper that persists the Arena user prompt + runner-up sibling branch + winner active trunk
 * cleanly into Pi's native JSONL tree format.
 */
async function persistArenaOutcomeToSession({
  sessionFile,
  sessionId,
  cwd,
  existingEntryIds = new Set(),
  parentLeafId = null,
  arenaId,
  prompt,
  winnerSide,
  runnerUpSide,
  winner,
  runnerUp,
}) {
  const ids = new Set(existingEntryIds);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const userEntryId = generateEntryId(ids);
  const userEntry = {
    type: "message",
    id: userEntryId,
    parentId: parentLeafId ?? null,
    timestamp: nowIso,
    message: {
      role: "user",
      content: [{ type: "text", text: prompt }],
      timestamp: nowMs,
    },
  };

  const entriesToAppend = [userEntry];

  let runnerUpEntryId = null;
  if (runnerUp && (runnerUp.text || runnerUp.error)) {
    runnerUpEntryId = generateEntryId(ids);
    const runnerUpText = runnerUp.text || `[Arena ${runnerUp.label} error: ${runnerUp.error}]`;
    entriesToAppend.push({
      type: "message",
      id: runnerUpEntryId,
      parentId: userEntryId,
      timestamp: nowIso,
      message: {
        role: "assistant",
        provider: runnerUp.provider,
        model: runnerUp.modelId,
        baseUrl: runnerUp.baseUrl || undefined,
        content: [{ type: "text", text: runnerUpText }],
        usage: {
          input: runnerUp.metrics?.inputTokens || 0,
          output: runnerUp.metrics?.outputTokens || 0,
          cacheRead: runnerUp.metrics?.cacheReadTokens || 0,
          cost: { total: runnerUp.metrics?.estimatedCostUsd || 0 },
        },
        stopReason: runnerUp.state === "completed" ? "stop" : "aborted",
        timestamp: nowMs + 1,
      },
    });
    const labelRunnerId = generateEntryId(ids);
    entriesToAppend.push({
      type: "label",
      id: labelRunnerId,
      parentId: runnerUpEntryId,
      timestamp: nowIso,
      targetId: runnerUpEntryId,
      label: `Arena · ${runnerUp.label}`,
    });
    entriesToAppend.push({
      type: "custom",
      customType: CUSTOM_ARENA_META,
      id: generateEntryId(ids),
      parentId: labelRunnerId,
      timestamp: nowIso,
      data: {
        arenaGroupId: arenaId,
        targetEntryId: runnerUpEntryId,
        side: runnerUpSide,
        role: "runner-up",
        ttftMs: runnerUp.metrics?.ttftMs ?? null,
        decodeTokPerSec: runnerUp.metrics?.decodeTokPerSec ?? null,
      },
    });
  }

  const winnerEntryId = generateEntryId(ids);
  entriesToAppend.push({
    type: "message",
    id: winnerEntryId,
    parentId: userEntryId,
    timestamp: nowIso,
    message: {
      role: "assistant",
      provider: winner.provider,
      model: winner.modelId,
      baseUrl: winner.baseUrl || undefined,
      content: [{ type: "text", text: winner.text }],
      usage: {
        input: winner.metrics?.inputTokens || 0,
        output: winner.metrics?.outputTokens || 0,
        cacheRead: winner.metrics?.cacheReadTokens || 0,
        cost: { total: winner.metrics?.estimatedCostUsd || 0 },
      },
      stopReason: "stop",
      timestamp: nowMs + 2,
    },
  });
  const labelWinnerId = generateEntryId(ids);
  entriesToAppend.push({
    type: "label",
    id: labelWinnerId,
    parentId: winnerEntryId,
    timestamp: nowIso,
    targetId: winnerEntryId,
    label: `Arena ✓ · ${winner.label}`,
  });
  const finalMetaId = generateEntryId(ids);
  entriesToAppend.push({
    type: "custom",
    customType: CUSTOM_ARENA_META,
    id: finalMetaId,
    parentId: labelWinnerId,
    timestamp: nowIso,
    data: {
      arenaGroupId: arenaId,
      targetEntryId: winnerEntryId,
      side: winnerSide,
      role: "winner",
      ttftMs: winner.metrics?.ttftMs ?? null,
      decodeTokPerSec: winner.metrics?.decodeTokPerSec ?? null,
    },
  });

  await appendSessionEntriesAtomic(
    sessionFile,
    { sessionId, cwd },
    entriesToAppend,
  );

  return {
    userEntryId,
    winnerEntryId,
    runnerUpEntryId,
    leafEntryId: finalMetaId,
    appendedCount: entriesToAppend.length,
  };
}

module.exports = {
  ArenaRunner,
  READ_ONLY_TOOLS,
  replayEntriesToOpenAiMessages,
  streamOpenAiCompatible,
  persistArenaOutcomeToSession,
};
