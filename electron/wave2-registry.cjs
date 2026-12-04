"use strict";

/**
 * Phase 2.0 plugin-style domain registrar for Wave 2 main-process domains.
 * Safely optional-loads Wave 2 domain registrars when present and degrades
 * cleanly to no-ops before their corresponding builder branches land.
 */

function loadOptionalModule(specifier) {
  try {
    return require(specifier);
  } catch (error) {
    if (error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND")) {
      const msg = String(error.message || "");
      if (msg.includes(specifier)) return null;
    }
    throw error;
  }
}

const NOOP_MODEL_ROUTER = Object.freeze({
  resolveRoute(_purpose, fallback) {
    return fallback;
  },
  dispose() {},
});

function installWave2Domains(ctx) {
  const memoryMod = loadOptionalModule("./memory/desktop.cjs");
  const memory = memoryMod && typeof memoryMod.installMemoryDomain === "function"
    ? memoryMod.installMemoryDomain(ctx)
    : null;

  const routerMod = loadOptionalModule("./workbench/model-router-desktop.cjs");
  const modelRouter = routerMod && typeof routerMod.installModelRouterDomain === "function"
    ? routerMod.installModelRouterDomain(ctx)
    : NOOP_MODEL_ROUTER;

  function bindBackend(record, backend) {
    return memory && typeof memory.bindBackend === "function"
      ? memory.bindBackend(record, backend)
      : undefined;
  }

  async function dispose() {
    const disposers = [
      () => memory && typeof memory.dispose === "function" ? memory.dispose() : undefined,
      () => modelRouter && typeof modelRouter.dispose === "function" ? modelRouter.dispose() : undefined,
    ];
    for (const run of disposers) {
      try {
        await run();
      } catch {
        // Individual domain teardown errors never block app shutdown.
      }
    }
  }

  return { memory, modelRouter, bindBackend, dispose };
}

module.exports = { installWave2Domains };
