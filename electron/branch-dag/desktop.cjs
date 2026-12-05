"use strict";

const fsp = require("node:fs/promises");
const { readRecords } = require("../workbench/sessions.cjs");
const {
  CUSTOM_BRANCH_HEAD,
  CUSTOM_BRANCH_PRUNE,
  isLocalEndpoint,
  isSafeNodeId,
  buildBranchDag,
  compareBranchTexts,
  generateEntryId,
  appendSessionEntriesAtomic,
} = require("./tree.cjs");

const CHANNELS = [
  "branch-dag:inspect",
  "branch-dag:switch",
  "branch-dag:fork",
  "branch-dag:compare",
  "branch-dag:prune",
];

function emptyDag() {
  return {
    sessionId: null,
    sessionFile: null,
    activeLeafId: null,
    rawLeafId: null,
    nodes: [],
    edges: [],
    branches: [],
    branchCount: 0,
    checkpointCount: 0,
    maxLane: 0,
    linear: true,
  };
}

async function readLocalProviders(ctx) {
  const local = new Set();
  try {
    const settings = typeof ctx?.readAppSettings === "function" ? ctx.readAppSettings() : null;
    const customs = Array.isArray(settings?.customApis) ? settings.customApis : [];
    for (const item of customs) {
      if (item?.providerId && isLocalEndpoint(item.baseUrl)) local.add(item.providerId);
    }
  } catch {
    // Best-effort classification only.
  }
  try {
    const runtime = typeof ctx?.getModelRuntime === "function" ? await ctx.getModelRuntime() : null;
    const snapshot = typeof runtime?.getAvailableSnapshot === "function" ? runtime.getAvailableSnapshot() : [];
    for (const model of snapshot) {
      if (model?.provider && isLocalEndpoint(model.baseUrl)) local.add(model.provider);
    }
  } catch {
    // Best-effort classification only.
  }
  return local;
}

async function readSessionFileEntries(sessionPath) {
  const entries = [];
  if (typeof sessionPath !== "string" || !sessionPath) return entries;
  try {
    await fsp.access(sessionPath);
  } catch {
    return entries;
  }
  for await (const record of readRecords(sessionPath)) {
    if (record && typeof record === "object" && record.type !== "session") entries.push(record);
  }
  return entries;
}

async function collectRelatedSessions(workbench, currentSessionId) {
  if (!workbench?.catalog || !currentSessionId) return [];
  try {
    const all = await workbench.catalog.list({ includeArchived: false });
    const byId = new Map(all.map((s) => [s.id, s]));
    const current = byId.get(currentSessionId);
    if (!current) return [];

    // Find the lineage root of the current session family.
    let rootId = current.id;
    const seen = new Set([rootId]);
    while (byId.get(rootId)?.parentSessionId && byId.has(byId.get(rootId).parentSessionId)) {
      const next = byId.get(rootId).parentSessionId;
      if (seen.has(next)) break;
      seen.add(next);
      rootId = next;
    }

    // Collect every session descending from rootId (bounded to 12 siblings for speed).
    const family = [];
    for (const candidate of all) {
      if (candidate.id === currentSessionId) continue;
      let cur = candidate;
      const walk = new Set();
      let belongs = candidate.id === rootId;
      while (!belongs && cur?.parentSessionId && !walk.has(cur.id)) {
        walk.add(cur.id);
        if (cur.parentSessionId === rootId || cur.parentSessionId === currentSessionId) {
          belongs = true;
          break;
        }
        cur = byId.get(cur.parentSessionId);
      }
      if (belongs) family.push(candidate);
      if (family.length >= 12) break;
    }

    const enriched = [];
    for (const sibling of family) {
      const meta = workbench.store?.session?.(sibling.id) || {};
      const entries = await readSessionFileEntries(sibling.path).catch(() => []);
      enriched.push({
        id: sibling.id,
        title: sibling.title,
        path: sibling.path,
        parentSessionId: sibling.parentSessionId || meta.parentSessionId || null,
        forkEntryId: meta.forkEntryId || null,
        updatedAt: sibling.updatedAt,
        archived: Boolean(sibling.archived),
        entries,
        leafId: entries.at(-1)?.id ?? null,
      });
    }
    return enriched;
  } catch {
    return [];
  }
}

function installBranchDagDomain(ctx) {
  const { ipcMain, recordForEvent, ensureBackend, getWorkbench, getWorkbenchRuntime } = ctx;

  function emitChanged(record, payload = {}) {
    if (!record || record.closed || record.window?.isDestroyed?.()) return;
    try {
      record.window.webContents.send("branch-dag:changed", payload);
    } catch {
      // Closed window ignores notifications.
    }
  }

  async function readLiveSession(record, { skipTransitionWait = false } = {}) {
    if (!record || record.closed || record.window?.isDestroyed?.()) return null;
    const workbench = typeof getWorkbench === "function" ? getWorkbench() : getWorkbenchRuntime?.();
    const life = workbench?.life?.(record);
    if (!skipTransitionWait && life?.transition) await life.transition.catch(() => undefined);
    const backend = record.backend || (typeof ensureBackend === "function" ? ensureBackend(record) : null);
    if (!backend || typeof backend.command !== "function") return null;
    let state;
    let timeline;
    try {
      state = await backend.command({ type: "get_state" }, 10_000);
      timeline = await backend.command({ type: "get_entries" }, 10_000);
    } catch {
      return null;
    }
    return { workbench, backend, state, timeline };
  }

  async function inspectForRecord(record, options = {}) {
    const live = await readLiveSession(record, options);
    if (!live?.state?.sessionId) return emptyDag();
    const { workbench, state, timeline } = live;
    let checkpoints = [];
    if (workbench?.checkpoints && record.config?.cwd) {
      try {
        checkpoints = await workbench.checkpoints.list({ cwd: record.config.cwd, sessionId: state.sessionId });
      } catch {
        checkpoints = [];
      }
    }
    const [relatedSessions, localProviders] = await Promise.all([
      collectRelatedSessions(workbench, state.sessionId),
      readLocalProviders(ctx),
    ]);
    return buildBranchDag({
      sessionId: state.sessionId,
      sessionFile: state.sessionFile || null,
      entries: Array.isArray(timeline?.entries) ? timeline.entries : [],
      leafId: typeof timeline?.leafId === "string" ? timeline.leafId : null,
      checkpoints,
      relatedSessions,
      localProviders,
    });
  }

  ipcMain.handle("branch-dag:inspect", async (event) => {
    if (ctx.isShuttingDown?.()) return emptyDag();
    const record = recordForEvent(event);
    return inspectForRecord(record);
  });

  function assertRecordUnchanged(record, backend) {
    if (record.closed || record.window?.isDestroyed?.() || record.backend !== backend) {
      throw new Error("branch_dag_session_changed");
    }
  }

  function runWithReplace(workbench, record, operation) {
    if (workbench && typeof workbench.replace === "function") {
      return workbench.replace(record, operation);
    }
    return operation();
  }

  ipcMain.handle("branch-dag:switch", async (event, nodeId) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    if (!isSafeNodeId(nodeId)) throw new Error("branch_dag_invalid_node_id");
    const record = recordForEvent(event);
    const live = await readLiveSession(record);
    if (!live?.state?.sessionId) throw new Error("branch_dag_session_unavailable");
    const { workbench, backend, state, timeline } = live;
    if (state.isStreaming || state.isCompacting) throw new Error("branch_dag_session_busy");

    return runWithReplace(workbench, record, async () => {
      assertRecordUnchanged(record, backend);
      const tree = await inspectForRecord(record, { skipTransitionWait: true });
      assertRecordUnchanged(record, backend);
      const target = tree.nodes.find((n) => n.id === nodeId);
      if (!target) throw new Error("branch_dag_node_not_found");

      if (target.externalSession && target.sessionId && target.sessionId !== state.sessionId) {
        if (workbench?.select && workbench?.catalog?.find) {
          const targetSession = await workbench.catalog.find(target.sessionId);
          await workbench.select(record, targetSession);
        } else if (!workbench?.replace && workbench?.switchSession) {
          await workbench.switchSession(record, target.sessionId);
        } else {
          throw new Error("branch_dag_switch_unavailable");
        }
        const nextTree = await inspectForRecord(record, { skipTransitionWait: true });
        emitChanged(record, { reason: "switch", nodeId, sessionId: nextTree.sessionId });
        return { ok: true, switchedNodeId: nodeId, activeLeafId: nextTree.activeLeafId, sessionId: nextTree.sessionId, tree: nextTree };
      }

      if (!state.sessionFile) throw new Error("branch_dag_session_file_unavailable");
      const existingIds = new Set((timeline?.entries || []).map((e) => e.id).filter(Boolean));
      const pointerEntry = {
        type: "custom",
        customType: CUSTOM_BRANCH_HEAD,
        id: generateEntryId(existingIds),
        parentId: target.rawEntryId,
        timestamp: new Date().toISOString(),
        data: { switchedTo: target.rawEntryId },
      };
      await appendSessionEntriesAtomic(
        state.sessionFile,
        { sessionId: state.sessionId, cwd: record.config?.cwd },
        [pointerEntry],
      );
      assertRecordUnchanged(record, backend);
      await backend.command({ type: "switch_session", sessionPath: state.sessionFile }, 15_000);
      assertRecordUnchanged(record, backend);
      const nextTree = await inspectForRecord(record, { skipTransitionWait: true });
      emitChanged(record, { reason: "switch", nodeId, sessionId: nextTree.sessionId });
      return { ok: true, switchedNodeId: nodeId, activeLeafId: nextTree.activeLeafId, sessionId: nextTree.sessionId, tree: nextTree };
    });
  });

  ipcMain.handle("branch-dag:fork", async (event, nodeId) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    if (!isSafeNodeId(nodeId)) throw new Error("branch_dag_invalid_node_id");
    const record = recordForEvent(event);
    const live = await readLiveSession(record);
    if (!live?.state?.sessionId) throw new Error("branch_dag_session_unavailable");
    const { workbench, state } = live;

    const tree = await inspectForRecord(record);
    const target = tree.nodes.find((n) => n.id === nodeId);
    if (!target) throw new Error("branch_dag_node_not_found");

    if (workbench?.fork && state.sessionFile) {
      const result = await workbench.fork(record, {
        entryId: target.rawEntryId,
        ...(target.externalSession && target.sessionId ? { sessionId: target.sessionId } : {}),
      });
      const nextTree = await inspectForRecord(record);
      emitChanged(record, { reason: "fork", nodeId, sessionId: nextTree.sessionId });
      return { ok: true, forkedFromId: nodeId, cancelled: Boolean(result?.cancelled), session: result?.session ?? null, tree: nextTree };
    }

    throw new Error("branch_dag_fork_unavailable");
  });

  ipcMain.handle("branch-dag:compare", async (event, input) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    const leftNodeId = input?.leftNodeId;
    const rightNodeId = input?.rightNodeId;
    if (!isSafeNodeId(leftNodeId) || !isSafeNodeId(rightNodeId)) {
      throw new Error("branch_dag_invalid_node_id");
    }
    const record = recordForEvent(event);
    const tree = await inspectForRecord(record);
    return { ok: true, ...compareBranchTexts(tree, leftNodeId, rightNodeId) };
  });

  ipcMain.handle("branch-dag:prune", async (event, nodeId) => {
    if (ctx.isShuttingDown?.()) throw new Error("app_shutting_down");
    if (!isSafeNodeId(nodeId)) throw new Error("branch_dag_invalid_node_id");
    const record = recordForEvent(event);
    const live = await readLiveSession(record);
    if (!live?.state?.sessionId) throw new Error("branch_dag_session_unavailable");
    const { workbench, backend, state, timeline } = live;
    if (state.isStreaming || state.isCompacting) throw new Error("branch_dag_session_busy");

    return runWithReplace(workbench, record, async () => {
      assertRecordUnchanged(record, backend);
      const tree = await inspectForRecord(record, { skipTransitionWait: true });
      assertRecordUnchanged(record, backend);
      const target = tree.nodes.find((n) => n.id === nodeId);
      if (!target) throw new Error("branch_dag_node_not_found");
      if (target.active) throw new Error("branch_dag_cannot_prune_active");

      if (target.externalSession && target.sessionId && workbench?.updateSession) {
        await workbench.updateSession(target.sessionId, { archived: true });
        assertRecordUnchanged(record, backend);
        const nextTree = await inspectForRecord(record, { skipTransitionWait: true });
        emitChanged(record, { reason: "prune", nodeId, sessionId: nextTree.sessionId });
        return { ok: true, prunedNodeId: nodeId, tree: nextTree };
      }

      if (!state.sessionFile) throw new Error("branch_dag_session_file_unavailable");
      const existingIds = new Set((timeline?.entries || []).map((e) => e.id).filter(Boolean));
      const pruneEntry = {
        type: "custom",
        customType: CUSTOM_BRANCH_PRUNE,
        id: generateEntryId(existingIds),
        parentId: timeline?.leafId ?? null,
        timestamp: new Date().toISOString(),
        data: { prunedNodeId: target.rawEntryId },
      };
      await appendSessionEntriesAtomic(
        state.sessionFile,
        { sessionId: state.sessionId, cwd: record.config?.cwd },
        [pruneEntry],
      );
      assertRecordUnchanged(record, backend);
      await backend.command({ type: "switch_session", sessionPath: state.sessionFile }, 15_000);
      assertRecordUnchanged(record, backend);
      const nextTree = await inspectForRecord(record, { skipTransitionWait: true });
      emitChanged(record, { reason: "prune", nodeId, sessionId: nextTree.sessionId });
      return { ok: true, prunedNodeId: nodeId, tree: nextTree };
    });
  });

  return {
    inspectForRecord,
    notifyChanged: emitChanged,
    dispose() {
      for (const channel of CHANNELS) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          // Ignore already removed handlers.
        }
      }
    },
  };
}

module.exports = { installBranchDagDomain };
