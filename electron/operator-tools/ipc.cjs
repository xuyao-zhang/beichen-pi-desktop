"use strict";

const { normalizedScope, sameScope, object, problem } = require("./contract.cjs");

function registerOperatorIpc({ ipcMain, broker, recordForEvent, scopeForRecord, canAccess, assertCurrent }) {
  if (![recordForEvent, scopeForRecord, canAccess].every((value) => typeof value === "function") ||
    (assertCurrent !== undefined && typeof assertCurrent !== "function") || !broker) throw problem("operator_authority_required");
  const names = ["operator:view", "operator:answer", "operator:cancel"];
  let disposed = false;
  async function scoped(record) {
    if (disposed || !canAccess(record)) throw problem("operator_scope_unavailable");
    const captured = await scopeForRecord(record);
    const scope = normalizedScope(captured?.scope ?? captured);
    if (disposed || !canAccess(record)) throw problem("operator_scope_unavailable");
    return { scope, captured };
  }
  async function current(record, initial) {
    const now = await scoped(record);
    if (!sameScope(initial.scope, now.scope)) return false;
    if (typeof assertCurrent === "function") return assertCurrent(record, initial.captured);
    return true;
  }

  for (const [index, method] of ["view", "answer", "cancel"].entries()) {
    ipcMain.handle(names[index], async (event, input) => {
      try {
        const record = recordForEvent(event);
        const initial = await scoped(record);
        if (method === "view") {
          if (input !== undefined) throw problem("operator_invalid");
          const result = await broker.view(initial.scope);
          if (!await current(record, initial)) throw problem("operator_scope_unavailable");
          return result;
        }
        object(input, method === "answer" ? ["id", "responses"] : ["id"]);
        if (!await current(record, initial)) throw problem("operator_scope_unavailable");
        const result = await broker[method](initial.scope, input);
        if (!await current(record, initial)) throw problem("operator_scope_unavailable");
        return result;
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
