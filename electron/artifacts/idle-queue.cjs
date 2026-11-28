"use strict";

// Artifact feedback the owner sends while the owning session is busy waits
// here, in this process only, and goes out as a normal prompt once that run
// settles on its own: one request per settled run, oldest first, like Pi's
// one-at-a-time follow-up mode. Stop and session changes forget the waiting
// requests (they stay "queued" in the store for an explicit send), so Stop
// never causes another model request. After an app restart nothing waits.
function createFeedbackIdleQueue() {
  const waiting = new WeakMap();
  const draining = new WeakSet();
  let drain;

  const entries = (record) => {
    let map = waiting.get(record);
    if (!map) waiting.set(record, map = new Map());
    return map;
  };

  return {
    /** drain(record, requestId, authority) re-authorizes and sends, or holds again. */
    attach(callback) {
      if (typeof callback !== "function") throw new TypeError("Feedback drain must be a function");
      drain = callback;
    },
    hold(record, authority, requestId) {
      if (!record || typeof requestId !== "string") throw new Error("Invalid waiting feedback");
      const map = entries(record);
      map.delete(requestId);
      map.set(requestId, { root: authority.root, sessionId: authority.sessionId, taskId: authority.taskId ?? "" });
    },
    has(record, requestId) { return Boolean(waiting.get(record)?.has(requestId)); },
    size(record) { return waiting.get(record)?.size ?? 0; },
    release(record, requestId) { waiting.get(record)?.delete(requestId); },
    fence(record) { waiting.delete(record); },
    /** Called when the record's Pi run settled; resolves after the drain attempt. */
    async settled(record) {
      const map = waiting.get(record);
      if (!map?.size || !drain || draining.has(record)) return false;
      const [requestId, authority] = map.entries().next().value;
      map.delete(requestId);
      draining.add(record);
      try {
        await drain(record, requestId, authority);
        return true;
      } catch {
        // The request stays queued in the store; the owner can send it again.
        return false;
      } finally {
        draining.delete(record);
      }
    },
  };
}

module.exports = { createFeedbackIdleQueue };
