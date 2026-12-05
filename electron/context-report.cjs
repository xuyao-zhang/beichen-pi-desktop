"use strict";

const REPORT_TAG = "BEICHEN_CONTEXT_REPORT";
const REPORT_PREFIX = `${REPORT_TAG} `;
const MAX_REPORT_LENGTH = 2048;
const MAX_LINE_LENGTH = 4096;
const MAX_REPORT_COUNT = 1_000_000_000;
const MAX_TARGET_TOKENS = 10_000_000;
const MIN_TARGET_TOKENS = 1024;
const PREFIX_BROKEN_VALUES = new Set(["none", "system", "tools", "history", "compaction"]);

function normalizeContextPolicy(value) {
  return value === "on" || value === "off" ? value : "auto";
}

function normalizeContextTarget(value) {
  return Number.isInteger(value) && value >= MIN_TARGET_TOKENS && value <= MAX_TARGET_TOKENS ? value : 0;
}

function allowsContextReports(config) {
  return config.surface === "codex" && config.routeTier === "full" && normalizeContextPolicy(config.contextPolicy) !== "off";
}

function parseContextReport(line) {
  if (!line.startsWith(REPORT_PREFIX) || line.length > MAX_REPORT_LENGTH) return null;
  let data;
  try {
    data = JSON.parse(line.slice(REPORT_PREFIX.length));
  } catch {
    return null;
  }
  const version = data?.v;
  if (version !== 1 && version !== 2) return null;
  const expectedKeys = version === 1 ? 9 : 16;
  if (Object.keys(data).length !== expectedKeys) return null;

  const { run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks, overBudget } = data;
  const counts = [run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks];
  if (!counts.every((value) => Number.isInteger(value) && value >= 0 && value <= MAX_REPORT_COUNT)) return null;
  if (!run || !targetTokens || targetTokens > contextWindow || estimatedAfter > estimatedBefore) return null;
  if (overBudget !== (estimatedAfter > targetTokens)) return null;

  if (version === 1) {
    return { v: 1, run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks, overBudget };
  }

  const { zone0Tokens, zone1Tokens, zone2Tokens, prefixStableTokens, prefixStabilityPct, prefixBrokenAt, uncachedDeltaTokens } = data;
  const v2Counts = [zone0Tokens, zone1Tokens, zone2Tokens, prefixStableTokens, uncachedDeltaTokens];
  if (!v2Counts.every((value) => Number.isInteger(value) && value >= 0 && value <= MAX_REPORT_COUNT)) return null;
  if (!Number.isInteger(prefixStabilityPct) || prefixStabilityPct < 0 || prefixStabilityPct > 100) return null;
  if (typeof prefixBrokenAt !== "string" || !PREFIX_BROKEN_VALUES.has(prefixBrokenAt)) return null;

  return {
    v: 2,
    run,
    estimatedBefore,
    estimatedAfter,
    targetTokens,
    contextWindow,
    compactedResults,
    omittedThinkingBlocks,
    overBudget,
    zone0Tokens,
    zone1Tokens,
    zone2Tokens,
    prefixStableTokens,
    prefixStabilityPct,
    prefixBrokenAt,
    uncachedDeltaTokens,
  };
}

class PiStderrReader {
  buffer = "";
  discarding = false;

  consume(chunk, onReport, onDiagnostic, onLine) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf("\n", offset);
      const end = newline === -1 ? chunk.length : newline;
      if (!this.discarding) {
        if (this.buffer.length + end - offset > MAX_LINE_LENGTH) {
          this.buffer = "";
          this.discarding = true;
        } else {
          this.buffer += chunk.slice(offset, end);
        }
      }
      if (newline === -1) break;
      const line = this.buffer.replace(/\r$/, "");
      this.buffer = "";
      this.discarding = false;
      if (line.trim()) onLine?.(line);
      if (line.trimStart().startsWith(REPORT_TAG)) {
        const report = parseContextReport(line);
        if (report) onReport(report);
      } else if (line.trim()) {
        onDiagnostic(line.trim());
      }
      offset = end + 1;
    }
  }

  finish(onDiagnostic, onLine) {
    const line = this.buffer.trim();
    if (line) onLine?.(line);
    if (line && !line.startsWith(REPORT_TAG) && !REPORT_TAG.startsWith(line)) onDiagnostic(line);
    this.buffer = "";
    this.discarding = false;
  }
}

module.exports = { PiStderrReader, parseContextReport, allowsContextReports, normalizeContextPolicy, normalizeContextTarget };
