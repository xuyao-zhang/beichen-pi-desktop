"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * Phase 4.0 plugin-style domain registrar for Wave 4 main-process domains.
 * Safely optional-loads all 6 Wave 4 domain registrars when present and
 * degrades cleanly to no-ops before their corresponding builder branches land.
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

const NOOP_LOCAL_COMPUTE = Object.freeze({
  bindBackend() {
    return undefined;
  },
  privacyGate: Object.freeze({
    getMode() {
      return "cloud";
    },
    isAirGapped() {
      return false;
    },
  }),
  radar: null,
  gpu: null,
  dispose() {},
});

const NOOP_RECEIPTS = Object.freeze({
  recordTurn() {},
  bindBackend() {
    return undefined;
  },
  dispose() {},
});

const NOOP_CONTEXT_XRAY = Object.freeze({
  bindBackend() {
    return undefined;
  },
  dispose() {},
});

const NOOP_BRANCH_DAG = Object.freeze({
  dispose() {},
});

const NOOP_ARENA = Object.freeze({
  dispose() {},
});

const NOOP_SKILL_DISTILLER = Object.freeze({
  onTurnEnd() {},
  dispose() {},
});

function mergeBindings(bindings) {
  const active = bindings.filter(Boolean);
  if (!active.length) return undefined;
  const environment = {};
  const tools = [];
  const extensions = [];
  const closers = [];
  for (const item of active) {
    if (item.environment && typeof item.environment === "object") {
      Object.assign(environment, item.environment);
    }
    for (const tool of item.tools ?? []) {
      if (typeof tool === "string" && tool && !tools.includes(tool)) tools.push(tool);
    }
    for (const ext of item.extensions ?? []) {
      if (typeof ext === "string" && ext && !extensions.includes(ext)) extensions.push(ext);
    }
    if (typeof item.close === "function") closers.push(item.close);
  }
  return {
    environment,
    tools,
    extensions,
    close() {
      for (const close of closers) {
        try {
          close();
        } catch {
          // Individual binding teardown errors never block backend stop.
        }
      }
    },
  };
}

function installWave4Domains(ctx) {
  const resolvePath = typeof ctx?.unpackedPath === "function" ? ctx.unpackedPath : (p) => p;
  const rootDir = ctx?.rootDir || path.resolve(__dirname, "..");

  const localComputeMod = loadOptionalModule("./local-compute/desktop.cjs");
  const localCompute = localComputeMod && typeof localComputeMod.installLocalComputeDomain === "function"
    ? localComputeMod.installLocalComputeDomain(ctx)
    : NOOP_LOCAL_COMPUTE;

  const domainCtx = {
    ...ctx,
    getPrivacyGate: () => localCompute?.privacyGate ?? NOOP_LOCAL_COMPUTE.privacyGate,
    getLocalCompute: () => localCompute,
  };

  const receiptsMod = loadOptionalModule("./receipts/desktop.cjs");
  const receipts = receiptsMod && typeof receiptsMod.installReceiptsDomain === "function"
    ? receiptsMod.installReceiptsDomain(domainCtx)
    : NOOP_RECEIPTS;

  const contextXrayMod = loadOptionalModule("./context-xray/desktop.cjs");
  const contextXray = contextXrayMod && typeof contextXrayMod.installContextXrayDomain === "function"
    ? contextXrayMod.installContextXrayDomain(domainCtx)
    : NOOP_CONTEXT_XRAY;

  const branchDagMod = loadOptionalModule("./branch-dag/desktop.cjs");
  const branchDag = branchDagMod && typeof branchDagMod.installBranchDagDomain === "function"
    ? branchDagMod.installBranchDagDomain(domainCtx)
    : NOOP_BRANCH_DAG;

  const arenaMod = loadOptionalModule("./arena/desktop.cjs");
  const arena = arenaMod && typeof arenaMod.installArenaDomain === "function"
    ? arenaMod.installArenaDomain(domainCtx)
    : NOOP_ARENA;

  const skillDistillerMod = loadOptionalModule("./skill-distiller/desktop.cjs");
  const skillDistiller = skillDistillerMod && typeof skillDistillerMod.installSkillDistillerDomain === "function"
    ? skillDistillerMod.installSkillDistillerDomain(domainCtx)
    : NOOP_SKILL_DISTILLER;

  const reliabilityGuardExt = resolvePath(
    path.join(rootDir, "resources", "pi-extensions", "local-reliability-guard.ts"),
  );

  function bindBackend(record, backend) {
    const reliabilityExtBinding = fs.statSync(reliabilityGuardExt, { throwIfNoEntry: false })?.isFile()
      ? { extensions: [reliabilityGuardExt] }
      : undefined;
    return mergeBindings([
      typeof localCompute?.bindBackend === "function" ? localCompute.bindBackend(record, backend) : undefined,
      typeof contextXray?.bindBackend === "function" ? contextXray.bindBackend(record, backend) : undefined,
      typeof receipts?.bindBackend === "function" ? receipts.bindBackend(record, backend) : undefined,
      reliabilityExtBinding,
    ]);
  }

  function observeEvent(record, backend, channel, payload) {
    if (backend !== record?.backend || channel !== "pi:event" || !payload) return;
    try {
      receipts?.observeEvent?.(record, payload);
    } catch {
      // Receipts never interfere with live Pi turns.
    }
    if (payload.type === "agent_settled") {
      try {
        receipts?.recordTurn?.(record, payload);
      } catch {
        // Receipts never interfere with live Pi turns.
      }
      try {
        skillDistiller?.onTurnEnd?.(record, payload);
      } catch {
        // Skill distiller never interferes with live Pi turns.
      }
    }
  }

  async function dispose() {
    const disposers = [
      () => skillDistiller && typeof skillDistiller.dispose === "function" ? skillDistiller.dispose() : undefined,
      () => arena && typeof arena.dispose === "function" ? arena.dispose() : undefined,
      () => branchDag && typeof branchDag.dispose === "function" ? branchDag.dispose() : undefined,
      () => contextXray && typeof contextXray.dispose === "function" ? contextXray.dispose() : undefined,
      () => receipts && typeof receipts.dispose === "function" ? receipts.dispose() : undefined,
      () => localCompute && typeof localCompute.dispose === "function" ? localCompute.dispose() : undefined,
    ];
    for (const run of disposers) {
      try {
        await run();
      } catch {
        // Individual domain teardown errors never block app shutdown.
      }
    }
  }

  return {
    localCompute,
    receipts,
    contextXray,
    branchDag,
    arena,
    skillDistiller,
    bindBackend,
    observeEvent,
    dispose,
  };
}

module.exports = { installWave4Domains };
