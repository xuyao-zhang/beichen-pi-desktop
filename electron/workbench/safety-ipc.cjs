"use strict";

// Settings → Safety: the Bypass Permissions unlock and the health of the
// app's own settings file. Every rule is enforced here, in the main process;
// the renderer only shows the state and asks.

const preferences = require("./permission-preferences.cjs");

const { normalizeRules, readRules } = require("./permission-rules.cjs");
const PREFIX = "safety:";
const BYPASS_CONSENT = "bypass-permissions-risk-understood";

function issue(code) { return Object.assign(new Error(code), { code }); }

function registerSafetyIpc({ ipcMain, recordForEvent, readSettings, writeSettings, settingsHealth, windows, notify = () => {},
  projectTrust = () => undefined, sandboxTools, onPermissionRules = () => {} }) {
  if (!ipcMain || ![recordForEvent, readSettings, writeSettings, settingsHealth, windows].every((value) => typeof value === "function")) {
    throw issue("safety_authority_required");
  }

  function status() {
    const settings = readSettings();
    const health = settingsHealth();
    return {
      bypassUnlocked: preferences.bypassUnlocked(settings),
      bypassInUse: [...windows()].some((record) => !record.closed && record.config?.permissionMode === "bypass"),
      settings: health ? { state: "recovered", recovered: health.recovered, reason: health.reason, at: health.at,
        ...(health.preserved ? { preserved: health.preserved } : {}) } : { state: "ok" },
      // Folders with a saved workspace-trust decision.
      trust: (() => { try { return projectTrust()?.list().slice(0, 100) ?? []; } catch { return []; } })(),
      // r3-safety: the person's allow/ask/deny permission rules (electron/workbench/permission-rules.cjs).
      permissionRules: readRules(settings?.permissionRules),
    };
  }

  const routes = {
    status(input) {
      if (input !== undefined) throw issue("safety_request_invalid");
      return status();
    },
    "set-bypass"(input) {
      if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.unlocked !== "boolean" ||
        Object.keys(input).some((key) => key !== "unlocked" && key !== "consent")) throw issue("safety_request_invalid");
      if (input.unlocked && input.consent !== BYPASS_CONSENT) throw issue("safety_bypass_consent_required");
      if (!input.unlocked && input.consent !== undefined) throw issue("safety_request_invalid");
      // Locking never changes a running window behind its back: leave Bypass there first.
      if (!input.unlocked && status().bypassInUse) throw issue("safety_bypass_in_use");
      writeSettings((current) => preferences.setBypassUnlocked(current, input.unlocked));
      notify();
      return status();
    },
  };

  // r3-safety: rules apply to every folder, in every mode, from each running Pi's next tool call.
  routes["set-permission-rules"] = (input) => {
    let rules;
    try { rules = normalizeRules(input); } catch (error) {
      throw issue(error?.code === "permission_rule_invalid" ? "safety_permission_rule_invalid" : "safety_request_invalid");
    }
    writeSettings((current) => ({ ...(current ?? {}), permissionRules: rules }));
    try { onPermissionRules(rules); } catch { /* Each Pi reads the stored rules again when it starts. */ }
    notify();
    return status();
  };

  routes["revoke-trust"] = (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || typeof input.path !== "string" ||
      input.path.length > 4096) throw issue("safety_request_invalid");
    const store = projectTrust();
    if (!store || !store.list().some((entry) => entry.path === input.path)) throw issue("safety_trust_unknown");
    store.revoke(input.path);
    notify();
    return status();
  };

  // r3-safety: Settings → Safety → Sandbox tools and environment (electron/sandbox/toolchain-access.cjs).
  // Allowing a folder is the user's consent to put it on the sandbox Path and, when AppContainers cannot
  // read it, to grant read and execute to Beichen's toolchain capability.
  if (typeof sandboxTools === "function") {
    const tools = () => {
      const service = sandboxTools();
      if (!service) throw issue("safety_sandbox_unavailable");
      return service;
    };
    const folderInput = (input) => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
        typeof input.directory !== "string" || !input.directory || input.directory.length > 400) throw issue("safety_request_invalid");
      return input.directory;
    };
    const sandboxIssue = (error) => {
      const code = String(error?.code ?? "");
      return issue(/^sandbox_toolchain_[a-z_]{1,40}$/.test(code) ? "safety_" + code.slice("sandbox_".length) : "safety_sandbox_unavailable");
    };
    const withOutcome = async (operation) => {
      try {
        const outcome = await operation();
        notify();
        return { ...(await tools().status()), outcome: { ok: true, ...outcome } };
      } catch (error) {
        // An administrator must grant a folder the user cannot change; the exact command is shown, never run.
        if (error?.code === "sandbox_toolchain_needs_administrator" && typeof error.command === "string") {
          return { ...(await tools().status()), outcome: { ok: false, code: "safety_toolchain_needs_administrator", command: error.command } };
        }
        throw sandboxIssue(error);
      }
    };
    routes["sandbox-tools"] = async (input) => {
      if (input !== undefined) throw issue("safety_request_invalid");
      try { return await tools().status(); } catch (error) { throw sandboxIssue(error); }
    };
    routes["allow-toolchain"] = (input) => { const directory = folderInput(input); return withOutcome(() => tools().allow(directory)); };
    routes["recheck-toolchain"] = (input) => { const directory = folderInput(input); return withOutcome(() => tools().recheck(directory)); };
    routes["revoke-toolchain"] = (input) => { const directory = folderInput(input); return withOutcome(() => tools().revoke(directory)); };
    routes["set-sandbox-environment"] = (input) => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
        !["core", "none", "all"].includes(input.inherit)) throw issue("safety_request_invalid");
      return withOutcome(async () => { tools().setInherit(input.inherit); return { inherit: input.inherit }; });
    };
  }

  for (const [name, route] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, async (event, input) => {
      try {
        recordForEvent(event);
        return await route(input);
      } catch (error) {
        throw issue(/^safety_[a-z_]{1,60}$/.test(error?.code ?? "") ? error.code : "safety_unavailable");
      }
    });
  }
  return () => { for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name); };
}

module.exports = { registerSafetyIpc, BYPASS_CONSENT };
