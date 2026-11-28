"use strict";

// delegate_task: the main Agent hands a scoped, read-only sub-task to a fresh
// worker (no conversation history) through the trusted host. Each delegation
// is a one-task Mission in its own managed checkout, visible in Mission
// Control; its approvals use the Mission inbox, and only a bounded structured
// result returns to the parent's context. Stop and tool aborts cancel it.

const fs = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { startDelegateEndpoint } = require("./delegate-endpoint.cjs");

const TOOL = "delegate_task";
const ROLES = { research: "reviewer", reviewer: "reviewer" };
const TERMINAL = new Set(["completed", "failed", "cancelled", "blocked", "interrupted"]);
const PREFIX = {
  research: "Research request from the main session. Investigate the checkout and report findings with file references. Do not change files.",
  reviewer: "Review request from the main session. Report concrete findings with file references. Do not change files.",
};

function issue(code) {
  return Object.assign(new Error(code), { code });
}

function clean(value, max) {
  return typeof value === "string" && !value.includes("\0") && value.trim() && value.trim().length <= max ? value.trim() : undefined;
}

function delegationRequest(input) {
  const keys = input && typeof input === "object" && !Array.isArray(input) ? Object.keys(input) : [];
  if (!keys.length || keys.some((key) => !["role", "title", "instructions"].includes(key)) || !Object.hasOwn(ROLES, input.role)) throw issue("delegation_invalid");
  const title = clean(input.title, 120);
  const instructions = clean(input.instructions, 8_000);
  if (!title || !instructions || instructions.startsWith("/")) throw issue("delegation_invalid");
  return { role: input.role, title, instructions };
}

const cut = (text, max) => text.length > max ? text.slice(0, max - 1) + "…" : text;

/** Only a bounded projection of the child's structured result reaches the parent. */
function boundedResult(result) {
  const report = result?.report;
  return {
    ...(report ? { summary: cut(report.summary, 2_000) } : {}),
    ...(report?.handoff ? { handoff: cut(report.handoff, 1_000) } : {}),
    openIssues: (report?.openIssues ?? []).slice(0, 8).map((item) => cut(item, 300)),
    checks: (result?.checks ?? []).slice(0, 12).map(({ label, state, evidence }) => ({ label: cut(label, 200), state, evidence })),
    toolCalls: result?.ledger?.length ?? 0,
  };
}

/** Merges optional backend bindings (environment, tools, extensions, cancelCurrent, close). */
function composeBindings(...bindings) {
  const parts = bindings.filter(Boolean);
  if (!parts.length) return undefined;
  return {
    environment: Object.assign({}, ...parts.map((part) => part.environment ?? {})),
    tools: parts.flatMap((part) => part.tools ?? []),
    extensions: parts.flatMap((part) => part.extensions ?? []),
    cancelCurrent() { for (const part of parts) part.cancelCurrent?.(); },
    close() { for (const part of parts) part.close?.(); },
  };
}

/**
 * missions(): the Mission service; scopeOf(record, backend): the backend's
 * actual { sessionId, cwd }; isStopping(record): true from Stop request on.
 */
function createDelegation({ extensionPath, missions, scopeOf, isStopping = () => false, pollMs = 250 }) {
  async function delegate(record, input, signal) {
    const { role, title, instructions } = delegationRequest(input);
    const service = missions();
    const plan = await service.create(record, { title: "Delegated · " + title, tasks: [
      { key: "delegate", title, role: ROLES[role], text: PREFIX[role] + "\n\n" + instructions, workspaceKey: "delegate" },
    ] });
    // The parent's Stop or tool abort cancels the child and its process tree.
    const cancel = () => { void service.cancel(record, plan.id).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      await service.start(record, plan.id);
      for (;;) {
        signal.throwIfAborted();
        const current = (await service.list(record)).find((item) => item.id === plan.id);
        const task = current?.tasks[0]?.task;
        if (task && TERMINAL.has(task.state)) {
          return { missionId: plan.id, taskId: task.id, role, title, state: task.state, ...(task.reason ? { reason: task.reason } : {}), ...boundedResult(task.result) };
        }
        await delay(pollMs, undefined, { signal });
      }
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  function bindBackend(record, backend) {
    if (!extensionPath) return undefined;
    const endpoint = startDelegateEndpoint({
      async authorize({ sessionId, cwd }) {
        if (record.backend !== backend || isStopping(record)) throw issue("delegation_scope_unavailable");
        const scope = await scopeOf(record, backend);
        const [actual, expected] = await Promise.all([fs.realpath(cwd).catch(() => undefined), fs.realpath(scope?.cwd ?? "").catch(() => undefined)]);
        if (record.backend !== backend || isStopping(record) || scope?.sessionId !== sessionId || !actual || !expected || pathKey(actual) !== pathKey(expected)) {
          throw issue("delegation_scope_unavailable");
        }
        return record;
      },
      run: (actor, input, { signal }) => delegate(actor, input, signal),
    });
    void endpoint.ready.catch(() => endpoint.close());
    return { environment: endpoint.environment, tools: [TOOL], extensions: [extensionPath], ready: endpoint.ready,
      cancelCurrent() { endpoint.cancelCurrent(); }, close() { endpoint.close(); } };
  }

  return { bindBackend, delegate };
}

module.exports = { createDelegation, composeBindings, delegationRequest, boundedResult, DELEGATE_TOOL: TOOL };
