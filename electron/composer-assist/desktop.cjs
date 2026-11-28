"use strict";

// Desktop binding for composer assistance. The host supplies the native Code
// scope and timeline; this module keeps the service lazy, verifies the native
// extension marker per Pi child and fences quote preparation on Stop.

const { createComposerAssist } = require("./service.cjs");
const { registerComposerAssistIpc } = require("./ipc.cjs");

const COMPOSER_COMMAND = "beichen-composer-suggestion-format";
const MARKER_TIMEOUT = 15_000;

function cancelled() {
  return Object.assign(new Error("composer_assist_quote_cancelled"), { code: "composer_assist_quote_cancelled" });
}

function bindDesktopComposerAssist({ ipcMain, stateDir, recordForEvent, canAccess, resolveScope, readTimeline, notify = () => {},
  extensionPath, samePath }) {
  if (![recordForEvent, canAccess, resolveScope, readTimeline, extensionPath, samePath].every((value) => typeof value === "function")) {
    throw new Error("composer_assist_authority_required");
  }
  let service;
  let disposed = false;
  const getService = () => {
    if (disposed) throw Object.assign(new Error("composer_assist_unavailable"), { code: "composer_assist_unavailable" });
    return service ??= createComposerAssist({ stateDir, resolveScope, readTimeline, notify });
  };
  const markers = new WeakMap();
  const preparing = new WeakMap();
  const disposeIpc = registerComposerAssistIpc({ ipcMain, recordForEvent, canAccess, getService });

  function controllers(record) {
    let active = preparing.get(record);
    if (!active) preparing.set(record, active = new Set());
    return active;
  }

  return Object.freeze({
    command: COMPOSER_COMMAND,
    // Only the eligible foreground Code child receives this environment.
    environment(config) {
      return getService().suggestionEnvironment(config?.composerSuggestions === true);
    },
    async verified(backend) {
      const child = backend?.child;
      if (!child || typeof backend.sendCommand !== "function") return false;
      let check = markers.get(child);
      if (!check) {
        check = Promise.resolve().then(() => backend.sendCommand({ type: "get_commands" }, MARKER_TIMEOUT)).then((result) =>
          backend.child === child && Array.isArray(result?.commands) && result.commands.some(({ name, source, sourceInfo }) =>
            name === COMPOSER_COMMAND && source === "extension" && samePath(sourceInfo?.path, extensionPath())), () => false);
        markers.set(child, check);
      }
      const verified = await check;
      // A transient lookup failure is retried on the next view.
      if (!verified && markers.get(child) === check) markers.delete(child);
      return verified === true && backend.child === child;
    },
    observe(record, backend, event) {
      if (service && !disposed) void Promise.resolve(service.observe(record, backend, event)).catch(() => undefined);
    },
    invalidate(record) {
      for (const controller of preparing.get(record) ?? []) controller.abort();
      if (service && !disposed) service.invalidate(record);
    },
    async preparePrompt(record, message, quotes, assertCurrent = () => {}) {
      const controller = new AbortController();
      const active = controllers(record);
      active.add(controller);
      try {
        assertCurrent();
        const prepared = await getService().preparePrompt(record, message, quotes, { signal: controller.signal });
        assertCurrent();
        if (controller.signal.aborted) throw cancelled();
        return prepared;
      } catch (error) {
        // Prefer the host's own Stop or scope diagnostic over a bare abort.
        if (controller.signal.aborted) {
          assertCurrent();
          throw cancelled();
        }
        throw error;
      } finally { active.delete(controller); }
    },
    async dispose() {
      disposed = true;
      await disposeIpc();
    },
  });
}

module.exports = { bindDesktopComposerAssist, COMPOSER_COMMAND };
