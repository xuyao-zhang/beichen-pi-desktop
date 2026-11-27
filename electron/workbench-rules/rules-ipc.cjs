"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");
const { workspaceToolsEnabled } = require("../workbench/workspace-bridge.cjs");
const { createRulesService, MAX_CONTEXT_BYTES } = require("./rules-service.cjs");
const { createHookRuntime } = require("./hook-runtime.cjs");
const { createRuleSessionStore } = require("./rule-session.cjs");

const PREFIX = "workbench:rules-";

function inputObject(input, allowed) {
  if (input === undefined && !allowed.length) return {};
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((field) => !allowed.includes(field))) {
    throw new Error("Invalid Workbench rules request");
  }
  return input;
}

function open(record) {
  return record && !record.closed && !record.window?.isDestroyed?.() && workspaceToolsEnabled(record.config || {});
}

function registerRulesIpc({ ipcMain, recordForEvent, scopeForRecord, runMutation, getOptions }) {
  if (![recordForEvent, scopeForRecord, runMutation, getOptions].every((value) => typeof value === "function")) {
    throw new Error("Rules IPC requires authenticated Workbench session, mutex and state controllers");
  }
  let services;
  let disposed = false;
  function runtime() {
    if (!services) {
      const options = getOptions();
      services = {
        rules: createRulesService(options), hooks: createHookRuntime(options), sessions: createRuleSessionStore(options.stateDir),
      };
    }
    return services;
  }

  const routes = {
    inspect: { fields: [], async run(scope) {
      const { rules, sessions } = runtime();
      const state = sessions.current(scope);
      const preview = await rules.discover({ cwd: scope.cwd, targetPaths: state.targets, tolerateUnsafeTargets: true,
        maxContextBytes: scope.maxContextBytes ?? state.lastRun?.maxContextBytes ?? MAX_CONTEXT_BYTES });
      return { ...preview, savedTargets: state.targets, lastRun: state.lastRun, matchesLastRun: preview.digest === state.lastRun?.digest };
    } },
    targets: { fields: ["targetPaths"], mutates: true, async run(scope, input, current) {
      if (!Array.isArray(input.targetPaths)) throw new Error("Choose project-relative paths first");
      const { rules, sessions } = runtime();
      const result = await rules.discover({ cwd: scope.cwd, targetPaths: input.targetPaths,
        maxContextBytes: scope.maxContextBytes ?? sessions.current(scope).lastRun?.maxContextBytes ?? MAX_CONTEXT_BYTES });
      await current();
      sessions.setTargets(scope, result.targets);
      return result;
    } },
    "global-import": { fields: ["standard", "label", "content", "expectedSha", "enabled"], mutates: true,
      run: (_scope, input) => runtime().rules.importGlobalRule(input) },
    "global-enable": { fields: ["id", "enabled"], mutates: true, run: (_scope, input) => runtime().rules.setGlobalRuleEnabled(input) },
    hooks: { fields: [], run: (scope) => runtime().hooks.inspect(scope) },
    "hook-save": { fields: ["id", "expectedRevision", "event", "label", "script", "tool", "position", "content"], mutates: true,
      run: (scope, input) => runtime().hooks.saveDraft(scope, input) },
    "hook-enable": { fields: ["id", "expectedRevision", "enabled"], mutates: true,
      run: (scope, input) => runtime().hooks.enable(scope, input) },
  };

  for (const [name, route] of Object.entries(routes)) {
    ipcMain.handle(`${PREFIX}${name}`, async (event, request) => {
      const record = recordForEvent(event);
      if (!open(record) || disposed) throw new Error("Rules require the current Code workbench session");
      const input = inputObject(request, route.fields);
      const cwd = record.config.cwd;
      const bound = await scopeForRecord(record);
      const current = async () => {
        if (disposed || !open(record) || !pathsEqual(cwd, record.config.cwd)) throw new Error("The current rules project changed");
        const selected = await scopeForRecord(record);
        if (disposed || !open(record) || !bound.sessionId || selected.sessionId !== bound.sessionId ||
          !pathsEqual(cwd, bound.cwd) || !pathsEqual(cwd, selected.cwd)) throw new Error("The current rules session changed");
        return selected;
      };
      const execute = async () => {
        const scope = await current();
        const result = await route.run(scope, input, current);
        if (!route.mutates) await current();
        return result;
      };
      return route.mutates ? runMutation(record, execute) : execute();
    });
  }

  return Object.freeze({
    cancelHooks(scope) { if (!disposed) return runtime().hooks.cancel(scope); },
    dispose() {
      disposed = true;
      for (const name of Object.keys(routes)) ipcMain.removeHandler(`${PREFIX}${name}`);
    },
  });
}

module.exports = { registerRulesIpc };
