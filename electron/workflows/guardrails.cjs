"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { inspectWorkspacePath } = require("../workspace/workspace-paths.cjs");

// GUARDRAILS.md is the project's repeated-failure policy. A reviewed
// workflow snapshots the parsed policy and its source hash, so editing the
// file affects new drafts and never a running or reviewed attempt.
const FILE = "GUARDRAILS.md";
const MAX_BYTES = 64 * 1024;
const LADDER = ["off", "minimal", "low", "medium", "high", "xhigh"];
const DEFAULT_POLICY = Object.freeze({ pauseAfter: 2, escalate: true, maxReasoning: "high" });
const KEYS = new Map([
  ["pause-after", "pauseAfter"], ["repeat-threshold", "pauseAfter"], ["暂停阈值", "pauseAfter"], ["重复阈值", "pauseAfter"],
  ["escalate-reasoning", "escalate"], ["升级推理", "escalate"],
  ["max-reasoning", "maxReasoning"], ["推理上限", "maxReasoning"],
]);
const YES = /^(?:true|yes|on|1|是|开启|允许)$/i;
const NO = /^(?:false|no|off|0|否|关闭|禁止)$/i;

function parseGuardrails(text) {
  const policy = { ...DEFAULT_POLICY };
  const notes = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(?:[-*]\s*)?([a-z-]+|[一-鿿]{2,6})\s*[:：]\s*(\S+)\s*$/i.exec(raw);
    const key = match && KEYS.get(match[1].toLowerCase());
    if (!key) continue;
    const value = match[2].replace(/[`*]/g, "");
    if (key === "pauseAfter") {
      const count = Number(value);
      if (Number.isSafeInteger(count) && count >= 2 && count <= 10) policy.pauseAfter = count;
      else notes.push("pause-after");
    } else if (key === "escalate") {
      if (YES.test(value)) policy.escalate = true;
      else if (NO.test(value)) policy.escalate = false;
      else notes.push("escalate-reasoning");
    } else if (LADDER.includes(value.toLowerCase()) && value.toLowerCase() !== "off") {
      policy.maxReasoning = value.toLowerCase();
    } else {
      notes.push("max-reasoning");
    }
  }
  return { ...policy, ...(notes.length ? { ignored: [...new Set(notes)] } : {}) };
}

async function readGuardrails(root) {
  let location;
  try { location = await inspectWorkspacePath(root, FILE); }
  catch { return { ...DEFAULT_POLICY, source: null, unreadable: true }; }
  if (!location.info) return { ...DEFAULT_POLICY, source: null };
  if (location.info.nlink > 1 || location.info.size > MAX_BYTES) return { ...DEFAULT_POLICY, source: null, unreadable: true };
  const bytes = await fs.readFile(location.absolute);
  if (bytes.length > MAX_BYTES) return { ...DEFAULT_POLICY, source: null, unreadable: true };
  const text = bytes.toString("utf8");
  return { ...parseGuardrails(text), source: FILE, contentHash: crypto.createHash("sha256").update(bytes).digest("hex") };
}

function policyOf(workflow) {
  const value = workflow?.guardrails;
  return value && Number.isSafeInteger(value.pauseAfter) ? value : { ...DEFAULT_POLICY, source: null };
}

function levelAllowed(model, level) {
  if (!model) return false;
  if (level !== "off" && model.reasoning === false) return false;
  return model.thinkingLevelMap?.[level] !== null;
}

// The next available reasoning level above the current one, bounded by the
// reviewed policy and by what the configured model actually supports.
function nextReasoning(current, policy, model) {
  const ceiling = LADDER.indexOf(policy.maxReasoning ?? DEFAULT_POLICY.maxReasoning);
  const start = LADDER.indexOf(current);
  if (start < 0) return undefined;
  for (let index = start + 1; index <= ceiling && index < LADDER.length; index++) {
    if (index > 0 && levelAllowed(model, LADDER[index])) return LADDER[index];
  }
  return undefined;
}

module.exports = { readGuardrails, parseGuardrails, policyOf, nextReasoning, DEFAULT_POLICY, LADDER, GUARDRAILS_FILE: FILE };
