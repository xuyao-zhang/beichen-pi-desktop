"use strict";

// Structured Mission task results. A worker ends with finish_task (validated
// here, in the worker's own extension and again by the host); the host adds
// what it observed itself: the tool-call ledger from Pi's RPC events and the
// files the task changed in its checkout, with content hashes. Downstream
// tasks receive a bounded summary of their prerequisites' results.

const { createHash } = require("node:crypto");

const TOOL = "finish_task";
const LIMITS = { summary: 2000, handoff: 2000, files: 200, checks: 50, issues: 20, label: 200, issue: 500, path: 500, note: 200, ledger: 200, command: 500 };
const STATES = new Set(["passed", "failed", "skipped"]);
const CALL_ID = /^[\w.:-]{1,128}$/;
const TOOL_NAME = /^[a-z\d][a-z\d._-]{0,63}$/i;
const UPSTREAM_BYTES = 8 * 1024;

const PARAMETERS = {
  type: "object",
  properties: {
    summary: { type: "string", minLength: 1, maxLength: LIMITS.summary, description: "What this task did and its outcome, in a few sentences." },
    changedFiles: { type: "array", maxItems: LIMITS.files, items: { type: "object", properties: {
      path: { type: "string", minLength: 1, maxLength: LIMITS.path }, note: { type: "string", maxLength: LIMITS.note },
    }, required: ["path"], additionalProperties: false } },
    checks: { type: "array", maxItems: LIMITS.checks, items: { type: "object", properties: {
      label: { type: "string", minLength: 1, maxLength: LIMITS.label },
      state: { type: "string", enum: ["passed", "failed", "skipped"] },
      toolCallId: { type: "string", maxLength: 128, description: "The id of the tool call whose output proves this check." },
    }, required: ["label", "state"], additionalProperties: false } },
    openIssues: { type: "array", maxItems: LIMITS.issues, items: { type: "string", minLength: 1, maxLength: LIMITS.issue } },
    handoff: { type: "string", maxLength: LIMITS.handoff, description: "What the next task needs to know." },
  },
  required: ["summary"],
  additionalProperties: false,
};

function clean(value, max) {
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

function relativeFile(value) {
  const text = clean(value, LIMITS.path)?.replaceAll("\\", "/");
  if (!text || text.startsWith("/") || /^[a-z]:/i.test(text) || text.split("/").includes("..")) return undefined;
  return text;
}

/** Validates a finish_task report. Throws with a message the model can act on. */
function normalizeReport(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("finish_task needs an object with a summary.");
  const summary = clean(input.summary, LIMITS.summary);
  if (!summary) throw new Error("finish_task needs a non-empty summary.");
  const list = (value, max, name) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > max) throw new Error(`finish_task ${name} must be a list of at most ${max} items.`);
    return value;
  };
  const files = new Map();
  for (const item of list(input.changedFiles, LIMITS.files, "changedFiles")) {
    const file = relativeFile(item?.path);
    if (!file) throw new Error("finish_task changedFiles entries need a project-relative path.");
    const note = clean(item.note, LIMITS.note);
    files.set(file.toLowerCase(), { path: file, ...(note ? { note } : {}) });
  }
  const checks = list(input.checks, LIMITS.checks, "checks").map((item) => {
    const label = clean(item?.label, LIMITS.label);
    if (!label || !STATES.has(item.state)) throw new Error("finish_task checks need a label and a state of passed, failed or skipped.");
    if (item.toolCallId !== undefined && (typeof item.toolCallId !== "string" || !CALL_ID.test(item.toolCallId))) {
      throw new Error("finish_task check toolCallId must be the id of one of your tool calls.");
    }
    return { label, state: item.state, ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}) };
  });
  const openIssues = list(input.openIssues, LIMITS.issues, "openIssues").map((item) => clean(item, LIMITS.issue)).filter(Boolean);
  const handoff = clean(input.handoff, LIMITS.handoff);
  return { summary, changedFiles: [...files.values()], checks, openIssues, ...(handoff ? { handoff } : {}) };
}

function digest(value) {
  return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value ?? null)).digest("hex");
}

/** One host-observed tool call. Output is kept only as a digest. */
function ledgerEntry({ id, name, args, startedAt }) {
  if (typeof id !== "string" || !CALL_ID.test(id) || typeof name !== "string" || !TOOL_NAME.test(name)) return undefined;
  const command = typeof args?.command === "string" ? args.command.slice(0, LIMITS.command) : undefined;
  const target = typeof args?.path === "string" ? args.path.slice(0, LIMITS.path) : undefined;
  return { id, name, startedAt, ...(command ? { command } : {}), ...(target ? { path: target } : {}) };
}

function settleEntry(entry, { result, isError, endedAt }) {
  const exitCode = result?.details?.exitCode;
  return { ...entry, endedAt, isError: isError === true, outputSha256: digest(result?.content ?? null),
    ...(Number.isSafeInteger(exitCode) ? { exitCode } : {}) };
}

function normalizeLedger(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(-LIMITS.ledger).filter((item) => item && typeof item.id === "string" && CALL_ID.test(item.id) &&
    typeof item.name === "string" && TOOL_NAME.test(item.name)).map((item) => ({
    id: item.id, name: item.name, isError: item.isError === true, settled: typeof item.endedAt === "number",
    ...(Number.isSafeInteger(item.exitCode) ? { exitCode: item.exitCode } : {}),
    ...(typeof item.outputSha256 === "string" && /^[a-f\d]{64}$/.test(item.outputSha256) ? { outputSha256: item.outputSha256 } : {}),
    ...(typeof item.command === "string" ? { command: item.command.slice(0, LIMITS.command) } : {}),
    ...(typeof item.path === "string" ? { path: item.path.slice(0, LIMITS.path) } : {}),
    ...(Number.isFinite(item.startedAt) && Number.isFinite(item.endedAt) ? { durationMs: Math.max(0, item.endedAt - item.startedAt) } : {}),
  }));
}

/**
 * Binds each reported check to the host's own record of the cited tool call.
 * A check counts as verified only when that call exists, finished without an
 * error and (when it reports one) exited with 0. Everything else is "claimed".
 */
function bindChecks(checks, ledger) {
  const calls = new Map(ledger.map((entry) => [entry.id, entry]));
  return checks.map((check) => {
    const call = check.toolCallId ? calls.get(check.toolCallId) : undefined;
    if (!call || !call.settled) return { ...check, evidence: "claimed", ...(check.toolCallId ? { reason: "unknown-tool-call" } : {}) };
    const succeeded = !call.isError && (call.exitCode === undefined || call.exitCode === 0);
    if (check.state === "passed" && !succeeded) return { ...check, evidence: "contradicted", tool: call.name, ...(call.exitCode !== undefined ? { exitCode: call.exitCode } : {}) };
    return { ...check, evidence: "bound", tool: call.name, ...(call.exitCode !== undefined ? { exitCode: call.exitCode } : {}),
      ...(call.outputSha256 ? { outputSha256: call.outputSha256 } : {}) };
  });
}

/** The prompt block a dependent task starts with: bounded summaries of its prerequisites. */
function upstreamBlock(prerequisites) {
  const parts = [];
  for (const item of prerequisites) {
    const report = item.result?.report;
    const changes = item.result?.changes ?? [];
    const lines = [`## ${item.key} · ${item.title} (${item.state})`];
    if (report) {
      lines.push(report.summary);
      if (report.handoff) lines.push("Handoff: " + report.handoff);
      if (report.openIssues?.length) lines.push("Open issues:", ...report.openIssues.slice(0, 8).map((issue) => "- " + issue));
      const checks = item.result?.checks ?? report.checks ?? [];
      if (checks.length) lines.push("Checks:", ...checks.slice(0, 12).map((check) =>
        `- ${check.state}${check.evidence && check.evidence !== "bound" ? " (" + check.evidence + ")" : ""}: ${check.label}${check.toolCallId ? " [" + check.toolCallId + "]" : ""}`));
    } else {
      lines.push("No structured result was reported.");
    }
    if (changes.length) lines.push(`Files changed (${changes.length}):`, ...changes.slice(0, 20).map((change) => `- ${change.status} ${change.path}`));
    parts.push(lines.join("\n"));
  }
  if (!parts.length) return "";
  let text = "Upstream results (recorded by the host from the tasks this one depends on)\n\n" + parts.join("\n\n");
  if (Buffer.byteLength(text, "utf8") > UPSTREAM_BYTES) text = Buffer.from(text, "utf8").subarray(0, UPSTREAM_BYTES).toString("utf8").replace(/�$/, "") + "\n…";
  return text + "\n\n---\n\n";
}

module.exports = { TOOL, PARAMETERS, LIMITS, normalizeReport, ledgerEntry, settleEntry, normalizeLedger, bindChecks, upstreamBlock, digest };
