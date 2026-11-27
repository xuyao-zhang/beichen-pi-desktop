"use strict";

const { commandIntent } = require("./service.cjs");
const { issue } = require("./protocol.cjs");

function registerCodeReviewIpc({ ipcMain, recordForEvent, scopeForRecord, getService, notify = () => {} }) {
  const pending = new Set();
  let closing = false;
  const actions = {
    "code-review:command": (_scope, _record, input) => commandIntent(input?.text),
    "code-review:list": (scope, record, _input, service) => service.list(scope, record),
    "code-review:create": (scope, _record, input, service) => service.create(scope, input),
    "code-review:details": (scope, record, input, service) => service.details(scope, input?.id, record),
    "code-review:start": (scope, record, input, service) => service.start(scope, input, { record }),
    "code-review:cancel": (scope, record, input, service) => service.cancel(scope, input?.id, record),
    "code-review:attach-comment": (scope, _record, input, service) => service.attachComment(scope, input),
  };
  const reads = new Set(["code-review:command", "code-review:list", "code-review:details"]);
  for (const [channel, run] of Object.entries(actions)) {
    ipcMain.handle(channel, async (event, input) => {
      const operation = (async () => {
        const record = recordForEvent(event);
        function authorize() {
          if (closing || !record || record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" ||
              record.config.routeTier !== "full") throw issue("scope_unavailable");
        }
        authorize();
        const binding = await scopeForRecord(record);
        const scope = { ...binding, assertCurrent() { authorize(); binding.assertCurrent?.(); } };
        scope.assertCurrent();
        const value = await run(scope, record, input, channel === "code-review:command" ? undefined : getService());
        scope.assertCurrent();
        if (!reads.has(channel)) { try { notify(scope.cwd); } catch {} }
        return value;
      })();
      pending.add(operation);
      try { return await operation; }
      catch (error) { throw new Error(/^code_review_[a-z_]+$/.test(error?.message ?? "") ? error.message : "code_review_unavailable"); }
      finally { pending.delete(operation); }
    });
  }
  return async () => {
    closing = true;
    for (const channel of Object.keys(actions)) ipcMain.removeHandler(channel);
    await Promise.allSettled(pending);
  };
}

module.exports = { registerCodeReviewIpc };
