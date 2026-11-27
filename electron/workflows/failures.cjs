"use strict";

const { hashValue } = require("./compiler.cjs");

const SPECIFIC_REASONS = new Set(["model-unavailable", "timeout", "no-final-response", "pi-exited", "termination-unconfirmed"]);
const SIGNATURE_VERSION = 1;

function observedFailure(workflow, step) {
  const task = step.task;
  if (!task || (task.state !== "failed" && task.state !== "interrupted")) return undefined;
  const safe = typeof task.reason === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(task.reason) ? task.reason : undefined;
  const exitCode = Number.isInteger(task.result?.exitCode) && task.result.exitCode !== 0 ? task.result.exitCode : undefined;
  const signal = typeof task.result?.signal === "string" && /^SIG[A-Z0-9]+$/.test(task.result.signal) ? task.result.signal : undefined;
  // Generic failures without a stable native reason or an actual process
  // receipt are evidence of failure alone, not a matching signature.
  if (exitCode === undefined && signal === undefined && !SPECIFIC_REASONS.has(safe)) return undefined;
  const evidence = { state: task.state, reason: safe, exitCode, signal };
  const signature = hashValue([SIGNATURE_VERSION, workflow.contentHash, step.key, evidence]);
  return { taskKey: step.key, taskId: task.id, signature, evidence };
}

function failureReceipts(workflow, plan) {
  return (plan?.tasks ?? []).map((step) => observedFailure(workflow, step)).filter(Boolean);
}

module.exports = { failureReceipts, observedFailure };
