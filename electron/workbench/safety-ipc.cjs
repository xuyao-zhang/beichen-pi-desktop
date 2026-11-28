"use strict";

// Settings → Safety: the Bypass Permissions unlock and the health of the
// app's own settings file. Every rule is enforced here, in the main process;
// the renderer only shows the state and asks.

const preferences = require("./permission-preferences.cjs");

const PREFIX = "safety:";
const BYPASS_CONSENT = "bypass-permissions-risk-understood";

function issue(code) { return Object.assign(new Error(code), { code }); }

function registerSafetyIpc({ ipcMain, recordForEvent, readSettings, writeSettings, settingsHealth, windows, notify = () => {},
  projectTrust = () => undefined }) {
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

  routes["revoke-trust"] = (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || typeof input.path !== "string" ||
      input.path.length > 4096) throw issue("safety_request_invalid");
    const store = projectTrust();
    if (!store || !store.list().some((entry) => entry.path === input.path)) throw issue("safety_trust_unknown");
    store.revoke(input.path);
    notify();
    return status();
  };

  for (const [name, route] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, (event, input) => {
      try {
        recordForEvent(event);
        return route(input);
      } catch (error) {
        throw issue(/^safety_[a-z_]{1,60}$/.test(error?.code ?? "") ? error.code : "safety_unavailable");
      }
    });
  }
  return () => { for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name); };
}

module.exports = { registerSafetyIpc, BYPASS_CONSENT };
