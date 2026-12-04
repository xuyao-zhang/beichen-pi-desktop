"use strict";

const crypto = require("node:crypto");
const { pathsEqual } = require("../runtime-utils.cjs");
const { captureParent, matchesSelection, modelSelection } = require("./snapshot.cjs");
const { isRetryableRouteError } = require("../workbench/model-router.cjs");
const { LOCAL_COLD_LOAD_TIMEOUT_MS, isLocalTarget, isLoopbackTarget } = require("../local-compute/local-compat.cjs");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const ID = /^[a-f0-9-]{36}$/;
const TOOLS = new Set(["read", "grep", "find", "ls", "beichen_recall_tool_result"]);
const MAX_QUESTION_BYTES = 32_000;
const MAX_RESPONSE_CHARS = 256_000;
const MAX_TURNS = 24;
const CLOUD_START_TIMEOUT_MS = 5_000;
const CLOUD_PROMPT_TIMEOUT_MS = 30_000;

function allowedRecord(record) {
  return record && !record.closed && !record.window?.isDestroyed?.() &&
    record.config?.surface === "codex" && record.config.routeTier === "full";
}

function defaultParent(record) {
  const backend = record.backend;
  const cwd = record.config.cwd;
  return { backend, cwd, stillCurrent: () => allowedRecord(record) && record.backend === backend && pathsEqual(record.config.cwd, cwd) };
}

function matchesParent(slot, state) {
  if (!slot.parent.stillCurrent() || state?.sessionId !== slot.snapshot.parentSessionId) return false;
  try {
    return matchesSelection(slot.snapshot.parentSelection ?? slot.snapshot.selection, modelSelection(state));
  } catch {
    return false;
  }
}

function buildRouteCandidates(primarySelection, modelRouter) {
  const candidates = [];
  const seen = new Set();
  const pushCandidate = (raw, source) => {
    if (!raw || typeof raw.provider !== "string" || typeof raw.modelId !== "string" || !raw.provider || !raw.modelId) return;
    const key = `${raw.provider}\0${raw.modelId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const sameProvider = raw.provider === primarySelection.provider;
    candidates.push({
      selection: {
        provider: raw.provider,
        modelId: raw.modelId,
        thinkingLevel: raw.thinkingLevel ?? primarySelection.thinkingLevel ?? "off",
        ...(raw.api ? { api: raw.api } : sameProvider && primarySelection.api ? { api: primarySelection.api } : {}),
        ...(raw.baseUrl ? { baseUrl: raw.baseUrl } : sameProvider && primarySelection.baseUrl ? { baseUrl: primarySelection.baseUrl } : {}),
      },
      source,
    });
  };

  if (modelRouter && typeof modelRouter.resolveRoute === "function") {
    try {
      const resolved = modelRouter.resolveRoute("side_chat", primarySelection);
      if (resolved && typeof resolved === "object" && "target" in resolved) {
        if (resolved.target) pushCandidate(resolved.target, resolved.source || "rule");
        if (Array.isArray(resolved.fallbacks)) {
          for (const fb of resolved.fallbacks) pushCandidate(fb, "fallback");
        }
      } else if (resolved && resolved.provider && resolved.modelId) {
        pushCandidate(resolved, "rule");
      }
    } catch {
      // Router failure degrades safely to the parent's primary selection.
    }
  }

  pushCandidate(primarySelection, candidates.length ? "fallback" : "primary");
  const gate = getActivePrivacyGate();
  if (gate && typeof gate.isAirGapped === "function" && gate.isAirGapped()) {
    return candidates.filter((entry) => isLoopbackTarget(entry.selection));
  }
  return candidates;
}

function startTimeoutForSelection(selection) {
  return isLocalTarget(selection) ? LOCAL_COLD_LOAD_TIMEOUT_MS : CLOUD_START_TIMEOUT_MS;
}

function promptTimeoutForSelection(selection) {
  return isLocalTarget(selection) ? LOCAL_COLD_LOAD_TIMEOUT_MS : CLOUD_PROMPT_TIMEOUT_MS;
}

function delayLimit(promise, timeout) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("side_chat_stop_timeout")), timeout);
  })]).finally(() => clearTimeout(timer));
}

function safeIssue(error, fallback) {
  return /^side_chat_[a-z_]+$/.test(error?.message ?? "") ? error.message : fallback;
}

function capturedStatus(slot) {
  const state = slot.state;
  const snapshot = slot.snapshot;
  return {
    id: slot.id, sequence: slot.sequence, state, issue: slot.issue, sessionId: slot.transport?.id,
    parentSessionId: snapshot?.parentSessionId, parentLeafId: snapshot?.parentLeafId,
    parentWasBusy: snapshot?.parentWasBusy, omittedUnsettledToolBatch: snapshot?.omittedUnsettledToolBatch,
    inheritedMessageCount: slot.transport?.seededMessages,
    ...(snapshot ? { model: { provider: snapshot.selection.provider, modelId: snapshot.selection.modelId,
      thinkingLevel: snapshot.selection.thinkingLevel } } : {}),
    ...(slot.routeSource ? { routeSource: slot.routeSource } : {}),
    turns: slot.turns.map(({ id, question, answer, state, tool, issue, truncated }) =>
      ({ id, question, answer, state, tool, issue, truncated })),
  };
}

class SideChatService {
  constructor({ openTransport, parentForRecord = defaultParent, sendEvent = () => {}, modelRouter } = {}) {
    this.openTransport = openTransport;
    this.parentForRecord = parentForRecord;
    this.sendEvent = sendEvent;
    this.modelRouter = modelRouter;
    this.slots = new Map();
    this.closed = false;
  }

  notify(slot, event) {
    if (this.slots.get(slot.record) !== slot) return;
    try { this.sendEvent(slot.record, event); } catch { /* A closed renderer cannot affect the worker. */ }
  }

  emitStatus(slot) {
    slot.sequence++;
    this.notify(slot, { type: "status", status: capturedStatus(slot) });
  }

  status(record) {
    const slot = this.slots.get(record);
    return slot ? capturedStatus(slot) : undefined;
  }

  async open(record) {
    if (this.closed || !allowedRecord(record)) throw new Error("side_chat_scope_unavailable");
    const previous = this.slots.get(record);
    if (previous && previous.state === "opening") return previous.opening;
    if (previous && previous.state !== "failed" && previous.state !== "closed") {
      if (previous.parent.stillCurrent()) {
        const state = await previous.parent.backend.command({ type: "get_state" }, 8_000).catch(() => undefined);
        if (matchesParent(previous, state)) return capturedStatus(previous);
      }
      await this.closeSlot(previous);
    } else if (previous) await this.closeSlot(previous);
    if (this.closed || !allowedRecord(record)) throw new Error("side_chat_scope_unavailable");
    const concurrent = this.slots.get(record);
    if (concurrent) return concurrent.opening ?? capturedStatus(concurrent);
    const slot = {
      id: crypto.randomUUID(), record, state: "opening", sequence: 0, turns: [], controller: new AbortController(),
    };
    this.slots.set(record, slot);
    slot.opening = Promise.resolve().then(async () => {
      const signal = slot.controller.signal;
      try {
        const bound = await this.parentForRecord(record);
        if (!bound || typeof bound.stillCurrent !== "function") throw new Error("side_chat_parent_unavailable");
        const parent = bound;
        slot.parent = parent;
        const seeded = await captureParent({ ...parent, signal });
        const candidates = buildRouteCandidates(seeded.selection, this.modelRouter);
        if (!candidates.length) throw new Error("side_chat_airgap_blocked");
        slot.candidates = candidates;
        slot.candidateIndex = 0;
        let lastError;
        for (let index = 0; index < candidates.length; index++) {
          signal.throwIfAborted();
          const candidate = candidates[index];
          const routedSeed = { ...seeded, selection: candidate.selection };
          // Keep only provenance after handing the selected history to Pi.
          slot.snapshot = { ...routedSeed, entries: undefined, parentSelection: seeded.selection };
          slot.routeSource = index === 0 ? candidate.source : "fallback";
          slot.candidateIndex = index;
          try {
            slot.transport = await this.openTransport(routedSeed, record, { signal });
            lastError = undefined;
            break;
          } catch (error) {
            await slot.transport?.close().catch(() => {});
            slot.transport = undefined;
            lastError = error;
            if (signal.aborted || index + 1 >= candidates.length || !isRetryableRouteError(error)) throw error;
          }
        }
        if (lastError) throw lastError;
        signal.throwIfAborted();
        if (!parent.stillCurrent()) throw new Error("side_chat_parent_changed");
        slot.unsubscribe = slot.transport.onEvent((event) => this.onWorkerEvent(slot, event));
        slot.state = "ready";
        this.emitStatus(slot);
        return capturedStatus(slot);
      } catch (error) {
        await slot.transport?.close().catch(() => {});
        slot.state = signal.aborted ? "closed" : "failed";
        slot.issue = signal.aborted ? undefined : safeIssue(error, "side_chat_open_failed");
        this.emitStatus(slot);
        throw new Error(slot.issue ?? "side_chat_closed");
      }
    });
    this.emitStatus(slot);
    return slot.opening;
  }

  requireSlot(record, id) {
    const slot = this.slots.get(record);
    if (!slot || typeof id !== "string" || !ID.test(id) || slot.id !== id) throw new Error("side_chat_not_found");
    return slot;
  }

  append(slot, turn, text) {
    if (!text || turn.truncated) return;
    const remaining = MAX_RESPONSE_CHARS - turn.answer.length;
    const accepted = text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
    turn.answer += accepted;
    turn.truncated = text.length > remaining;
    if (accepted) this.notify(slot, { type: "delta", id: slot.id, sequence: ++slot.sequence, turnId: turn.id, text: accepted });
  }

  settle(slot, turn, state, issue) {
    if (slot.turn !== turn) return;
    turn.state = state;
    turn.issue = issue;
    turn.tool = undefined;
    slot.turn = undefined;
    if (slot.state !== "closed" && slot.state !== "failed") slot.state = "ready";
    turn.done.resolve();
    this.emitStatus(slot);
  }

  onWorkerEvent(slot, event) {
    const turn = slot.turn;
    if (event.type === "worker_exit") {
      if (slot.state !== "closed") {
        slot.state = "failed";
        slot.issue = "side_chat_worker_exited";
        if (turn) this.settle(slot, turn, turn.stopRequested ? "stopped" : "failed", slot.issue);
        else this.emitStatus(slot);
      }
      return;
    }
    if (!turn) return;
    switch (event.type) {
      case "agent_start":
        turn.entered = true;
        turn.started.resolve();
        if (!turn.stopRequested) {
          slot.state = turn.state = "streaming";
          this.emitStatus(slot);
        }
        break;
      case "message_start":
        if (event.message?.role === "assistant") turn.streamedMessage = false;
        break;
      case "message_update":
        if (event.assistantMessageEvent?.type === "text_delta" && typeof event.assistantMessageEvent.delta === "string") {
          turn.streamedMessage = true;
          this.append(slot, turn, event.assistantMessageEvent.delta);
        }
        break;
      case "message_end":
        if (event.message?.role !== "assistant") break;
        turn.stopReason = event.message.stopReason;
        if (!turn.streamedMessage && Array.isArray(event.message.content)) {
          const text = event.message.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
          this.append(slot, turn, text);
        }
        break;
      case "tool_execution_start":
        if (TOOLS.has(event.toolName)) {
          turn.tool = event.toolName;
          this.emitStatus(slot);
        }
        break;
      case "tool_execution_end":
        if (turn.tool === event.toolName) {
          turn.tool = undefined;
          this.emitStatus(slot);
        }
        break;
      case "agent_settled":
        if (turn.stopRequested || turn.stopReason === "aborted") this.settle(slot, turn, "stopped");
        else if (turn.entered && turn.stopReason === "stop") this.settle(slot, turn, "completed");
        else this.settle(slot, turn, "failed", "side_chat_no_final_reply");
        break;
    }
  }

  async ask(record, { id, text }) {
    if (!allowedRecord(record)) throw new Error("side_chat_scope_unavailable");
    const slot = this.requireSlot(record, id);
    if (slot.state !== "ready" || slot.turn) throw new Error("side_chat_busy");
    if (typeof text !== "string" || !text.trim() || text.trimStart().startsWith("/") || text.includes("\0") ||
        Buffer.byteLength(text, "utf8") > MAX_QUESTION_BYTES) throw new Error("side_chat_question_invalid");
    if (slot.turns.length >= MAX_TURNS) throw new Error("side_chat_turn_limit");
    const turn = { id: crypto.randomUUID(), question: text.trim(), answer: "", state: "starting", done: Promise.withResolvers(), started: Promise.withResolvers() };
    slot.turn = turn;
    slot.turns.push(turn);
    slot.state = "starting";
    this.emitStatus(slot);
    try {
      if (!slot.parent.stillCurrent()) throw new Error("side_chat_parent_changed");
      const parent = await slot.parent.backend.command({ type: "get_state" }, 8_000);
      if (slot.turn !== turn || turn.stopRequested) return capturedStatus(slot);
      if (!matchesParent(slot, parent)) throw new Error("side_chat_parent_changed");
      for (;;) {
        try {
          turn.sent = true;
          const activeSelection = slot.snapshot?.selection;
          await slot.transport.command({ type: "prompt", message: turn.question }, promptTimeoutForSelection(activeSelection));
          if (slot.turn === turn && !turn.entered && !turn.stopRequested) {
            const entered = Promise.race([turn.started.promise, turn.done.promise]);
            await delayLimit(entered, startTimeoutForSelection(activeSelection)).catch(() => { throw new Error("side_chat_no_observed_start"); });
          }
          break;
        } catch (error) {
          const canFallback = !turn.stopRequested && !turn.answer && Array.isArray(slot.candidates)
            && slot.candidateIndex + 1 < slot.candidates.length && isRetryableRouteError(error);
          if (!canFallback) throw error;
          const nextIndex = slot.candidateIndex + 1;
          const nextCandidate = slot.candidates[nextIndex];
          slot.unsubscribe?.();
          await slot.transport?.close().catch(() => {});
          const freshSeed = await captureParent({ ...slot.parent, signal: slot.controller.signal });
          const routedSeed = { ...freshSeed, selection: nextCandidate.selection };
          slot.snapshot = { ...routedSeed, entries: undefined, parentSelection: freshSeed.selection };
          slot.candidateIndex = nextIndex;
          slot.routeSource = "fallback";
          slot.transport = await this.openTransport(routedSeed, record, { signal: slot.controller.signal });
          slot.unsubscribe = slot.transport.onEvent((event) => this.onWorkerEvent(slot, event));
          turn.entered = false;
          turn.started = Promise.withResolvers();
          this.emitStatus(slot);
        }
      }
    } catch (error) {
      if (turn.stopRequested) return capturedStatus(slot);
      const issue = safeIssue(error, "side_chat_prompt_failed");
      if (turn.sent && slot.turn === turn) {
        slot.state = "failed";
        slot.issue = issue;
        slot.unsubscribe?.();
        try { await slot.transport.close(); } catch { slot.issue = "side_chat_stop_unconfirmed"; }
      }
      this.settle(slot, turn, "failed", issue);
      throw new Error(issue);
    }
    return capturedStatus(slot);
  }

  async stop(record, { id }) {
    const slot = this.requireSlot(record, id);
    const turn = slot.turn;
    if (!slot.transport || slot.state === "opening" || slot.state === "closed" || slot.state === "failed") return capturedStatus(slot);
    if (!turn) {
      await slot.transport.command({ type: "abort" }, 6_000);
      return capturedStatus(slot);
    }
    if (turn.stopping) return turn.stopping;
    turn.stopRequested = true;
    if (!turn.sent) {
      this.settle(slot, turn, "stopped");
      return capturedStatus(slot);
    }
    slot.state = turn.state = "stopping";
    this.emitStatus(slot);
    turn.stopping = (async () => {
      try {
        if (!turn.entered) {
          // An RPC may acknowledge abort while a prompt is still in preflight.
          // End only this child so a previously sent prompt cannot start later.
          slot.state = "closed";
          await slot.transport.close();
          this.settle(slot, turn, "stopped");
          return capturedStatus(slot);
        }
        await slot.transport.command({ type: "abort" }, 6_000);
        if (slot.turn === turn) {
          const state = await slot.transport.command({ type: "get_state" }, 4_000);
          if (!state.isStreaming && !state.isCompacting && !state.pendingMessageCount) this.settle(slot, turn, "stopped");
          else await delayLimit(turn.done.promise, 4500);
        }
      } catch {
        slot.state = "closed";
        await slot.transport.close();
        this.settle(slot, turn, "stopped");
      }
      return capturedStatus(slot);
    })();
    return turn.stopping;
  }

  async closeSlot(slot) {
    if (slot.closing) return slot.closing;
    slot.state = "closed";
    slot.controller.abort();
    slot.closing = (async () => {
      try {
        await slot.opening?.catch(() => {});
        slot.unsubscribe?.();
        await slot.transport?.close();
        if (slot.turn) this.settle(slot, slot.turn, "stopped");
        this.emitStatus(slot);
        if (this.slots.get(slot.record) === slot) this.slots.delete(slot.record);
      } catch (error) {
        slot.state = "failed";
        slot.issue = safeIssue(error, "side_chat_stop_unconfirmed");
        this.emitStatus(slot);
        throw new Error(slot.issue);
      }
    })();
    return slot.closing;
  }

  close(record, { id }) { return this.closeSlot(this.requireSlot(record, id)); }
  closeForRecord(record) {
    const slot = this.slots.get(record);
    return slot ? this.closeSlot(slot) : Promise.resolve();
  }

  async dispose() {
    this.closed = true;
    await Promise.allSettled([...this.slots.values()].map((slot) => this.closeSlot(slot)));
  }
}

module.exports = { SideChatService, allowedRecord };
