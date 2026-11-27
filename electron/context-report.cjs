"use strict";

const REPORT_TAG = "BEICHEN_CONTEXT_REPORT";
const REPORT_PREFIX = `${REPORT_TAG} `;
const MAX_REPORT_LENGTH = 1024;
const MAX_LINE_LENGTH = 2048;
const MAX_REPORT_COUNT = 1_000_000_000;
const MAX_TARGET_TOKENS = 10_000_000;
const MIN_TARGET_TOKENS = 1024;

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
  if (data?.v !== 1 || Object.keys(data).length !== 9) return null;
  const { run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks, overBudget } = data;
  const counts = [run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks];
  if (!counts.every((value) => Number.isInteger(value) && value >= 0 && value <= MAX_REPORT_COUNT)) return null;
  if (!run || !targetTokens || targetTokens > contextWindow || estimatedAfter > estimatedBefore) return null;
  if (overBudget !== (estimatedAfter > targetTokens)) return null;
  return { v: 1, run, estimatedBefore, estimatedAfter, targetTokens, contextWindow, compactedResults, omittedThinkingBlocks, overBudget };
}

class PiStderrReader {
  buffer = "";
  discarding = false;

  consume(chunk, onReport, onDiagnostic) {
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
      if (line.trimStart().startsWith(REPORT_TAG)) {
        const report = parseContextReport(line);
        if (report) onReport(report);
      } else if (line.trim()) {
        onDiagnostic(line.trim());
      }
      offset = end + 1;
    }
  }

  finish(onDiagnostic) {
    const line = this.buffer.trim();
    if (line && !line.startsWith(REPORT_TAG) && !REPORT_TAG.startsWith(line)) onDiagnostic(line);
    this.buffer = "";
    this.discarding = false;
  }
}

module.exports = { PiStderrReader, allowsContextReports, normalizeContextPolicy, normalizeContextTarget };
