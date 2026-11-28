"use strict";

const { issue, exactFields, diagnostic } = require("./scope.cjs");

const PREFIX = "outside-approval:";

function registerEscalationIpc({ ipcMain, recordForEvent, canAccess, getService }) {
  if (![recordForEvent, canAccess, getService].every((value) => typeof value === "function")) throw issue("authority_required");
  let disposed = false;
  const pending = new Set();
  const operations = {
    view(service, record, input) {
      if (input !== undefined) throw issue("request_invalid");
      return service.list(record);
    },
    decide: (service, record, input) => service.decide(record, input),
    revoke: (service, record, input) => service.revoke(record, input),
    recover: (service, record, input) => service.recover(record, input),
    cancel(service, record, input) {
      const { id } = exactFields(input, ["id"]);
      if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw issue("request_invalid");
      service.cancel(record, id);
    },
  };

  for (const [name, invoke] of Object.entries(operations)) {
    ipcMain.handle(PREFIX + name, (event, input) => {
      const work = (async () => {
        try {
          const record = recordForEvent(event);
          if (disposed || !canAccess(record)) throw issue("scope_unavailable");
          const result = await invoke(getService(), record, input);
          if (disposed || !canAccess(record)) throw issue("scope_unavailable");
          return result;
        } catch (error) { throw issue(diagnostic(error).replace(/^escalation_/, "")); }
      })();
      pending.add(work);
      return work.finally(() => pending.delete(work));
    });
  }

  return Object.freeze({
    cancelRecord(record) { if (!disposed && record) getService().cancel(record); },
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const key of Object.keys(operations)) ipcMain.removeHandler(PREFIX + key);
      await getService().dispose();
      await Promise.allSettled(pending);
    },
  });
}

module.exports = { registerEscalationIpc };
