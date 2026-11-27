"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");

const VISIBLE_TYPES = new Set(["message", "custom_message", "branch_summary", "compaction"]);
const MAX_ENTRIES = 50_000;
const MAX_SEED_BYTES = 32 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function modelSelection(state) {
  const model = state?.model;
  const selection = { provider: model?.provider, modelId: model?.id, thinkingLevel: state?.thinkingLevel };
  if (!validSelection(selection) || typeof model.api !== "string" || typeof model.baseUrl !== "string" || !ID.test(state.sessionId)) {
    throw new Error("side_chat_model_unavailable");
  }
  return { ...selection, api: model.api, baseUrl: model.baseUrl };
}

function matchesSelection(left, right) {
  return left.provider === right.provider && left.modelId === right.modelId && left.thinkingLevel === right.thinkingLevel &&
    left.api === right.api && left.baseUrl === right.baseUrl;
}

function lineageFrom(timeline) {
  if (!timeline || !Array.isArray(timeline.entries) || timeline.entries.length > MAX_ENTRIES ||
      (timeline.leafId !== null && (typeof timeline.leafId !== "string" || !ID.test(timeline.leafId)))) {
    throw new Error("side_chat_snapshot_unavailable");
  }
  if (timeline.leafId === null) return [];
  const byId = new Map();
  for (const entry of timeline.entries) {
    if (typeof entry?.id !== "string" || !ID.test(entry.id) || byId.has(entry.id) ||
      (entry.parentId !== null && (typeof entry.parentId !== "string" || !ID.test(entry.parentId)))) {
      throw new Error("side_chat_snapshot_invalid");
    }
    byId.set(entry.id, entry);
  }
  const chain = [];
  const used = new Set();
  for (let at = timeline.leafId; at !== null;) {
    const entry = byId.get(at);
    if (!entry || used.has(at)) throw new Error("side_chat_snapshot_invalid");
    used.add(at);
    chain.push(entry);
    at = entry.parentId;
  }
  return chain.reverse();
}

function withoutUnsettledTail(branch) {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message?.role === "user") break;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    const calls = message.content.filter((block) => block?.type === "toolCall").map((block) => block.id);
    if (!calls.length) return { branch, omittedUnsettledToolBatch: false };
    const results = new Set(branch.slice(index + 1).filter((item) => item.type === "message" && item.message?.role === "toolResult")
      .map((item) => item.message.toolCallId));
    if (calls.some((id) => typeof id !== "string" || !results.has(id))) {
      return { branch: branch.slice(0, index), omittedUnsettledToolBatch: true };
    }
    return { branch, omittedUnsettledToolBatch: false };
  }
  return { branch, omittedUnsettledToolBatch: false };
}

function replayPlan(timeline) {
  const { branch, omittedUnsettledToolBatch } = withoutUnsettledTail(lineageFrom(timeline));
  const compactAt = branch.findLastIndex((entry) => entry.type === "compaction");
  const visible = (entry) => entry.type !== "compaction" && VISIBLE_TYPES.has(entry.type);
  let entries;
  if (compactAt < 0) {
    entries = branch.filter(visible);
  } else {
    const compact = branch[compactAt];
    if (typeof compact.summary !== "string" || typeof compact.firstKeptEntryId !== "string") throw new Error("side_chat_snapshot_invalid");
    const anchor = branch.findIndex((entry) => entry.id === compact.firstKeptEntryId);
    // Native Pi presents the summary and skips the pre-compaction entries
    // when the recorded anchor does not exist on this ancestry.
    const before = anchor >= 0 && anchor < compactAt ? branch.slice(anchor, compactAt).filter(visible) : [];
    entries = [...before, { ...compact, firstKeptEntryId: before[0]?.id ?? null }, ...branch.slice(compactAt + 1).filter(visible)];
  }
  const packed = JSON.stringify(entries);
  if (Buffer.byteLength(packed) > MAX_SEED_BYTES) throw new Error("side_chat_snapshot_too_large");
  return { entries, omittedUnsettledToolBatch };
}

async function verifiedCwd(cwd) {
  try {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) throw new Error();
    const [stat, resolved] = await Promise.all([fs.lstat(cwd), fs.realpath(cwd)]);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !pathsEqual(cwd, resolved)) throw new Error();
    return resolved;
  } catch {
    throw new Error("side_chat_workspace_unavailable");
  }
}

async function captureParent({ cwd, backend, stillCurrent = () => true, signal }) {
  const root = await verifiedCwd(cwd);
  if (!backend || typeof backend.command !== "function") throw new Error("side_chat_parent_unavailable");
  signal?.throwIfAborted();
  const before = await backend.command({ type: "get_state" }, 12_000);
  const selection = modelSelection(before);
  signal?.throwIfAborted();
  const timeline = await backend.command({ type: "get_entries" }, 12_000);
  signal?.throwIfAborted();
  const after = await backend.command({ type: "get_state" }, 12_000);
  if (!stillCurrent() || before.sessionId !== after?.sessionId || !matchesSelection(selection, modelSelection(after))) {
    throw new Error("side_chat_parent_changed");
  }
  signal?.throwIfAborted();
  const { entries, omittedUnsettledToolBatch } = replayPlan(timeline);
  return {
    cwd: root, selection, entries, parentSessionId: before.sessionId, parentLeafId: timeline.leafId,
    parentWasBusy: Boolean(before.isStreaming || before.isCompacting || after.isStreaming || after.isCompacting),
    omittedUnsettledToolBatch,
  };
}

module.exports = { captureParent, matchesSelection, modelSelection, replayPlan, verifiedCwd, MAX_SEED_BYTES };
