"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");

// The host returns the actual bound Pi transport and its event subscription.
// Binding must identify the foreground session or the exact owned Mission task.
function createArtifactSteering({ bind, timeoutMs = 120_000 }) {
  return async function steer(record, envelope) {
    const binding = await bind(record, envelope.target);
    const target = envelope.target;
    if (!binding || typeof binding.withScope !== "function" || !pathsEqual(binding.root, target.root) || (binding.taskId ?? "") !== (target.taskId ?? "")) {
      throw new Error("Artifact task is not attached to this Pi transport");
    }
    const delivery = Promise.withResolvers();
    delivery.promise.catch(() => undefined);
    const timer = setTimeout(() => delivery.reject(new Error("Pi did not emit the feedback message before the receipt deadline")), timeoutMs);
    timer.unref();
    const unsubscribe = binding.onEvent((event) => {
      if (event?.type === "worker_exit" || event?.type === "agent_settled") {
        delivery.reject(new Error("Pi finished before the feedback message was observed"));
        return;
      }
      if (event?.type !== "message_start" || event.message?.role !== "user") return;
      const content = event.message.content;
      const value = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined;
      if (value === envelope.message) delivery.resolve(event);
    });
    try {
      // The host serializes session replacement just through native queue
      // acceptance so Stop remains available while awaiting message_start.
      await binding.withScope(async () => {
        const state = await binding.command({ type: "get_state" }, 15_000);
        if (state.sessionId !== target.sessionId || !state.isStreaming) throw new Error("The bound Pi session is not running");
        await binding.command({ type: "steer", message: envelope.message }, 15_000);
      });
      const event = await delivery.promise;
      const current = await binding.command({ type: "get_state" }, 15_000);
      if (current.sessionId !== target.sessionId) throw new Error("Pi changed sessions before the feedback receipt could be verified");
      return { sessionId: current.sessionId, taskId: binding.taskId, event };
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  };
}

module.exports = { createArtifactSteering };
