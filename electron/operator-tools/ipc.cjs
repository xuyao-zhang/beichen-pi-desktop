"use strict";

const { normalizedScope, sameScope, object, problem } = require("./contract.cjs");

function registerOperatorIpc({ ipcMain, broker, recordForEvent, scopeForRecord, canAccess }) {
  if (![recordForEvent, scopeForRecord, canAccess].every((value) => typeof value === "function") || !broker) throw problem("operator_authority_required");
  const names = ["operator:view", "operator:answer", "operator:cancel"];
  let disposed = false;
  async function scoped(record) {
    if (disposed || !canAccess(record)) throw problem("operator_scope_unavailable");
    const scope = normalizedScope(await scopeForRecord(record));
    if (disposed || !canAccess(record)) throw problem("operator_scope_unavailable");
    return scope;
  }

  for (const [index, method] of ["view", "answer", "cancel"].entries()) {
    ipcMain.handle(names[index], async (event, input) => {
      try {
        const record = recordForEvent(event);
        const initial = await scoped(record);
        if (method === "view") {
          if (input !== undefined) throw problem("operator_invalid");
          const result = await broker.view(initial);
          if (!sameScope(initial, await scoped(record))) throw problem("operator_scope_unavailable");
          return result;
        }
        object(input, method === "answer" ? ["id", "responses"] : ["id"]);
        if (!sameScope(initial, await scoped(record))) throw problem("operator_scope_unavailable");
        return broker[method](initial, input);
      } catch (error) {
        throw problem(/^operator_[a-z_]{1,45}$/.test(error?.code ?? "") ? error.code : "operator_unavailable");
      }
    });
  }

  return () => {
    disposed = true;
    for (const name of names) ipcMain.removeHandler(name);
  };
}

module.exports = { registerOperatorIpc };
