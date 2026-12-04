"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { readState, writeJsonAtomic } = require("../config/atomic-json.cjs");

const DIRECTIVE_SCHEMA_VERSION = 1;
const VALID_ACTIONS = new Set(["pin", "mask", "evict", "restore"]);
const PERSISTED_ACTIONS = new Set(["pin", "mask", "evict"]);
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_ENTRY_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * JetBrains NeurIPS '25 ("The Complexity Trap") Stage-1 Observation Masking threshold:
 * aged verbose tool outputs exceeding 800 characters are replaced deterministically
 * with a compact 1-line placeholder (0 LLM calls, 100% lossless restore).
 */
const OBSERVATION_MASK_MIN_CHARS = 800;
const DEFAULT_PROTECT_LAST_TURNS = 2;
const DEFAULT_PROTECT_RECENT_ERRORS = 3;

const ERROR_STACK_PATTERN = new RegExp(
  [
    "\\b(?:TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|EvalError|URIError|AggregateError)\\b",
    "\\b(?:Traceback \\(most recent call last\\)|UnhandledPromiseRejection|Segmentation fault|panic:)\\b",
    "\\b(?:Error|Exception|FATAL|FAILED|FAIL)\\s*[:\\[]",
    "\\bat\\s+[A-Za-z0-9_$.<>]+\\s*\\([^\\n)]+:\\d+(?::\\d+)?\\)",
    "\\bexit(?:ed)?\\s+(?:with\\s+)?code\\s+[1-9]\\d*\\b",
    "(?:错误|异常|报错|堆栈|失败)\\s*[：:]",
  ].join("|"),
  "i",
);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeSessionId(sessionId) {
  if (typeof sessionId !== "string") return "";
  const trimmed = sessionId.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("\0")) {
    return "";
  }
  return SAFE_SESSION_ID.test(trimmed) ? trimmed : "";
}

function normalizeEntryId(entryId) {
  if (typeof entryId !== "string") return "";
  const trimmed = entryId.trim();
  if (!trimmed || trimmed.includes("\0")) return "";
  return SAFE_ENTRY_ID.test(trimmed) ? trimmed : "";
}

function directiveFilePath(xrayDir, sessionId) {
  const safeId = normalizeSessionId(sessionId);
  if (!safeId) throw new Error("invalid_session_id");
  if (typeof xrayDir !== "string" || !xrayDir.trim() || !path.isAbsolute(xrayDir)) {
    throw new Error("invalid_xray_dir");
  }
  const resolvedDir = path.resolve(xrayDir);
  const filePath = path.resolve(resolvedDir, `${safeId}.xray.json`);
  if (path.dirname(filePath) !== resolvedDir) {
    throw new Error("invalid_session_id");
  }
  return filePath;
}

function emptyLedger(sessionId) {
  return {
    v: DIRECTIVE_SCHEMA_VERSION,
    sessionId,
    updatedAt: 0,
    directives: {},
  };
}

function sanitizeLedger(raw, sessionId) {
  const base = emptyLedger(sessionId);
  if (!isRecord(raw)) return base;
  const directives = {};
  if (isRecord(raw.directives)) {
    for (const [entryId, entry] of Object.entries(raw.directives)) {
      const safeEntryId = normalizeEntryId(entryId);
      if (!safeEntryId || !isRecord(entry) || !PERSISTED_ACTIONS.has(entry.action)) continue;
      directives[safeEntryId] = {
        action: entry.action,
        updatedAt: typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        ...(typeof entry.reason === "string" && entry.reason ? { reason: entry.reason.slice(0, 48) } : {}),
      };
    }
  }
  return {
    v: DIRECTIVE_SCHEMA_VERSION,
    sessionId: normalizeSessionId(raw.sessionId) || sessionId,
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    directives,
  };
}

function readDirectiveLedger(xrayDir, sessionId) {
  const safeId = normalizeSessionId(sessionId);
  if (!safeId) return emptyLedger("");
  const filePath = directiveFilePath(xrayDir, safeId);
  const read = readState(filePath, { recover: true });
  return sanitizeLedger(read.value, safeId);
}

function writeDirectiveLedger(xrayDir, sessionId, ledger) {
  const safeId = normalizeSessionId(sessionId);
  if (!safeId) throw new Error("invalid_session_id");
  const filePath = directiveFilePath(xrayDir, safeId);
  const sanitized = sanitizeLedger(ledger, safeId);
  sanitized.updatedAt = Date.now();
  writeJsonAtomic(filePath, sanitized, { backup: true });
  return sanitized;
}

function applyDirectiveToLedger(xrayDir, sessionId, { entryId, action, reason = "user" }) {
  const safeId = normalizeSessionId(sessionId);
  const safeEntryId = normalizeEntryId(entryId);
  if (!safeId) throw new Error("invalid_session_id");
  if (!safeEntryId) throw new Error("invalid_entry_id");
  if (!VALID_ACTIONS.has(action)) throw new Error("invalid_directive_action");

  const ledger = readDirectiveLedger(xrayDir, safeId);
  const nextDirectives = { ...ledger.directives };
  if (action === "restore") {
    delete nextDirectives[safeEntryId];
  } else {
    nextDirectives[safeEntryId] = {
      action,
      updatedAt: Date.now(),
      reason: typeof reason === "string" && reason ? reason.slice(0, 48) : "user",
    };
  }
  return writeDirectiveLedger(xrayDir, safeId, {
    ...ledger,
    directives: nextDirectives,
  });
}

function restoreAllDirectives(xrayDir, sessionId) {
  const safeId = normalizeSessionId(sessionId);
  if (!safeId) throw new Error("invalid_session_id");
  return writeDirectiveLedger(xrayDir, safeId, emptyLedger(safeId));
}

function estimateTextTokens(text) {
  if (typeof text !== "string" || !text) return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

function extractMessageText(message) {
  if (!isRecord(message)) return "";
  if (message.role === "bashExecution") {
    return [message.command, message.output].filter((v) => typeof v === "string").join("\n");
  }
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    const parts = [];
    for (const block of message.content) {
      if (!isRecord(block)) continue;
      if (typeof block.text === "string") parts.push(block.text);
      else if (typeof block.thinking === "string") parts.push(block.thinking);
    }
    return parts.join("\n");
  }
  if (typeof message.summary === "string") return message.summary;
  return "";
}

function estimateMessageTokens(message) {
  if (!isRecord(message)) return 0;
  if (message.role === "bashExecution") {
    if (message.excludeFromContext) return 0;
    return 32 + estimateTextTokens(message.command) + estimateTextTokens(message.output) + estimateTextTokens(message.fullOutputPath);
  }
  if (message.role === "compactionSummary" || message.role === "branchSummary") {
    return 48 + estimateTextTokens(message.summary);
  }
  let tokens = 6;
  if (message.role === "toolResult") {
    tokens += estimateTextTokens(message.toolCallId) + estimateTextTokens(message.toolName);
  }
  if (typeof message.content === "string") return tokens + estimateTextTokens(message.content);
  if (!Array.isArray(message.content)) return tokens;
  for (const block of message.content) {
    tokens += 4;
    if (!isRecord(block)) continue;
    if (block.type === "image") {
      tokens += 1200;
    } else if (block.type === "toolCall") {
      tokens += estimateTextTokens(block.id) + estimateTextTokens(block.name) + estimateTextTokens(JSON.stringify(block.arguments ?? {}));
    } else {
      tokens += estimateTextTokens(block.text) + estimateTextTokens(block.thinking);
    }
  }
  return tokens;
}

function indexToolCalls(messagesOrEntries) {
  const calls = new Map();
  for (const item of messagesOrEntries || []) {
    const msg = isRecord(item?.message) ? item.message : item;
    if (!isRecord(msg) || msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (isRecord(block) && block.type === "toolCall" && typeof block.id === "string" && block.id) {
        calls.set(block.id, {
          name: typeof block.name === "string" ? block.name : "tool",
          arguments: isRecord(block.arguments) ? block.arguments : {},
        });
      }
    }
  }
  return calls;
}

function extractToolTarget(message, toolCallsById) {
  if (!isRecord(message)) return "";
  if (message.role === "bashExecution" && typeof message.command === "string") {
    return message.command.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  const call = typeof message.toolCallId === "string" ? toolCallsById?.get(message.toolCallId) : undefined;
  const args = call?.arguments;
  if (isRecord(args)) {
    for (const key of ["path", "file_path", "filePath", "target", "command", "pattern", "query", "url", "glob"]) {
      const value = args[key];
      if (typeof value === "string" && value.trim()) {
        return value.replace(/\s+/g, " ").trim().slice(0, 120);
      }
    }
    if (Array.isArray(args.files) && args.files.length > 0 && isRecord(args.files[0]) && typeof args.files[0].path === "string") {
      const first = args.files[0].path.trim();
      return args.files.length > 1 ? `${first} (+${args.files.length - 1})` : first.slice(0, 120);
    }
  }
  if (typeof message.fullOutputPath === "string" && message.fullOutputPath.trim()) {
    return message.fullOutputPath.trim().slice(0, 120);
  }
  return "";
}

function hasErrorStackSignal(message) {
  if (!isRecord(message)) return false;
  if (message.isError === true) return true;
  if (message.role === "bashExecution" && typeof message.exitCode === "number" && message.exitCode !== 0) {
    return true;
  }
  const text = extractMessageText(message);
  if (!text) return false;
  // Scan head and tail so huge logs still detect trailing error stacks in O(1).
  const sample = text.length > 8192 ? `${text.slice(0, 4096)}\n${text.slice(-4096)}` : text;
  return ERROR_STACK_PATTERN.test(sample);
}

/**
 * Computes which message indices belong to the protected recent-turn tail and
 * which indices contain protected recent raw error stacks.
 */
function computeProtectionSets(messages, {
  protectLastTurns = DEFAULT_PROTECT_LAST_TURNS,
  protectRecentErrors = DEFAULT_PROTECT_RECENT_ERRORS,
} = {}) {
  const recentTurnIndices = new Set();
  const protectedErrorIndices = new Set();
  if (!Array.isArray(messages) || messages.length === 0) {
    return { recentTurnIndices, protectedErrorIndices, activeTailStart: 0 };
  }

  const userIndices = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = isRecord(messages[i]?.message) ? messages[i].message : messages[i];
    if (isRecord(msg) && msg.role === "user") userIndices.push(i);
  }

  const safeTurns = Number.isInteger(protectLastTurns) && protectLastTurns >= 0 ? protectLastTurns : DEFAULT_PROTECT_LAST_TURNS;
  let activeTailStart = messages.length;
  if (safeTurns > 0) {
    if (userIndices.length <= safeTurns) {
      activeTailStart = 0;
    } else {
      activeTailStart = userIndices[userIndices.length - safeTurns];
    }
    for (let i = activeTailStart; i < messages.length; i++) {
      recentTurnIndices.add(i);
    }
  }

  // Strictly protect the most recent raw error stacks anywhere in the session
  // (plus every error inside the recent turn tail).
  let errorsProtected = 0;
  const maxErrors = Number.isInteger(protectRecentErrors) && protectRecentErrors >= 0
    ? protectRecentErrors
    : DEFAULT_PROTECT_RECENT_ERRORS;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = isRecord(messages[i]?.message) ? messages[i].message : messages[i];
    if (!isRecord(msg)) continue;
    if (msg.role !== "toolResult" && msg.role !== "bashExecution") continue;
    if (!hasErrorStackSignal(msg)) continue;
    if (recentTurnIndices.has(i) || errorsProtected < maxErrors) {
      protectedErrorIndices.add(i);
      errorsProtected++;
    }
  }

  return { recentTurnIndices, protectedErrorIndices, activeTailStart };
}

function buildMaskedPlaceholder({ toolName, targetPath, byteCount, entryId }) {
  const cleanTool = typeof toolName === "string" && toolName.trim() ? toolName.trim() : "tool";
  const cleanTarget = typeof targetPath === "string" ? targetPath.replace(/[\r\n]+/g, " ").trim().slice(0, 120) : "";
  const safeBytes = Math.max(0, Math.round(Number(byteCount) || 0));
  const safeEntry = typeof entryId === "string" && entryId.trim() ? entryId.trim() : "unknown";
  const targetPart = cleanTarget ? ` · target:${cleanTarget}` : "";
  return `[Masked tool output · tool:${cleanTool}${targetPart} · ${safeBytes} bytes · entry:${safeEntry} · reversible]`;
}

function maskMessageContent(message, { entryId, toolCallsById }) {
  if (!isRecord(message)) return message;
  const text = extractMessageText(message);
  const byteCount = Buffer.byteLength(text, "utf8");
  const toolName = message.role === "bashExecution"
    ? "bash"
    : (typeof message.toolName === "string" && message.toolName ? message.toolName : message.role || "message");
  const targetPath = extractToolTarget(message, toolCallsById);
  const placeholder = buildMaskedPlaceholder({ toolName, targetPath, byteCount, entryId });

  if (message.role === "bashExecution") {
    return {
      ...message,
      output: placeholder,
    };
  }
  if (typeof message.content === "string") {
    return {
      ...message,
      content: placeholder,
    };
  }
  if (Array.isArray(message.content)) {
    const nonText = message.content.filter((block) => !(isRecord(block) && block.type === "text"));
    return {
      ...message,
      content: [{ type: "text", text: placeholder }, ...nonText],
    };
  }
  return {
    ...message,
    content: [{ type: "text", text: placeholder }],
  };
}

function isVerboseToolMessage(message, { minChars = OBSERVATION_MASK_MIN_CHARS, minTokens = 0 } = {}) {
  if (!isRecord(message)) return false;
  if (message.role !== "toolResult" && message.role !== "bashExecution") return false;
  const text = extractMessageText(message);
  const charCount = text.length;
  const tokenCount = estimateTextTokens(text);
  if (minTokens > 0) return tokenCount >= minTokens && charCount > Math.min(minChars, 200);
  return charCount > minChars;
}

/**
 * Selects aged verbose tool outputs for Stage-1 deterministic reversible masking.
 * Strictly honors:
 *  - pinned entries (never auto-masked)
 *  - already masked/evicted entries (idempotent)
 *  - recent turns (`protectLastTurns`)
 *  - recent raw error stacks (`protectedErrorIndices`) — NEVER masked!
 */
function selectAutoMaskTargets(entries, ledger, options = {}) {
  const minChars = typeof options.minChars === "number" && options.minChars >= 0
    ? options.minChars
    : OBSERVATION_MASK_MIN_CHARS;
  const minTokens = typeof options.minTokens === "number" && options.minTokens > 0
    ? options.minTokens
    : 0;
  const protectLastTurns = typeof options.protectLastTurns === "number" && options.protectLastTurns >= 0
    ? options.protectLastTurns
    : DEFAULT_PROTECT_LAST_TURNS;

  const directives = ledger?.directives || {};
  const messageEntries = (entries || []).filter((e) => isRecord(e) && e.type === "message" && isRecord(e.message) && normalizeEntryId(e.id));
  const toolCallsById = indexToolCalls(messageEntries);
  const { recentTurnIndices, protectedErrorIndices } = computeProtectionSets(messageEntries, { protectLastTurns });

  const entryIds = [];
  let estimatedSavedTokens = 0;
  let skippedProtectedErrors = 0;
  let skippedPinned = 0;

  for (let i = 0; i < messageEntries.length; i++) {
    const entry = messageEntries[i];
    const msg = entry.message;
    if (!isVerboseToolMessage(msg, { minChars, minTokens })) continue;

    const existing = directives[entry.id]?.action;
    if (existing === "pin") {
      skippedPinned++;
      continue;
    }
    if (existing === "mask" || existing === "evict") continue;

    if (protectedErrorIndices.has(i)) {
      skippedProtectedErrors++;
      continue;
    }
    if (recentTurnIndices.has(i)) continue;

    const beforeTokens = estimateMessageTokens(msg);
    const masked = maskMessageContent(msg, { entryId: entry.id, toolCallsById });
    const afterTokens = estimateMessageTokens(masked);
    if (beforeTokens <= afterTokens) continue;

    entryIds.push(entry.id);
    estimatedSavedTokens += beforeTokens - afterTokens;
  }

  return {
    entryIds,
    estimatedSavedTokens,
    skippedProtectedErrors,
    skippedPinned,
  };
}

function applyMaskOldOutputsToLedger(xrayDir, sessionId, entries, options = {}) {
  const safeId = normalizeSessionId(sessionId);
  if (!safeId) throw new Error("invalid_session_id");
  const ledger = readDirectiveLedger(xrayDir, safeId);
  const selection = selectAutoMaskTargets(entries, ledger, options);
  if (selection.entryIds.length === 0) {
    return {
      ledger,
      maskedCount: 0,
      maskedEntryIds: [],
      estimatedSavedTokens: 0,
      skippedProtectedErrors: selection.skippedProtectedErrors,
      skippedPinned: selection.skippedPinned,
    };
  }
  const now = Date.now();
  const nextDirectives = { ...ledger.directives };
  for (const entryId of selection.entryIds) {
    nextDirectives[entryId] = {
      action: "mask",
      updatedAt: now,
      reason: "auto-mask-old",
    };
  }
  const savedLedger = writeDirectiveLedger(xrayDir, safeId, {
    ...ledger,
    directives: nextDirectives,
  });
  return {
    ledger: savedLedger,
    maskedCount: selection.entryIds.length,
    maskedEntryIds: selection.entryIds,
    estimatedSavedTokens: selection.estimatedSavedTokens,
    skippedProtectedErrors: selection.skippedProtectedErrors,
    skippedPinned: selection.skippedPinned,
  };
}

function messageSignature(msg) {
  if (!isRecord(msg)) return "";
  if (msg.role === "toolResult" && typeof msg.toolCallId === "string" && msg.toolCallId) {
    return `tool:${msg.toolCallId}:${msg.toolName || ""}:${msg.timestamp ?? ""}`;
  }
  const text = extractMessageText(msg);
  const digest = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
  return `${msg.role || ""}:${msg.timestamp ?? ""}:${digest}`;
}

/**
 * Resolves outgoing runtime messages to their persistent session entry IDs without
 * mutating JSONL. Matches by direct entryId, toolCallId, or role+timestamp+hash.
 */
function resolveEntryIdsForMessages(messages, branchEntries) {
  const ids = new Array(messages.length).fill("");
  if (!Array.isArray(messages) || !messages.length) return ids;
  const branchMessages = (branchEntries || []).filter((e) => isRecord(e) && e.type === "message" && isRecord(e.message) && normalizeEntryId(e.id));
  if (!branchMessages.length) {
    for (let i = 0; i < messages.length; i++) {
      const candidate = messages[i]?.entryId ?? messages[i]?.id;
      if (normalizeEntryId(candidate)) ids[i] = normalizeEntryId(candidate);
    }
    return ids;
  }

  const byToolCallId = new Map();
  const bySignature = new Map();
  for (const entry of branchMessages) {
    const msg = entry.message;
    if (msg.role === "toolResult" && typeof msg.toolCallId === "string" && msg.toolCallId) {
      byToolCallId.set(msg.toolCallId, entry.id);
    }
    const sig = messageSignature(msg);
    if (!bySignature.has(sig)) bySignature.set(sig, []);
    bySignature.get(sig).push(entry.id);
  }

  const consumed = new Set();
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const direct = normalizeEntryId(msg.entryId ?? msg.id);
    if (direct) {
      ids[i] = direct;
      consumed.add(direct);
      continue;
    }
    if (msg.role === "toolResult" && typeof msg.toolCallId === "string" && byToolCallId.has(msg.toolCallId)) {
      const found = byToolCallId.get(msg.toolCallId);
      ids[i] = found;
      consumed.add(found);
      continue;
    }
    const sig = messageSignature(msg);
    const list = bySignature.get(sig);
    if (list) {
      const next = list.find((candidate) => !consumed.has(candidate));
      if (next) {
        ids[i] = next;
        consumed.add(next);
      }
    }
  }
  return ids;
}

/**
 * Pure non-destructive context transform invoked inside Pi's `context` hook.
 * Zone 0 (systemPrompt & tool schemas) is NEVER touched.
 */
function transformMessagesWithDirectives(messages, branchEntries, ledger) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const directives = ledger?.directives;
  if (!isRecord(directives) || Object.keys(directives).length === 0) return messages;

  const entryIds = resolveEntryIdsForMessages(messages, branchEntries);
  const toolCallsById = indexToolCalls(branchEntries?.length ? branchEntries : messages);

  // Collect toolCallIds present on non-evicted assistant messages so evicting a toolResult
  // never leaves an orphan toolCall that breaks Anthropic/OpenAI wire protocols.
  const survivingToolCallIds = new Set();
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const entryId = entryIds[i];
    const action = entryId ? directives[entryId]?.action : undefined;
    if (action === "evict") continue;
    if (isRecord(msg) && msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (isRecord(block) && block.type === "toolCall" && typeof block.id === "string") {
          survivingToolCallIds.add(block.id);
        }
      }
    }
  }

  let changed = false;
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const entryId = entryIds[i];
    const action = entryId ? directives[entryId]?.action : undefined;
    if (!action || action === "pin") {
      out.push(msg);
      continue;
    }
    if (action === "mask") {
      changed = true;
      out.push(maskMessageContent(msg, { entryId, toolCallsById }));
      continue;
    }
    if (action === "evict") {
      changed = true;
      if (isRecord(msg) && msg.role === "toolResult" && typeof msg.toolCallId === "string" && survivingToolCallIds.has(msg.toolCallId)) {
        out.push({
          ...msg,
          content: [{ type: "text", text: `[Evicted from active context · entry:${entryId}]` }],
        });
      }
      // Otherwise omit cleanly from outgoing context while keeping JSONL untouched.
      continue;
    }
    out.push(msg);
  }
  return changed ? out : messages;
}

function sha256Short(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex").slice(0, 16);
}

module.exports = {
  DIRECTIVE_SCHEMA_VERSION,
  OBSERVATION_MASK_MIN_CHARS,
  DEFAULT_PROTECT_LAST_TURNS,
  DEFAULT_PROTECT_RECENT_ERRORS,
  normalizeSessionId,
  normalizeEntryId,
  directiveFilePath,
  emptyLedger,
  readDirectiveLedger,
  writeDirectiveLedger,
  applyDirectiveToLedger,
  restoreAllDirectives,
  estimateTextTokens,
  estimateMessageTokens,
  extractMessageText,
  indexToolCalls,
  extractToolTarget,
  hasErrorStackSignal,
  computeProtectionSets,
  buildMaskedPlaceholder,
  maskMessageContent,
  isVerboseToolMessage,
  selectAutoMaskTargets,
  applyMaskOldOutputsToLedger,
  resolveEntryIdsForMessages,
  transformMessagesWithDirectives,
  sha256Short,
};
