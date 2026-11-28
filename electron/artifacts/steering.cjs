"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");

function userText(event) {
  if (event?.type !== "message_start" || event.message?.role !== "user") return undefined;
  const content = event.message.content;
  return typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined;
}

// Delivers queued artifact feedback to the owning, idle Pi session as a real
// prompt. The host's binding sends it through the window runtime's tracked
// send path (run state, checkpoints, Stop fencing), never as a raw RPC write,
// and the receipt is Pi's own message_start for exactly that text.
//
// bind(record, target) returns { root, taskId?, onEvent, command, prompt(message) }
// for the window's actual session; it must refuse any other session or task.
// A busy session never reaches this function: the IPC layer holds the request
// in the idle queue until that run settles (see idle-queue.cjs).
function createArtifactDelivery({ bind, timeoutMs = 120_000 }) {
  return async function deliver(record, envelope) {
    const binding = await bind(record, envelope.target);
    const target = envelope.target;
    if (!binding || typeof binding.prompt !== "function" || !pathsEqual(binding.root, target.root) ||
      (binding.taskId ?? "") !== (target.taskId ?? "")) {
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
      if (userText(event) === envelope.message) delivery.resolve(event);
    });
    try {
      const state = await binding.command({ type: "get_state" }, 15_000);
      if (state?.sessionId !== target.sessionId) throw new Error("The bound Pi session changed");
      if (state.isCompacting) throw new Error("artifact_feedback_compacting");
      await binding.prompt(envelope.message);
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

module.exports = { createArtifactDelivery, userText };
