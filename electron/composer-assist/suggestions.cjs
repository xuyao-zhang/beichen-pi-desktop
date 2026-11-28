"use strict";

const { nativeText, parseSuggestion } = require("../../resources/pi-extensions/composer-suggestion-protocol.mjs");
const { sha } = require("./authority.cjs");

function messageFingerprint(message) {
  if (message?.role !== "assistant" || !Number.isFinite(message.timestamp) || typeof message.provider !== "string" ||
      !message.provider || typeof message.model !== "string" || !message.model || message.stopReason !== "stop") return undefined;
  return sha(JSON.stringify([message.timestamp, message.provider, message.model, message.responseId ?? null, nativeText(message.content)]));
}

function createSuggestionTracker(authority, notify) {
  const active = new WeakMap();

  function publish(record) {
    try { notify(record); } catch { /* A view listener cannot change native state. */ }
  }

  function invalidate(record) {
    if (record && active.delete(record)) publish(record);
  }

  function observe(record, backend, event) {
    if (!record || record.backend !== backend || !backend || typeof event?.type !== "string") return;
    if (event.type === "agent_start") {
      active.set(record, { backend, scope: authority.current(record).catch(() => undefined), candidate: undefined, offered: undefined });
      publish(record);
      return;
    }
    const state = active.get(record);
    if (!state || state.backend !== backend) return;
    if (event.type === "message_start" && event.message?.role === "user") {
      state.candidate = undefined;
      return;
    }
    if (event.type === "message_end" && event.message?.role === "assistant") {
      state.candidate = event.message;
      return;
    }
    if (event.type !== "agent_settled" || state.settling) return;
    state.settling = true;
    return (async () => {
      const scope = await state.scope;
      if (!scope?.suggestionsEnabled || active.get(record) !== state || record.backend !== backend) return;
      const fingerprint = messageFingerprint(state.candidate);
      const suggestion = parseSuggestion(state.candidate, scope.tag);
      if (!fingerprint || !suggestion) return;
      const entries = await authority.branch(record, scope);
      const latest = entries[0];
      if (!latest || messageFingerprint(latest.message) !== fingerprint ||
          parseSuggestion(latest.message, scope.tag)?.text !== suggestion.text) return;
      await authority.requireCurrent(record, scope);
      if (active.get(record) !== state || record.backend !== backend) return;
      state.candidate = undefined;
      state.offered = { id: latest.id, text: suggestion.text };
      publish(record);
    })().catch(() => {}).finally(() => {
      state.candidate = undefined;
    });
  }

  return {
    observe,
    invalidate,
    async view(record) {
      const scope = await authority.current(record);
      const state = active.get(record);
      const previous = await state?.scope;
      await authority.requireCurrent(record, scope);
      return { projectionTag: scope.tag,
        suggestion: scope.suggestionsEnabled && previous?.stamp === scope.stamp && state?.backend === record.backend &&
          active.get(record) === state ? state.offered ?? null : null };
    },
  };
}

module.exports = { createSuggestionTracker };
