import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  CUSTOM_BRANCH_HEAD,
  CUSTOM_BRANCH_PRUNE,
  buildBranchDag,
  compareBranchTexts,
  appendSessionEntriesAtomic,
} = require("../electron/branch-dag/tree.cjs");
const { installBranchDagDomain } = require("../electron/branch-dag/desktop.cjs");
const { WorkspaceCheckpoints } = require("../electron/workspace/checkpoints.cjs");

function userEntry(id, parentId, text, timestamp = "2026-12-04T10:00:00.000Z") {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: { role: "user", content: [{ type: "text", text }], timestamp: Date.parse(timestamp) },
  };
}

function assistantEntry(id, parentId, text, { provider = "anthropic", model = "claude-sonnet-4-5", baseUrl, timestamp = "2026-12-04T10:00:05.000Z" } = {}) {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: {
      role: "assistant",
      provider,
      model,
      ...(baseUrl ? { baseUrl } : {}),
      content: [{ type: "text", text }],
      stopReason: "stop",
      timestamp: Date.parse(timestamp),
    },
  };
}

test("linear 1-branch session reports linear=true and branchCount=1 with 0 checkpoints", () => {
  const entries = [
    userEntry("u1", null, "Refactor authentication middleware", "2026-12-04T10:00:00.000Z"),
    assistantEntry("a1", "u1", "I will inspect src/auth.ts first.", { timestamp: "2026-12-04T10:00:05.000Z" }),
    userEntry("u2", "a1", "Go ahead and update tests too.", "2026-12-04T10:01:00.000Z"),
    assistantEntry("a2", "u2", "Updated auth middleware and added 4 tests.", { timestamp: "2026-12-04T10:01:10.000Z" }),
  ];

  const dag = buildBranchDag({ sessionId: "sess-linear", entries, leafId: "a2", checkpoints: [] });
  assert.equal(dag.linear, true);
  assert.equal(dag.branchCount, 1);
  assert.equal(dag.checkpointCount, 0);
  assert.equal(dag.activeLeafId, "a2");
  assert.equal(dag.maxLane, 0);
  assert.equal(dag.nodes.length, 4);
  assert.ok(dag.nodes.every((n) => n.active && n.lane === 0));
});

test("branched JSONL tree collapses toolResult/label/pointer entries and assigns active lane 0 vs sibling lane 1", () => {
  const entries = [
    userEntry("u1", null, "Compare Ed25519 vs RS256", "2026-12-04T10:00:00.000Z"),
    {
      type: "message",
      id: "tool1",
      parentId: "u1",
      timestamp: "2026-12-04T10:00:02.000Z",
      message: { role: "toolResult", toolCallId: "tc1", content: [{ type: "text", text: "ok" }] },
    },
    assistantEntry("a1-rs256", "tool1", "Keep RS256 for legacy compatibility.", {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      timestamp: "2026-12-04T10:00:06.000Z",
    }),
    {
      type: "label",
      id: "lbl-rs256",
      parentId: "a1-rs256",
      timestamp: "2026-12-04T10:00:06.500Z",
      targetId: "a1-rs256",
      label: "Arena · Claude Sonnet",
    },
    assistantEntry("a1-ed25519", "tool1", "Adopt Ed25519 for compact fast signatures.", {
      provider: "beichen-custom-ollama",
      model: "qwen3-32b",
      baseUrl: "http://127.0.0.1:11434/v1",
      timestamp: "2026-12-04T10:00:07.000Z",
    }),
    {
      type: "label",
      id: "lbl-ed25519",
      parentId: "a1-ed25519",
      timestamp: "2026-12-04T10:00:07.500Z",
      targetId: "a1-ed25519",
      label: "Arena ✓ · Qwen3-32B",
    },
    {
      type: "custom",
      customType: CUSTOM_BRANCH_HEAD,
      id: "ptr-1",
      parentId: "a1-ed25519",
      timestamp: "2026-12-04T10:00:08.000Z",
      data: { switchedTo: "a1-ed25519" },
    },
  ];

  const dag = buildBranchDag({ sessionId: "sess-branched", entries, leafId: "ptr-1" });
  assert.equal(dag.linear, false);
  assert.equal(dag.branchCount, 2);
  assert.equal(dag.activeLeafId, "a1-ed25519");
  assert.equal(dag.nodes.length, 3);

  const fork = dag.nodes.find((n) => n.id === "u1");
  const winner = dag.nodes.find((n) => n.id === "a1-ed25519");
  const sibling = dag.nodes.find((n) => n.id === "a1-rs256");

  assert.equal(fork.isForkPoint, true);
  assert.equal(winner.active, true);
  assert.equal(winner.lane, 0);
  assert.equal(winner.runtimeKind, "local");
  assert.equal(winner.branchLabel, "Arena ✓ · Qwen3-32B");

  assert.equal(sibling.active, false);
  assert.equal(sibling.lane, 1);
  assert.equal(sibling.parentId, "u1");
  assert.equal(sibling.branchLabel, "Arena · Claude Sonnet");
  assert.equal(dag.edges.length, 2);

  const diff = compareBranchTexts(dag, "a1-ed25519", "a1-rs256");
  assert.equal(diff.lcaNodeId, "u1");
  assert.ok(diff.stats.addedLines >= 1 && diff.stats.removedLines >= 1);
});

test("read-only join with real SQLite WorkspaceCheckpoints attaches file counts onto DAG nodes", async () => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "beichen-dag-cp-"));
  const projectDir = path.join(tempRoot, "project");
  const stateDir = path.join(tempRoot, "state");
  await fsp.mkdir(projectDir, { recursive: true });
  await fsp.mkdir(stateDir, { recursive: true });
  await fsp.writeFile(path.join(projectDir, "a.ts"), "export const a = 1;\n", "utf8");
  await fsp.writeFile(path.join(projectDir, "b.ts"), "export const b = 2;\n", "utf8");

  try {
    const cpStore = new WorkspaceCheckpoints({ stateDir });
    const captured = await cpStore.capture({
      cwd: projectDir,
      sessionId: "sess-cp-1",
      entryId: "a1",
      reason: "prompt",
      label: "Before refactor",
    });
    const list = await cpStore.list({ cwd: projectDir, sessionId: "sess-cp-1" });
    assert.equal(list.length, 1);

    const entries = [
      userEntry("u1", null, "Edit files", "2026-12-04T10:00:00.000Z"),
      assistantEntry("a1", "u1", "Edited a.ts and b.ts", { timestamp: "2026-12-04T10:00:05.000Z" }),
    ];
    const dag = buildBranchDag({ sessionId: "sess-cp-1", entries, leafId: "a1", checkpoints: list });
    assert.equal(dag.checkpointCount, 1);
    assert.equal(dag.linear, false);
    const node = dag.nodes.find((n) => n.id === "a1");
    assert.equal(node.checkpointId, captured.id);
    assert.equal(node.changedFileCount, 2);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("prune tombstone hides inactive branch and refuses to prune active path", () => {
  const entries = [
    userEntry("u1", null, "Prompt"),
    assistantEntry("a-active", "u1", "Active reply"),
    assistantEntry("a-old", "u1", "Abandoned reply"),
    {
      type: "custom",
      customType: CUSTOM_BRANCH_PRUNE,
      id: "prune-1",
      parentId: "a-active",
      timestamp: "2026-12-04T10:05:00.000Z",
      data: { prunedNodeId: "a-old" },
    },
    {
      type: "custom",
      customType: CUSTOM_BRANCH_PRUNE,
      id: "prune-2",
      parentId: "prune-1",
      timestamp: "2026-12-04T10:05:01.000Z",
      data: { prunedNodeId: "a-active" },
    },
  ];

  const dag = buildBranchDag({ sessionId: "sess-prune", entries, leafId: "prune-2" });
  assert.equal(dag.nodes.some((n) => n.id === "a-old"), false, "pruned inactive branch hidden");
  assert.equal(dag.nodes.some((n) => n.id === "a-active"), true, "active node never pruned");
  assert.equal(dag.branchCount, 1);
  assert.equal(dag.linear, true);
});

test("installBranchDagDomain IPC round-trip switches, compares, and prunes cleanly", async () => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "beichen-dag-ipc-"));
  const sessionFile = path.join(tempRoot, "sess-1.jsonl");
  const initialEntries = [
    userEntry("u1", null, "Write greeting"),
    assistantEntry("b1", "u1", "Hello from branch one"),
    assistantEntry("b2", "u1", "Hello from branch two"),
  ];
  await appendSessionEntriesAtomic(sessionFile, { sessionId: "sess-1", cwd: tempRoot }, initialEntries);

  const handlers = new Map();
  const sentEvents = [];
  let loadedEntries = [...initialEntries];
  let currentLeafId = "b2";

  const fakeBackend = {
    async command(payload) {
      if (payload.type === "get_state") {
        return { sessionId: "sess-1", sessionFile, isStreaming: false, isCompacting: false };
      }
      if (payload.type === "get_entries") {
        return { entries: loadedEntries, leafId: currentLeafId };
      }
      if (payload.type === "switch_session") {
        const raw = await fsp.readFile(payload.sessionPath, "utf8");
        const parsed = raw.trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.type !== "session");
        loadedEntries = parsed;
        currentLeafId = parsed.at(-1)?.id ?? null;
        return { cancelled: false };
      }
      return {};
    },
  };

  const fakeRecord = {
    closed: false,
    config: { cwd: tempRoot },
    backend: fakeBackend,
    window: {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => sentEvents.push({ channel, payload }),
      },
    },
  };

  const domain = installBranchDagDomain({
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      removeHandler: (channel) => handlers.delete(channel),
    },
    recordForEvent: () => fakeRecord,
    ensureBackend: () => fakeBackend,
    getWorkbench: () => null,
    getWorkbenchRuntime: () => null,
    isShuttingDown: () => false,
  });

  try {
    const inspected = await handlers.get("branch-dag:inspect")({});
    assert.equal(inspected.branchCount, 2);
    assert.equal(inspected.activeLeafId, "b2");

    const switched = await handlers.get("branch-dag:switch")({}, "b1");
    assert.equal(switched.ok, true);
    assert.equal(switched.activeLeafId, "b1");
    assert.ok(sentEvents.some((e) => e.channel === "branch-dag:changed" && e.payload.reason === "switch"));

    const compared = await handlers.get("branch-dag:compare")({}, { leftNodeId: "b1", rightNodeId: "b2" });
    assert.equal(compared.ok, true);
    assert.equal(compared.lcaNodeId, "u1");
    assert.ok(compared.stats.addedLines >= 1 && compared.stats.removedLines >= 1);

    await assert.rejects(() => handlers.get("branch-dag:prune")({}, "b1"), /branch_dag_cannot_prune_active/);
    const pruned = await handlers.get("branch-dag:prune")({}, "b2");
    assert.equal(pruned.ok, true);
    assert.equal(pruned.tree.branchCount, 1);
  } finally {
    domain.dispose();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
