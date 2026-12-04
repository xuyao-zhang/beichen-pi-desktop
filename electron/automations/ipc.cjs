"use strict";

const { canonicalProjectRoot } = require("./git.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");

function registerAutomationIpc({ ipcMain, recordForEvent, createService, isShuttingDown = () => false }) {
  const handlers = {
    "automation:list": (service, root) => service.list(root),
    "automation:create": (service, root, input) => service.create(root, input),
    "automation:update": (service, root, input) => service.update(root, input),
    "automation:enable": (service, root, input) => service.setEnabled(root, input),
    "automation:run": (service, root, input) => service.run(root, input),
    "automation:cancel": (service, root, input) => service.cancel(root, input),
    "automation:webhook-rotate": (service, root, input) => service.rotateWebhook(root, input),
    "automation:review": (service, root, input) => service.review(root, input),
    // r3-missions: an approved Inbox item's diff reaches the project through the integration service.
    "automation:merge": (service, root, input, record) => service.merge(root, input, record),
    // P1-8: Inbox Re-plan & Escalate to interactive Code session.
    "automation:replan": (service, root, input) => service.replan(root, input),
    "automation:escalate": (service, root, input) => service.escalate(root, input),
  };
  let service;
  const pending = new Set();
  const runtime = () => service ??= createService();
  for (const [channel, method] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, input) => {
      const operation = (async () => {
        const record = recordForEvent(event);
        const current = () => !isShuttingDown() && record && !record.closed && !record.window?.isDestroyed?.() &&
          record.config?.surface === "codex" && record.config.routeTier === "full";
        if (!current()) throw new Error("automation_scope_unavailable");
        const cwd = record.config.cwd;
        const root = await canonicalProjectRoot(cwd);
        if (!current() || !pathsEqual(cwd, record.config.cwd)) throw new Error("automation_scope_unavailable");
        return method(runtime(), root, input, record);
      })();
      pending.add(operation);
      try {
        return await operation;
      } catch (error) {
        const issue = typeof error?.message === "string" && /^[a-z][a-z_]{1,63}$/.test(error.message)
          ? error.message : "automation_unavailable";
        throw new Error(issue);
      } finally {
        pending.delete(operation);
      }
    });
  }
  return {
    start() { runtime().start(); },
    readWorktreeLease(workspaceId) { return service?.store.usesWorktree(workspaceId); },
    async dispose() {
      for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
      await Promise.allSettled(pending);
      await service?.close();
    },
  };
}

module.exports = { registerAutomationIpc };
