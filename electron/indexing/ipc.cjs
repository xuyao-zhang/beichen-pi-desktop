"use strict";

const { canonicalRoot } = require("./inventory.cjs");

function registerWorkspaceIndexIpc({ ipcMain, recordForEvent, createIndex, sessionReferences = () => [], currentSession = () => undefined }) {
  let index;
  const pending = new Set();
  const bind = () => index ??= createIndex();
  const operations = {
    "indexing:status": (root) => bind().status(root),
    "indexing:refresh": (root) => bind().refresh(root),
    "indexing:search": async (root, input, record) => {
      const wantsSessions = input?.kinds === undefined || Array.isArray(input.kinds) && input.kinds.includes("session");
      const sessions = wantsSessions ? await sessionReferences(record, { root, query: typeof input?.query === "string" ? input.query.slice(0, 150) : "" }) : [];
      return bind().search(root, input, sessions);
    },
    "indexing:resolve-references": async (root, input, record) => {
      const wantsSessions = Array.isArray(input?.targets) && input.targets.some((item) => item?.kind === "session");
      const sessions = wantsSessions ? await sessionReferences(record, { root, fresh: true }) : [];
      return bind().resolveReferences(root, input, sessions);
    },
    "indexing:definitions": (root, input) => bind().definitions(root, input),
    "indexing:references": (root, input) => bind().references(root, input),
    "indexing:text": (root, input) => bind().text(root, input),
  };
  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(name, async (event, input) => {
      const action = (async () => {
        const record = recordForEvent(event);
        if (!record || record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" ||
            record.config.routeTier !== "full") throw new Error("index_scope_unavailable");
        const { cwd } = record.config;
        const sessionId = currentSession(record);
        const backend = record.backend;
        const assertScope = () => {
          if (record.closed || record.window?.isDestroyed?.() || record.config.cwd !== cwd || record.backend !== backend ||
            currentSession(record) !== sessionId || record.config.surface !== "codex" || record.config.routeTier !== "full") {
            throw new Error("index_scope_unavailable");
          }
        };
        const root = await canonicalRoot(cwd);
        assertScope();
        const result = await operation(root, input, record);
        assertScope();
        return result;
      })();
      pending.add(action);
      try {
        return await action;
      } catch (error) {
        const issue = /^index_[a-z_]{1,60}$/.test(error?.message ?? "") ? error.message : "index_unavailable";
        throw new Error(issue);
      } finally {
        pending.delete(action);
      }
    });
  }
  return async () => {
    for (const name of Object.keys(operations)) ipcMain.removeHandler(name);
    await Promise.allSettled(pending);
    await index?.close();
  };
}

module.exports = { registerWorkspaceIndexIpc };
