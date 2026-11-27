"use strict";

const { allowedRecord } = require("./runtime.cjs");

function registerSideChatIpc({ ipcMain, recordForEvent, createService }) {
  let service;
  const runtime = () => service ??= createService();
  const handlers = {
    "side-chat:open": (record) => runtime().open(record),
    "side-chat:status": (record) => service?.status(record),
    "side-chat:ask": (record, input) => runtime().ask(record, input ?? {}),
    "side-chat:stop": (record, input) => runtime().stop(record, input ?? {}),
    "side-chat:close": (record, input) => runtime().close(record, input ?? {}),
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, input) => {
      try {
        const record = recordForEvent(event);
        const teardown = channel === "side-chat:stop" || channel === "side-chat:close";
        if (!record || (!teardown && !allowedRecord(record))) throw new Error("side_chat_scope_unavailable");
        return await handler(record, input);
      } catch (error) {
        const issue = /^side_chat_[a-z_]+$/.test(error?.message ?? "") ? error.message : "side_chat_unavailable";
        throw new Error(issue);
      }
    });
  }
  return {
    closeForRecord: (record) => service?.closeForRecord(record),
    async dispose() {
      for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
      await service?.dispose();
    },
  };
}

module.exports = { registerSideChatIpc };
