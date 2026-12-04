"use strict";

const {
  buildVerificationCapturePublication,
  createCanvasActionBridge,
  createCanvasProtocolRegistry,
  readMcpUiResource,
} = require("./canvas-bridge.cjs");

function sameAuthority(left, right) {
  return Boolean(left && right && left.root === right.root && left.sessionId === right.sessionId && (left.taskId ?? "") === (right.taskId ?? ""));
}

function installCanvasProtocol(registry) {
  if (!process.versions?.electron) return () => {};
  try {
    const { app, session } = require("electron");
    if (!app || !session) return () => {};
    let installed = false;
    const attach = () => {
      if (installed) return;
      try {
        const proto = session.defaultSession?.protocol;
        if (!proto || typeof proto.handle !== "function") return;
        try { proto.unhandle?.("beichen-canvas"); } catch { /* not registered yet */ }
        proto.handle("beichen-canvas", (request) => registry.handleRequest(request));
        installed = true;
      } catch {
        // Ignore if session is unavailable during shutdown.
      }
    };
    if (app.isReady?.()) attach();
    else app.whenReady?.().then(attach, () => undefined);
    return () => {
      registry.clear();
      if (!installed) return;
      installed = false;
      try { session.defaultSession?.protocol?.unhandle?.("beichen-canvas"); } catch { /* ignore */ }
    };
  } catch {
    return () => {};
  }
}

// authorizeDelivery(record, authority) verifies the window's actual session
// still owns the request and reports { busy } for that session.
// dispatchSteering(record, envelope) sends to an idle session (steering.cjs).
// idleQueue (idle-queue.cjs) holds requests sent while the session is busy.
function registerArtifactIpc({ ipcMain, recordForEvent, scopeForRecord, createStore, authorizeDelivery, dispatchSteering, idleQueue, readMcpResource, notify = () => {} }) {
  let store;
  let closing = false;
  const running = new Set();
  const canvasBridge = createCanvasActionBridge();
  const canvasProtocol = createCanvasProtocolRegistry();
  const disposeCanvasProtocol = installCanvasProtocol(canvasProtocol);
  const track = (operation) => {
    running.add(operation);
    operation.then(() => running.delete(operation), () => running.delete(operation));
    return operation;
  };
  const useStore = () => store ??= createStore();
  const annotate = (record, items) => items.map((item) => idleQueue?.has(record, item.id) && item.state === "queued" ? { ...item, waiting: true } : item);

  async function dispatch(authority, requestId, record) {
    const envelope = await useStore().prepareDelivery(authority, requestId);
    idleQueue?.release(record, requestId);
    notify();
    try {
      const receipt = await dispatchSteering(record, envelope);
      return await useStore().confirmDelivery(authority, { requestId, attempt: envelope.attempt, receipt });
    } catch (error) {
      await useStore().markUnconfirmed(authority, { requestId, attempt: envelope.attempt });
      throw new Error("Pi delivery could not be confirmed. The request was retained without retrying.", { cause: error });
    } finally { notify(); }
  }

  // Send now when the session is idle, otherwise wait for its run to settle.
  async function deliver(authority, requestId, record) {
    if (typeof dispatchSteering !== "function") throw new Error("Artifact steering is unavailable for this session");
    const readiness = await authorizeDelivery?.(record, authority);
    if (readiness?.busy && idleQueue) {
      const pending = await useStore().assertDeliverable(authority, requestId);
      idleQueue.hold(record, authority, requestId);
      notify();
      return { ...pending, waiting: true };
    }
    return dispatch(authority, requestId, record);
  }

  idleQueue?.attach((record, requestId, authority) => track((async () => {
    if (closing || record.closed || record.window?.isDestroyed?.()) return;
    const current = await scopeForRecord(record);
    if (!sameAuthority(current, authority)) return;
    try { await deliver(current, requestId, record); }
    finally { notify(); }
  })()));

  const handlers = {
    "workbench:artifact-list": (authority) => useStore().list(authority),
    "workbench:artifact-read": async (authority, input) => {
      const result = await useStore().read(authority, input?.id, input?.revision);
      if (result?.kind === "canvas") canvasProtocol.cacheArtifact(result);
      return result;
    },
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
    "workbench:artifact-feedback": async (authority, artifactId, record) => annotate(record, await useStore().feedback(authority, artifactId)),
    "workbench:artifact-feedback-queue": async (authority, input) => {
      const result = await useStore().queueFeedback(authority, input);
      notify();
      return result;
    },
    "workbench:artifact-feedback-deliver": (authority, requestId, record) => deliver(authority, requestId, record),
    // Wave 3 Contract W3-A: Verification capture, Sandboxed Canvas action bridge, and MCP ui:// reader.
    "workbench:artifact-capture-verification": async (authority, input) => {
      const publication = buildVerificationCapturePublication(input);
      const saved = await useStore().publish(authority, publication);
      notify();
      return saved;
    },
    "workbench:artifact-canvas-action": async (authority, input) => {
      try {
        const artifact = await useStore().read(authority, input?.artifactId, input?.revision);
        return canvasBridge.recordAction(authority, artifact, input);
      } catch (error) {
        return { ok: false, delivered: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    "workbench:artifact-mcp-ui": async (authority, input) => {
      const resource = await readMcpUiResource(authority, input, { readMcpResource });
      canvasProtocol.cacheMcpUi(input.serverId, resource.uri, resource.text);
      return resource;
    },
  };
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
      return track(operation);
    });
  }
  return async () => {
    if (closing) return;
    closing = true;
    disposeCanvasProtocol();
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    await Promise.allSettled(running);
    store?.close();
  };
}

module.exports = { registerArtifactIpc };
