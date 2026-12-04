"use strict";

const { isLocalModelUrl, isLocalTarget } = require("./local-compat.cjs");

const DEFAULT_OUTBOUND_COST_PER_1M_INPUT = 3.0;

function estimateTokensRough(text) {
  if (typeof text !== "string" || !text.length) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x3400 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f)) cjk++;
    else other++;
  }
  return Math.max(1, Math.ceil(cjk * 1.35 + other / 4));
}

/**
 * MinionS-style deterministic local pre-distillation helper:
 * Extracts structural declarations, signatures, and diagnostics from large workspace chunks
 * before optional 1-turn cloud escalation, cutting outbound tokens without any cloud call.
 */
function distillLocalContextChunk(text, maxTokens = 600) {
  const source = String(text || "");
  if (!source.trim()) return { text: "", originalTokens: 0, distilledTokens: 0, ratio: 1 };
  const originalTokens = estimateTokensRough(source);
  if (originalTokens <= maxTokens) {
    return { text: source.trim(), originalTokens, distilledTokens: originalTokens, ratio: 1 };
  }

  const lines = source.split(/\r?\n/);
  const kept = [];
  const STRUCTURAL = /^\s*(?:export\s+|import\s+|function\s+|async\s+function\s+|class\s+|interface\s+|type\s+|const\s+\w+\s*=|def\s+|fn\s+|pub\s+|#|##|###|error|Error|ERROR|FAIL|WARN|at\s+)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i < 12 || i >= lines.length - 12 || STRUCTURAL.test(line)) {
      kept.push(`${i + 1}: ${line}`);
    }
  }

  let candidate = kept.join("\n").trim();
  if (!candidate) candidate = lines.slice(0, 40).join("\n");

  const maxChars = Math.max(256, maxTokens * 3);
  if (candidate.length > maxChars) {
    const half = Math.floor(maxChars / 2);
    candidate = `${candidate.slice(0, half).trimEnd()}\n… [distilled locally] …\n${candidate.slice(-half).trimStart()}`;
  }
  const distilledTokens = estimateTokensRough(candidate);
  return {
    text: candidate,
    originalTokens,
    distilledTokens,
    ratio: originalTokens > 0 ? Math.round((originalTokens / Math.max(1, distilledTokens)) * 10) / 10 : 1,
  };
}

/**
 * Transparent 1-turn Cloud Escalation Preview for Hybrid Cascade.
 * Strictly fails closed when privacyMode === "air-gapped".
 */
function buildCloudEscalationPreview({
  privacyMode = "hybrid",
  targetModel,
  files = [],
  prompt = "",
  reason = "manual",
  inputRatePer1M = DEFAULT_OUTBOUND_COST_PER_1M_INPUT,
} = {}) {
  if (privacyMode === "air-gapped") {
    return {
      allowed: false,
      blockedReason: "airgap_escalation_blocked",
      mode: "air-gapped",
      outboundFiles: [],
      estimatedTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  const normalizedFiles = (Array.isArray(files) ? files : []).map((file) => {
    const name = typeof file === "string" ? file : String(file?.path || file?.name || "unnamed");
    const content = typeof file === "object" && typeof file?.content === "string" ? file.content : "";
    const tokens = typeof file === "object" && Number.isFinite(Number(file?.tokens))
      ? Math.max(0, Math.round(Number(file.tokens)))
      : estimateTokensRough(content);
    return { path: name, tokens };
  });

  const promptTokens = estimateTokensRough(prompt);
  const fileTokens = normalizedFiles.reduce((sum, item) => sum + item.tokens, 0);
  const estimatedTokens = promptTokens + fileTokens;
  const isTargetLocal = Boolean(
    targetModel && (isLocalTarget(targetModel) || isLocalModelUrl(targetModel.baseUrl)),
  );
  const estimatedCostUsd = isTargetLocal
    ? 0
    : Math.round(((estimatedTokens / 1_000_000) * inputRatePer1M) * 10_000) / 10_000;

  return {
    allowed: true,
    mode: privacyMode,
    reason,
    target: targetModel || null,
    isTargetLocal,
    outboundFiles: normalizedFiles,
    promptTokens,
    estimatedTokens,
    estimatedCostUsd,
  };
}

module.exports = {
  estimateTokensRough,
  distillLocalContextChunk,
  buildCloudEscalationPreview,
};
