"use strict";

function registerArtifactIpc({ ipcMain, recordForEvent, scopeForRecord, createStore, authorizeDelivery, dispatchSteering, notify = () => {} }) {
  let store;
  const useStore = () => store ??= createStore();
  const handlers = {
    "workbench:artifact-list": (authority) => useStore().list(authority),
    "workbench:artifact-read": (authority, input) => useStore().read(authority, input?.id, input?.revision),
    "workbench:artifact-evaluate": (authority, input) => useStore().evaluate(authority, input),
    "workbench:artifact-comments": (authority, input) => useStore().comments(authority, input?.artifactId, input?.revision),
    "workbench:artifact-comment": async (authority, input) => {
      const result = await useStore().addComment(authority, input);
      notify();
      return result;
    },
    "workbench:artifact-comment-resolve": async (authority, input) => {
      const result = await useStore().resolveComment(authority, input);
      notify();
      return result;
    },
    "workbench:artifact-feedback": (authority, artifactId) => useStore().feedback(authority, artifactId),
    "workbench:artifact-feedback-queue": async (authority, input) => {
      const result = await useStore().queueFeedback(authority, input);
      notify();
      return result;
    },
    "workbench:artifact-feedback-deliver": async (authority, requestId, record) => {
      if (typeof dispatchSteering !== "function") throw new Error("Artifact steering is unavailable for this session");
      await authorizeDelivery?.(record, authority);
      const envelope = await useStore().prepareDelivery(authority, requestId);
      notify();
      try {
        const receipt = await dispatchSteering(record, envelope);
        return await useStore().confirmDelivery(authority, { requestId, attempt: envelope.attempt, receipt });
      } catch (error) {
        await useStore().markUnconfirmed(authority, { requestId, attempt: envelope.attempt });
        throw new Error("Pi delivery could not be confirmed. The request was retained without retrying.", { cause: error });
      } finally { notify(); }
    },
  };
  const running = new Set();
  let closing = false;
  for (const [channel, execute] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, input) => {
      const operation = Promise.resolve().then(async () => {
        if (closing) throw new Error("Artifacts are closing");
        const record = recordForEvent(event);
        if (!record || record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" || record.config?.routeTier !== "full") {
          throw new Error("Artifacts require the full Code workbench");
        }
        return execute(await scopeForRecord(record), input, record);
      });
      running.add(operation);
      operation.then(() => running.delete(operation), () => running.delete(operation));
      return operation;
    });
  }
  return async () => {
    if (closing) return;
    closing = true;
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    await Promise.allSettled(running);
    store?.close();
  };
}

module.exports = { registerArtifactIpc };
