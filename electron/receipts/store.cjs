"use strict";

const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { analyzeSpecGuard } = require("./spec-guard.cjs");

const GENESIS_HASH = "0".repeat(64);
const MAX_RECEIPTS_PER_SESSION = 500;

function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256Text(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

function computeReceiptHash(body, prevHash = GENESIS_HASH) {
  return sha256Text(`${prevHash}\n${canonicalJson(body)}`);
}

function isLocalBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return false;
  try {
    const parsed = new URL(baseUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host) return false;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
    if (host.endsWith(".local") || host.endsWith(".localhost")) return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return /^https?:\/\/(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i.test(baseUrl.trim());
  }
}

function detectOriginKind(origin = {}) {
  if (origin.isLocal === true) return "local";
  if (origin.kind === "local" || origin.kind === "cloud") return origin.kind;
  const baseUrl = String(origin.baseUrl || "").trim();
  const provider = String(origin.provider || "").trim().toLowerCase();
  const modelId = String(origin.modelId || "").trim().toLowerCase();
  if (
    isLocalBaseUrl(baseUrl) ||
    /^(?:ollama|lmstudio|lm-studio|llama\.cpp|llamacpp|llama-cpp|llama-server|vllm|sglang|local)(?:$|[:/_-])/.test(provider) ||
    /^(?:ollama|lmstudio|llamacpp|vllm|sglang)\//.test(modelId)
  ) {
    return "local";
  }
  return "cloud";
}

function normalizeTurnStatus(status) {
  if (status === "failed" || status === "error") return "failed";
  if (status === "aborted" || status === "cancelled") return "aborted";
  return "passed";
}

function normalizeFileEntry(entry) {
  return {
    path: String(entry?.path || ""),
    action: String(entry?.action || "update"),
    beforeSha256: typeof entry?.beforeSha256 === "string" ? entry.beforeSha256 : null,
    afterSha256: typeof entry?.afterSha256 === "string" ? entry.afterSha256 : null,
    ...(entry?.matchMode ? { matchMode: String(entry.matchMode) } : {}),
  };
}

function normalizeCommandEntry(entry) {
  return {
    command: String(entry?.command || "").slice(0, 240),
    exitCode: typeof entry?.exitCode === "number" && Number.isFinite(entry.exitCode) ? entry.exitCode : null,
    ...(typeof entry?.durationMs === "number" ? { durationMs: entry.durationMs } : {}),
  };
}

function normalizeRepairEntry(entry) {
  return {
    kind: String(entry?.kind || "repair"),
    ...(entry?.toolName ? { toolName: String(entry.toolName) } : {}),
    ...(Array.isArray(entry?.stages) ? { stages: entry.stages.map(String) } : {}),
    ...(entry?.detail ? { detail: String(entry.detail).slice(0, 200) } : {}),
  };
}

/**
 * Builds one immutable hash-chained Execution Receipt for a completed turn.
 */
function buildExecutionReceipt(input = {}, prevHash = GENESIS_HASH) {
  const files = Array.isArray(input.files) ? input.files.map(normalizeFileEntry) : [];
  const commands = Array.isArray(input.commands) ? input.commands.map(normalizeCommandEntry) : [];
  const repairs = Array.isArray(input.repairs) ? input.repairs.map(normalizeRepairEntry) : [];
  const specGuard = input.specGuard || analyzeSpecGuard({
    diff: typeof input.diff === "string" ? input.diff : "",
    files,
  });

  const originInput = input.origin && typeof input.origin === "object" ? input.origin : {};
  const originKind = detectOriginKind(originInput);
  const origin = {
    kind: originKind,
    isLocal: originKind === "local",
    provider: String(originInput.provider || "unknown"),
    modelId: String(originInput.modelId || "unknown"),
    ...(originInput.baseUrl ? { baseUrl: String(originInput.baseUrl) } : {}),
  };

  const kvStabilityPct = typeof input.kvStabilityPct === "number" && Number.isFinite(input.kvStabilityPct)
    ? Math.max(0, Math.min(100, Math.round(input.kvStabilityPct * 10) / 10))
    : null;

  const status = normalizeTurnStatus(input.status);

  const body = {
    version: 1,
    id: typeof input.id === "string" && input.id ? input.id : randomUUID(),
    seq: typeof input.seq === "number" && Number.isSafeInteger(input.seq) ? input.seq : 1,
    sessionId: String(input.sessionId || "default"),
    turnId: String(input.turnId || ""),
    timestamp: typeof input.timestamp === "number" && Number.isFinite(input.timestamp) ? input.timestamp : Date.now(),
    status,
    origin,
    kvStabilityPct,
    files,
    commands,
    repairs,
    specGuard,
  };

  const normalizedPrev = typeof prevHash === "string" && /^[a-f0-9]{64}$/.test(prevHash) ? prevHash : GENESIS_HASH;
  const receiptHash = computeReceiptHash(body, normalizedPrev);

  return {
    ...body,
    prevHash: normalizedPrev,
    receiptHash,
    shortHash: receiptHash.slice(0, 8),
  };
}

/**
 * Verifies hash-chain integrity across an ordered list of receipts.
 */
function verifyReceiptChain(receipts) {
  if (!Array.isArray(receipts) || receipts.length === 0) {
    return { valid: true, brokenIndex: -1, count: 0, headHash: GENESIS_HASH };
  }

  let expectedPrev = GENESIS_HASH;
  for (let i = 0; i < receipts.length; i++) {
    const item = receipts[i];
    if (!item || typeof item !== "object" || item.prevHash !== expectedPrev) {
      return { valid: false, brokenIndex: i, count: receipts.length, headHash: expectedPrev };
    }
    const { prevHash, receiptHash, shortHash: _short, chainValid: _cv, ...body } = item;
    const recomputed = computeReceiptHash(body, prevHash);
    if (recomputed !== receiptHash) {
      return { valid: false, brokenIndex: i, count: receipts.length, headHash: expectedPrev };
    }
    expectedPrev = receiptHash;
  }

  return { valid: true, brokenIndex: -1, count: receipts.length, headHash: expectedPrev };
}

/**
 * Persistent hash-chained receipt store under `<stateDir>/receipts/`.
 */
function createReceiptStore({ stateDir }) {
  if (typeof stateDir !== "string" || !stateDir) {
    throw new Error("ReceiptStore requires a stateDir path.");
  }
  const receiptsDir = path.join(stateDir, "receipts");

  const fileForSession = (sessionId) => {
    const key = sha256Text(String(sessionId || "default")).slice(0, 24);
    return path.join(receiptsDir, `${key}.jsonl`);
  };

  const readAll = (sessionId) => {
    const filePath = fileForSession(sessionId);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const items = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        items.push(JSON.parse(trimmed));
      } catch {
        // Ignore trailing truncated line on crash recovery.
      }
    }
    return items;
  };

  return {
    append(sessionId, input = {}) {
      fs.mkdirSync(receiptsDir, { recursive: true, mode: 0o700 });
      const existing = readAll(sessionId);
      const last = existing.at(-1);
      const prevHash = last?.receiptHash || GENESIS_HASH;
      const nextSeq = last ? (last.seq || existing.length) + 1 : 1;
      const receipt = buildExecutionReceipt({ ...input, sessionId, seq: nextSeq }, prevHash);
      const filePath = fileForSession(sessionId);

      // Keep file bounded without breaking chain: when over cap, still append; list() slices latest view.
      fs.appendFileSync(filePath, `${JSON.stringify(receipt)}\n`, "utf8");
      const verification = verifyReceiptChain([...existing, receipt]);
      return { ...receipt, chainValid: verification.valid };
    },

    list(sessionId, { limit = 50 } = {}) {
      const all = readAll(sessionId);
      const verification = verifyReceiptChain(all);
      const capped = limit > 0 && all.length > limit ? all.slice(-Math.min(limit, MAX_RECEIPTS_PER_SESSION)) : all;
      return capped.map((item) => ({ ...item, chainValid: verification.valid }));
    },

    latest(sessionId) {
      const items = this.list(sessionId, { limit: 1 });
      return items.at(-1) || null;
    },

    verify(sessionId) {
      return verifyReceiptChain(readAll(sessionId));
    },
  };
}

module.exports = {
  GENESIS_HASH,
  canonicalJson,
  computeReceiptHash,
  buildExecutionReceipt,
  verifyReceiptChain,
  createReceiptStore,
};
