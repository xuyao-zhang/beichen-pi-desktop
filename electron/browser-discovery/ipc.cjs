"use strict";

const { capture, isCurrent } = require("../workbench-control-authority.cjs");

const CHANNEL = "browser-discovery:list";

function registerDevServerDiscoveryIpc({ ipcMain, recordForEvent, scopeForRecord, scopeGenerationForRecord, service }) {
  if (![recordForEvent, scopeForRecord, scopeGenerationForRecord, service?.discover].every((value) => typeof value === "function")) {
    throw new Error("dev_discovery_unavailable");
  }
  const requests = new Map();
  let closing = false;

  function revoke(record) { requests.get(record)?.abort(); }

  ipcMain.handle(CHANNEL, async (event, input) => {
    if (input !== undefined || closing) throw new Error("dev_discovery_scope_unavailable");
    const record = recordForEvent(event);
    const binding = await capture(record, scopeForRecord, scopeGenerationForRecord);
    if (closing) throw new Error("dev_discovery_scope_unavailable");
    revoke(record);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    requests.set(record, controller);
    record.window.once("closed", cancel);
    const scopeCurrent = async () => !closing && !controller.signal.aborted &&
      requests.get(record) === controller && await isCurrent(binding, scopeForRecord, scopeGenerationForRecord) && !controller.signal.aborted;
    try {
      const result = await service.discover(binding.scope, { signal: controller.signal, scopeCurrent });
      if (!await scopeCurrent()) throw new Error("dev_discovery_scope_unavailable");
      return result;
    } finally {
      record.window.removeListener("closed", cancel);
      if (requests.get(record) === controller) requests.delete(record);
    }
  });

  return { revoke, dispose() {
    if (closing) return;
    closing = true;
    ipcMain.removeHandler(CHANNEL);
    for (const controller of requests.values()) controller.abort();
  } };
}

module.exports = { registerDevServerDiscoveryIpc };
