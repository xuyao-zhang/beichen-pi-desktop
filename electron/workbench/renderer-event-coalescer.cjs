"use strict";

// Coalesces Pi `tool_execution_update` events on their way to the renderer.
//
// Pi re-sends the accumulated tool output on every update, so a long PowerShell or test run would push
// megabytes over IPC many times per second. Main-process observers still see every event (PiBackend.emit
// calls them first); only the renderer copy is coalesced: the first update of a burst goes out at once,
// later ones at most once per interval per tool (newest wins), and any other event flushes the pending
// updates first so the renderer sees events in their original order. The renderer shows the first
// 20,000 characters of a running tool's output, so partial text beyond `textLimit` is not sent; the final
// `tool_execution_end` result is always complete.

const DEFAULT_INTERVAL_MS = 100;
const DEFAULT_TEXT_LIMIT = 64 * 1024;

function trimPartial(partial, limit) {
  if (!partial || typeof partial !== "object" || !Array.isArray(partial.content)) return partial;
  let omitted = 0;
  const content = partial.content.map((block) => {
    if (!block || block.type !== "text" || typeof block.text !== "string" || block.text.length <= limit) return block;
    omitted += block.text.length - limit;
    return { ...block, text: block.text.slice(0, limit) };
  });
  return omitted ? { ...partial, content, rendererOmittedCharacters: omitted } : partial;
}

function createRendererEventCoalescer(send, options = {}) {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const textLimit = options.textLimit ?? DEFAULT_TEXT_LIMIT;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const pending = new Map();
  let timer = null;
  let lastFlush = -Infinity;

  const flush = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!pending.size) return;
    const batch = [...pending.values()];
    pending.clear();
    lastFlush = now();
    for (const payload of batch) send("pi:event", payload);
  };

  return {
    send(channel, payload) {
      if (channel === "pi:event" && payload && payload.type === "tool_execution_update" && typeof payload.toolCallId === "string") {
        pending.set(payload.toolCallId, { ...payload, partialResult: trimPartial(payload.partialResult, textLimit) });
        if (timer !== null) return;
        const wait = Math.max(0, lastFlush + intervalMs - now());
        if (wait === 0) flush();
        else timer = setTimer(flush, wait);
        return;
      }
      flush();
      send(channel, payload);
    },
    flush,
    dispose() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending.clear();
    },
    get pendingCount() { return pending.size; },
  };
}

module.exports = { createRendererEventCoalescer, trimPartial, DEFAULT_INTERVAL_MS, DEFAULT_TEXT_LIMIT };
