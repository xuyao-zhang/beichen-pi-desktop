"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const {
  OBSERVATION_MASK_MIN_CHARS,
  computeProtectionSets,
  estimateMessageTokens,
  estimateTextTokens,
  extractMessageText,
  extractToolTarget,
  hasErrorStackSignal,
  indexToolCalls,
  isVerboseToolMessage,
  maskMessageContent,
  normalizeEntryId,
  selectAutoMaskTargets,
} = require("./directives.cjs");

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_ZONE0_TOKENS = 2_400;
const MEMORY_TAG_PATTERN = /<beichen[_-]memory\b/i;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function concise(text, maxLen = 110) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function parseSessionBranchFromFile(sessionFile, leafId = null) {
  if (typeof sessionFile !== "string" || !sessionFile.trim()) {
    return { header: null, entries: [] };
  }
  const stat = fs.statSync(sessionFile, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return { header: null, entries: [] };

  const raw = fs.readFileSync(sessionFile, "utf8");
  const lines = raw.split("\n");
  let header = null;
  const allEntries = [];
  for (const line of lines) {
    const trimmed = line.replace(/^\ufeff/, "").trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    if (!header && parsed.type === "session") {
      header = parsed;
      continue;
    }
    if (typeof parsed.id === "string" && parsed.id) {
      allEntries.push(parsed);
    }
  }
  if (!allEntries.length) return { header, entries: [] };

  const byId = new Map();
  for (const entry of allEntries) byId.set(entry.id, entry);

  const targetLeaf = (typeof leafId === "string" && byId.has(leafId))
    ? leafId
    : allEntries[allEntries.length - 1].id;

  const branch = [];
  const visited = new Set();
  let cursor = targetLeaf;
  while (cursor && !visited.has(cursor)) {
    const entry = byId.get(cursor);
    if (!entry) break;
    visited.add(cursor);
    branch.push(entry);
    cursor = typeof entry.parentId === "string" ? entry.parentId : null;
  }
  branch.reverse();
  return { header, entries: branch };
}

function computeZone0Hash({ systemPrompt = "", tools = [], sessionId = "", modelKey = "" }) {
  const canonicalTools = Array.isArray(tools)
    ? [...tools]
      .map((t) => (typeof t === "string" ? t : `${t?.name || ""}:${t?.description || ""}`))
      .sort()
      .join("|")
    : "";
  const seed = systemPrompt || canonicalTools
    ? `sys:${systemPrompt}\0tools:${canonicalTools}`
    : `zone0-static:${modelKey || "default"}:${sessionId || "session"}`;
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 16);
}

/**
 * Determines the exact KV Cache Boundary index in `messageEntries`.
 * Everything before `kvBoundaryIndex` is Zone 1 (stable cached history);
 * everything at or after `kvBoundaryIndex` is Zone 2 (trailing dynamic suffix).
 */
function findKvBoundaryIndex(messageEntries) {
  if (!messageEntries.length) return 0;
  // Find the last user turn start; everything before the active turn is cached Zone 1.
  let lastUserIdx = -1;
  for (let i = messageEntries.length - 1; i >= 0; i--) {
    if (messageEntries[i].message?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx <= 0) return 0;
  // Walk back past any assistant tool-call loop that hasn't closed with a terminal reply.
  for (let i = lastUserIdx - 1; i >= 0; i--) {
    const msg = messageEntries[i].message;
    if (msg?.role !== "assistant") continue;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const hasToolCall = content.some((b) => isRecord(b) && b.type === "toolCall");
    if (!hasToolCall) return i + 1;
  }
  return lastUserIdx;
}

function blockTitleForMessage(msg, targetPath, locale = "en") {
  const isZh = locale === "zh";
  if (msg.role === "user") {
    const text = extractMessageText(msg);
    if (MEMORY_TAG_PATTERN.test(text)) return isZh ? "提示词与注入记忆" : "Prompt + injected memory";
    return concise(text, 72) || (isZh ? "用户输入" : "User prompt");
  }
  if (msg.role === "assistant") {
    const text = extractMessageText(msg);
    if (text) return concise(text, 72);
    const calls = Array.isArray(msg.content)
      ? msg.content.filter((b) => isRecord(b) && b.type === "toolCall").map((b) => b.name).filter(Boolean)
      : [];
    return calls.length
      ? (isZh ? `工具调用（${calls.join(", ")}）` : `Tool calls (${calls.join(", ")})`)
      : (isZh ? "助手回复" : "Assistant reply");
  }
  if (msg.role === "toolResult" || msg.role === "bashExecution") {
    const tool = msg.role === "bashExecution" ? "bash" : (typeof msg.toolName === "string" && msg.toolName ? msg.toolName : "tool");
    return targetPath ? `${tool} · ${targetPath}` : (isZh ? `${tool} 输出` : `${tool} output`);
  }
  if (msg.role === "compactionSummary" || msg.role === "branchSummary") {
    return isZh ? "压缩摘要" : "Compaction summary";
  }
  return String(msg.role || (isZh ? "消息" : "Message"));
}

function inspectContextSnapshot({
  sessionId = "",
  entries = [],
  ledger = null,
  contextWindow = DEFAULT_CONTEXT_WINDOW,
  systemPrompt = "",
  tools = [],
  zone0TokensOverride = null,
  modelProvider = "",
  modelId = "",
  isLocalModel = false,
  baseUrl = "",
  locale = "en",
  protectLastTurns = 2,
  minChars = OBSERVATION_MASK_MIN_CHARS,
} = {}) {
  const isZh = locale === "zh";
  const safeWindow = Number.isFinite(contextWindow) && contextWindow > 0 ? Math.round(contextWindow) : DEFAULT_CONTEXT_WINDOW;
  const directives = isRecord(ledger?.directives) ? ledger.directives : {};
  const messageEntries = (entries || []).filter(
    (entry) => isRecord(entry) && entry.type === "message" && isRecord(entry.message) && normalizeEntryId(entry.id),
  );

  const zone0Hash = computeZone0Hash({
    systemPrompt,
    tools,
    sessionId,
    modelKey: `${modelProvider}/${modelId}`,
  });

  const computedZone0 = systemPrompt
    ? estimateTextTokens(systemPrompt) + (Array.isArray(tools) ? tools.length * 140 : 0)
    : (Number.isFinite(zone0TokensOverride) && zone0TokensOverride > 0 ? Math.round(zone0TokensOverride) : DEFAULT_ZONE0_TOKENS);

  const toolCallsById = indexToolCalls(messageEntries);
  const { protectedErrorIndices } = computeProtectionSets(messageEntries, { protectLastTurns });
  const kvBoundaryIndex = findKvBoundaryIndex(messageEntries);
  const autoMaskPreview = selectAutoMaskTargets(messageEntries, ledger, { protectLastTurns, minChars });
  const autoMaskSet = new Set(autoMaskPreview.entryIds);

  const blocks = [
    {
      entryId: "zone0:static-prefix",
      zone: "zone0",
      aboveKvBoundary: true,
      role: "system",
      toolName: null,
      targetPath: "",
      title: isZh ? "系统规则与排序后的工具定义" : "System rules & sorted tool schemas",
      preview: `SHA-256 ${zone0Hash}`,
      rawTokens: computedZone0,
      activeTokens: computedZone0,
      savedTokens: 0,
      charCount: systemPrompt.length,
      byteCount: Buffer.byteLength(systemPrompt, "utf8"),
      directive: "pin",
      isError: false,
      protectedError: false,
      canPin: false,
      canMask: false,
      canEvict: false,
      kvInvalidationRisk: true,
      autoMaskCandidate: false,
      locked: true,
    },
  ];

  let zone1RawTokens = 0;
  let zone1ActiveTokens = 0;
  let zone2RawTokens = 0;
  let zone2ActiveTokens = 0;
  let totalSavedTokens = 0;
  let protectedErrorCount = 0;
  let activeDirectiveCount = 0;

  for (let i = 0; i < messageEntries.length; i++) {
    const entry = messageEntries[i];
    const msg = entry.message;
    const zone = i < kvBoundaryIndex ? "zone1" : "zone2";
    const aboveKvBoundary = zone === "zone1";
    const text = extractMessageText(msg);
    const charCount = text.length;
    const byteCount = Buffer.byteLength(text, "utf8");
    const rawTokens = estimateMessageTokens(msg);
    const targetPath = extractToolTarget(msg, toolCallsById);
    const directive = directives[entry.id]?.action || "none";
    if (directive !== "none") activeDirectiveCount++;

    const isError = hasErrorStackSignal(msg);
    const protectedError = protectedErrorIndices.has(i);
    if (protectedError) protectedErrorCount++;

    let activeTokens = rawTokens;
    if (directive === "mask") {
      const masked = maskMessageContent(msg, { entryId: entry.id, toolCallsById });
      activeTokens = Math.min(rawTokens, estimateMessageTokens(masked));
    } else if (directive === "evict") {
      activeTokens = msg.role === "toolResult" ? Math.min(rawTokens, 12) : 0;
    }

    const savedTokens = Math.max(0, rawTokens - activeTokens);
    totalSavedTokens += savedTokens;

    if (zone === "zone1") {
      zone1RawTokens += rawTokens;
      zone1ActiveTokens += activeTokens;
    } else {
      zone2RawTokens += rawTokens;
      zone2ActiveTokens += activeTokens;
    }

    const isTool = msg.role === "toolResult" || msg.role === "bashExecution";
    const bloated = isVerboseToolMessage(msg, { minChars });
    const role = msg.role === "bashExecution"
      ? "toolResult"
      : (msg.role === "user" && MEMORY_TAG_PATTERN.test(text) ? "memory" : (msg.role || "message"));

    blocks.push({
      entryId: entry.id,
      zone,
      aboveKvBoundary,
      role,
      toolName: msg.role === "bashExecution" ? "bash" : (typeof msg.toolName === "string" ? msg.toolName : null),
      targetPath,
      title: blockTitleForMessage(msg, targetPath, locale),
      preview: concise(text, 140),
      rawTokens,
      activeTokens,
      savedTokens,
      charCount,
      byteCount,
      directive,
      isError,
      protectedError,
      canPin: true,
      canMask: isTool && !protectedError && charCount > 120,
      canEvict: !protectedError,
      kvInvalidationRisk: aboveKvBoundary,
      autoMaskCandidate: autoMaskSet.has(entry.id),
      bloated,
      locked: false,
    });
  }

  const totalRawTokens = computedZone0 + zone1RawTokens + zone2RawTokens;
  const totalActiveTokens = computedZone0 + zone1ActiveTokens + zone2ActiveTokens;
  const kvBoundaryTokens = computedZone0 + zone1ActiveTokens;
  const usagePct = safeWindow > 0 ? Number(Math.min(100, (totalActiveTokens / safeWindow) * 100).toFixed(1)) : 0;
  const kvCacheHitPct = totalActiveTokens > 0
    ? Number(Math.min(100, (kvBoundaryTokens / totalActiveTokens) * 100).toFixed(1))
    : 100;

  return {
    v: 1,
    sessionId,
    contextWindow: safeWindow,
    zone0Hash,
    zone0Tokens: computedZone0,
    zone1Tokens: zone1ActiveTokens,
    zone2Tokens: zone2ActiveTokens,
    totalRawTokens,
    totalActiveTokens,
    totalSavedTokens,
    usagePct,
    kvBoundaryIndex: kvBoundaryIndex + 1, // +1 accounts for synthetic Zone 0 prefix block at index 0
    kvBoundaryTokens,
    kvCacheHitPct,
    maskableCount: autoMaskPreview.entryIds.length,
    maskableSavingsTokens: autoMaskPreview.estimatedSavedTokens,
    protectedErrorCount,
    activeDirectiveCount,
    modelProvider,
    modelId,
    baseUrl,
    isLocalModel: Boolean(isLocalModel),
    blocks,
  };
}

module.exports = {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_ZONE0_TOKENS,
  parseSessionBranchFromFile,
  computeZone0Hash,
  findKvBoundaryIndex,
  inspectContextSnapshot,
};
