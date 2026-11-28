"use strict";

// Native Code-window authority shared by the skill library and composer assist.
// A scope is derived from the actual Pi session, the realpath of the window's
// directory and an authority epoch that advances whenever either the session
// scope generation or the Pi child changes (switch, A->B->A, restart, exit).

const { pathKey } = require("../workspace/workspace-paths.cjs");

const ROOT_CACHE_MS = 4_000;
const MAX_ROOTS = 32;

function unavailable(code) {
  return Object.assign(new Error(code), { code });
}

function createNativeAssistScope({ capture, stillCurrent, projectRoot, readState, now = Date.now }) {
  if (![capture, stillCurrent, projectRoot, readState].every((value) => typeof value === "function")) {
    throw new Error("native_scope_authority_required");
  }
  const epochs = new WeakMap();
  const roots = new Map();

  function epoch({ record, backend, generation }) {
    const previous = epochs.get(record);
    if (previous && previous.backend === backend && previous.generation === generation) return previous.value;
    // Generations never decrease and backends are never reused, so a revisited
    // session (A->B->A) or a restarted child always receives a new epoch.
    const value = previous ? previous.value + 1 : 0;
    epochs.set(record, { backend, generation, value });
    return value;
  }

  async function rootFor(cwd) {
    const key = pathKey(cwd);
    const cached = roots.get(key);
    if (cached && cached.expires > now()) return cached.root;
    const root = await projectRoot(cwd);
    roots.delete(key);
    roots.set(key, { root, expires: now() + ROOT_CACHE_MS });
    while (roots.size > MAX_ROOTS) roots.delete(roots.keys().next().value);
    return root;
  }

  async function bound(record, code) {
    let binding;
    try { binding = await capture(record); }
    catch { throw unavailable(code); }
    return binding;
  }

  function verify(binding, code) {
    if (!stillCurrent(binding)) throw unavailable(code);
  }

  return Object.freeze({
    epoch,
    async skill(record) {
      const binding = await bound(record, "skill_scope_unavailable");
      let root;
      try { root = await rootFor(binding.scope.root); }
      catch { throw unavailable("skill_scope_unavailable"); }
      verify(binding, "skill_scope_unavailable");
      return { root, cwd: binding.scope.root, sessionId: binding.scope.sessionId, generation: epoch(binding) };
    },
    async nativeState(record) {
      const binding = await bound(record, "skill_scope_unavailable");
      const state = await readState(record, binding.backend);
      verify(binding, "skill_scope_unavailable");
      return state;
    },
    async composer(record, suggestionsEnabled) {
      const binding = await bound(record, "composer_assist_scope_unavailable");
      const enabled = await suggestionsEnabled(binding.backend);
      verify(binding, "composer_assist_scope_unavailable");
      return { cwd: binding.scope.root, sessionId: binding.scope.sessionId, generation: epoch(binding), suggestionsEnabled: enabled === true };
    },
    async timeline(record, scope) {
      const binding = await bound(record, "composer_assist_scope_unavailable");
      verify(binding, "composer_assist_scope_unavailable");
      if (binding.scope.sessionId !== scope?.sessionId || epoch(binding) !== scope.generation) {
        throw unavailable("composer_assist_scope_unavailable");
      }
      const timeline = await binding.backend.command({ type: "get_entries" }, 15_000);
      verify(binding, "composer_assist_scope_unavailable");
      const after = await readState(record, binding.backend);
      verify(binding, "composer_assist_scope_unavailable");
      if (after?.sessionId !== scope.sessionId) throw unavailable("composer_assist_scope_unavailable");
      return { cwd: binding.scope.root, sessionId: scope.sessionId, entries: timeline?.entries, leafId: timeline?.leafId ?? null };
    },
  });
}

module.exports = { createNativeAssistScope };
