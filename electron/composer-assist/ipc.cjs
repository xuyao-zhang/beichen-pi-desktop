"use strict";

const { issue, diagnostic } = require("./authority.cjs");

const PREFIX = "composer-assist:";

function registerComposerAssistIpc({ ipcMain, recordForEvent, canAccess, getService }) {
  if (![recordForEvent, canAccess, getService].every((value) => typeof value === "function")) throw issue("authority_required");
  let disposed = false;
  const active = new Set();
  const actions = {
    view(service, record, input) {
      if (input !== undefined) throw issue("request_invalid");
      return service.view(record);
    },
    quote: (service, record, input) => service.issueQuote(record, input),
  };
  function authorize(record) {
    if (disposed || canAccess(record) !== true) throw issue("scope_unavailable");
  }
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle(PREFIX + name, (event, input) => {
      const pending = (async () => {
        try {
          const record = recordForEvent(event);
          authorize(record);
          const result = await action(getService(), record, input);
          authorize(record);
          return result;
        } catch (error) { throw issue(diagnostic(error).replace(/^composer_assist_/, "")); }
      })();
      active.add(pending);
      return pending.finally(() => active.delete(pending));
    });
  }

  return async function dispose() {
    disposed = true;
    for (const name of Object.keys(actions)) ipcMain.removeHandler(PREFIX + name);
    await Promise.allSettled(active);
  };
}

module.exports = { registerComposerAssistIpc };
