"use strict";

const { authorizedRoot } = require("./runtime.cjs");
const { commandIntent } = require("./compiler.cjs");

function registerWorkflowIpc({ ipcMain, recordForEvent, createService }) {
  let service;
  let closed = false;
  const pending = new Set();
  const runtime = () => {
    if (closed) throw new Error("workflow_scope_unavailable");
    return service ??= createService();
  };
  const handlers = {
    "workflow:capabilities": (record) => runtime().capabilities(record),
    "workflow:list": (record) => runtime().list(record),
    "workflow:details": (record, data) => runtime().details(record, data?.id),
    "workflow:create": (record, data) => runtime().create(record, data),
    "workflow:planner-create": (record, data) => runtime().createPlanner(record, data),
    "workflow:planner-artifacts": (record, data) => runtime().plannerArtifacts(record, data?.id),
    "workflow:planner-adopt": (record, data) => runtime().adoptPlan(record, data?.id, data),
    // r3-missions: Planner review (comments) and Request revision.
    "workflow:planner-review": (record, data) => runtime().plannerReview(record, data?.id, data),
    "workflow:planner-comment": (record, data) => runtime().plannerComment(record, data?.id, data?.comment),
    "workflow:planner-resolve": (record, data) => runtime().plannerResolveComment(record, data?.id, data?.resolution),
    "workflow:planner-revise": (record, data) => runtime().requestRevision(record, data?.id, data),
    "workflow:verification-artifacts": (record, data) => runtime().verificationArtifacts(record, data?.id, data?.taskKey),
    "workflow:link-verification": (record, data) => runtime().linkVerification(record, data?.id, data),
    "workflow:approve": (record, data) => runtime().approve(record, data?.id, data),
    "workflow:start": (record, data) => runtime().start(record, data?.id, data),
    "workflow:resume": (record, data) => runtime().start(record, data?.id, data, "resume"),
    "workflow:retry": (record, data) => runtime().start(record, data?.id, data, "retry"),
    "workflow:resolve-guardrail": (record, data) => runtime().resolveGuardrail(record, data?.id, data),
    "workflow:cancel": (record, data) => runtime().cancel(record, data?.id),
    "workflow:approvals": (record, data) => runtime().approvals(record, data?.id),
    "workflow:approval-reply": (record, data) => runtime().reply(record, data?.id, data),
    "workflow:integration-prepare": (record, data) => runtime().prepareIntegration(record, data?.id),
    "workflow:integration-apply": (record, data) => runtime().applyIntegration(record, data?.id, data),
    "workflow:integration-discard": (record, data) => runtime().discardIntegration(record, data?.id, data),
    "workflow:command": async (record, data) => {
      await authorizedRoot(record);
      return commandIntent(data?.text);
    },
  };
  for (const [name, request] of Object.entries(handlers)) {
    ipcMain.handle(name, async (event, input) => {
      const operation = Promise.resolve().then(() => {
        const record = recordForEvent(event);
        if (!record || record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" ||
            record.config.routeTier !== "full") throw new Error("workflow_scope_unavailable");
        return request(record, input);
      });
      pending.add(operation);
      try { return await operation; }
      catch (error) {
        const code = /^workflow_[a-z_]+$/.test(error?.message ?? "") ? error.message : "workflow_unavailable";
        throw new Error(code);
      } finally {
        pending.delete(operation);
      }
    });
  }
  const dispose = async () => {
    closed = true;
    for (const name of Object.keys(handlers)) ipcMain.removeHandler(name);
    await Promise.allSettled(pending);
    await service?.close();
  };
  // Trusted main-process callers (Git publication CI repair) share the same lazily opened service.
  return Object.assign(dispose, { service: runtime });
}

module.exports = { registerWorkflowIpc };
