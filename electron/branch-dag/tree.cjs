"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { textParts } = require("../workbench/sessions.cjs");

const VISIBLE_MESSAGE_ROLES = new Set(["user", "assistant", "bashExecution"]);
const CUSTOM_BRANCH_HEAD = "beichen-branch-head";
const CUSTOM_BRANCH_PRUNE = "beichen-branch-prune";
const CUSTOM_ARENA_META = "beichen-arena-meta";
const SAFE_NODE_ID = /^[A-Za-z0-9_.:-]{1,180}$/;

function isLocalEndpoint(baseUrl) {
  if (!baseUrl || typeof baseUrl !== "string") return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
    if (host.endsWith(".local") || host.endsWith(".localhost")) return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    const match172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
    if (match172) {
      const second = Number(match172[1]);
      if (second >= 16 && second <= 31) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function conciseSnippet(text, maxLength = 140) {
  return String(text || "")
    .slice(0, maxLength * 4)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function entryFullText(entry) {
  if (!entry || typeof entry !== "object") return "";
  if (entry.type === "message") {
    const msg = entry.message || {};
    if (msg.role === "bashExecution") {
      return [msg.command, msg.output].filter((v) => typeof v === "string" && v).join("\n");
    }
    const joined = textParts(msg.content).join("\n").trim();
    if (joined) return joined;
    if (Array.isArray(msg.content)) {
      const toolCalls = msg.content.filter((b) => b?.type === "toolCall" && b?.name).map((b) => b.name);
      if (toolCalls.length) return `[tool: ${toolCalls.join(", ")}]`;
    }
    return "";
  }
  if (entry.type === "custom_message") {
    return textParts(entry.content).join("\n").trim();
  }
  if (entry.type === "compaction" || entry.type === "branch_summary") {
    return typeof entry.summary === "string" ? entry.summary : "";
  }
  return "";
}

function isVisibleConversationEntry(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id) return false;
  if (entry.type === "message") {
    if (entry.message?.excludeFromContext) return false;
    return VISIBLE_MESSAGE_ROLES.has(entry.message?.role);
  }
  if (entry.type === "custom_message") return entry.display !== false;
  if (entry.type === "compaction" || entry.type === "branch_summary") return true;
  return false;
}

function parseTimestampMs(entry) {
  if (entry?.type === "message" && typeof entry.message?.timestamp === "number" && Number.isFinite(entry.message.timestamp)) {
    return entry.message.timestamp;
  }
  const parsed = typeof entry?.timestamp === "string" ? Date.parse(entry.timestamp) : Number(entry?.timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function classifyRuntimeKind(provider, baseUrl, localProviders) {
  if (baseUrl && isLocalEndpoint(baseUrl)) return "local";
  if (typeof provider === "string" && localProviders && localProviders.has(provider)) return "local";
  if (typeof provider === "string" && /^(ollama|lmstudio|llama-?cpp|vllm|sglang|local)/i.test(provider)) return "local";
  if (provider) return "cloud";
  return "unknown";
}

function resolveRawAncestry(byId, startId) {
  const pathIds = new Set();
  let cur = startId;
  let guard = 0;
  while (typeof cur === "string" && cur && byId.has(cur) && !pathIds.has(cur) && guard++ < 100_000) {
    pathIds.add(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return pathIds;
}

function nearestVisibleAncestor(byId, visibleSet, startId) {
  const seen = new Set();
  let cur = startId;
  while (typeof cur === "string" && cur && byId.has(cur) && !seen.has(cur)) {
    if (visibleSet.has(cur)) return cur;
    seen.add(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return null;
}

/**
 * Pure, read-only composition of Pi's native JSONL entry tree + SQLite file checkpoints
 * + optional related forked sessions into a clean navigable Branch DAG.
 */
function buildBranchDag({
  sessionId = null,
  sessionFile = null,
  entries = [],
  leafId = null,
  checkpoints = [],
  relatedSessions = [],
  localProviders = new Set(),
} = {}) {
  const rawEntries = Array.isArray(entries)
    ? entries.filter((e) => e && typeof e === "object" && typeof e.id === "string" && e.id && e.type !== "session")
    : [];

  const checkpointList = Array.isArray(checkpoints) ? checkpoints.filter((c) => c && typeof c.id === "string") : [];

  const byId = new Map();
  const labelsByTarget = new Map();
  const arenaMetaByTarget = new Map();
  const prunedRawIds = new Set();
  let lastEntryId = null;

  for (const entry of rawEntries) {
    byId.set(entry.id, entry);
    lastEntryId = entry.id;
    if (entry.type === "label" && typeof entry.targetId === "string") {
      if (entry.label) labelsByTarget.set(entry.targetId, String(entry.label));
      else labelsByTarget.delete(entry.targetId);
    } else if (entry.type === "custom" && entry.customType === CUSTOM_BRANCH_PRUNE) {
      const target = entry.data?.prunedNodeId;
      if (typeof target === "string" && target) prunedRawIds.add(target);
    } else if (entry.type === "custom" && entry.customType === CUSTOM_ARENA_META && entry.data && typeof entry.data === "object") {
      const target = entry.data.targetEntryId;
      if (typeof target === "string" && target) arenaMetaByTarget.set(target, entry.data);
    }
  }

  const effectiveRawLeaf = typeof leafId === "string" && byId.has(leafId) ? leafId : lastEntryId;
  const activeRawPath = resolveRawAncestry(byId, effectiveRawLeaf);

  // Never hide any node on the active path even if an old tombstone referenced it.
  for (const activeId of activeRawPath) {
    prunedRawIds.delete(activeId);
  }

  // Filter out pruned subtrees cleanly.
  const isPruned = (id) => {
    const seen = new Set();
    let cur = id;
    while (typeof cur === "string" && cur && byId.has(cur) && !seen.has(cur)) {
      if (prunedRawIds.has(cur)) return true;
      seen.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
    return false;
  };

  // Track model changes along ancestry for fallback model metadata.
  const modelChangeById = new Map();
  for (const entry of rawEntries) {
    if (entry.type === "model_change" && entry.modelId) {
      modelChangeById.set(entry.id, { provider: entry.provider || "", modelId: entry.modelId });
    }
  }

  const visibleEntries = rawEntries.filter((entry) => isVisibleConversationEntry(entry) && !isPruned(entry.id));
  const visibleSet = new Set(visibleEntries.map((entry) => entry.id));

  // Map each checkpoint to its owning visible DAG node.
  const checkpointByVisibleId = new Map();
  for (const cp of checkpointList) {
    let targetVisible = null;
    if (typeof cp.entryId === "string" && cp.entryId) {
      targetVisible = nearestVisibleAncestor(byId, visibleSet, cp.entryId);
    }
    if (!targetVisible && visibleEntries.length > 0) {
      targetVisible = visibleEntries[0].id;
    }
    if (targetVisible) {
      const existing = checkpointByVisibleId.get(targetVisible);
      if (!existing || (cp.createdAt || 0) >= (existing.createdAt || 0)) {
        checkpointByVisibleId.set(targetVisible, cp);
      }
    }
  }

  const nodesById = new Map();
  const orderedIds = [];

  const inferModel = (entry) => {
    if (entry.type === "message" && entry.message?.role === "assistant") {
      const provider = typeof entry.message.provider === "string" ? entry.message.provider : "";
      const modelId = typeof entry.message.model === "string" ? entry.message.model : "";
      if (modelId) return { provider, modelId };
    }
    const seen = new Set();
    let cur = entry.parentId;
    while (typeof cur === "string" && cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const mc = modelChangeById.get(cur);
      if (mc) return mc;
      const ancestor = byId.get(cur);
      if (ancestor?.type === "message" && ancestor.message?.role === "assistant" && ancestor.message.model) {
        return { provider: ancestor.message.provider || "", modelId: ancestor.message.model };
      }
      cur = ancestor?.parentId ?? null;
    }
    return { provider: "", modelId: "" };
  };

  for (const entry of visibleEntries) {
    const parentId = nearestVisibleAncestor(byId, visibleSet, entry.parentId);
    const fullText = entryFullText(entry);
    const role = entry.type === "message" ? (entry.message?.role || "message") : entry.type;
    const { provider, modelId } = inferModel(entry);
    const cp = checkpointByVisibleId.get(entry.id) || null;
    const label = labelsByTarget.get(entry.id) || null;
    const arenaMeta = arenaMetaByTarget.get(entry.id) || null;

    const node = {
      id: entry.id,
      rawEntryId: entry.id,
      parentId,
      sessionId: sessionId || null,
      externalSession: false,
      role,
      snippet: conciseSnippet(fullText || label || role, 140),
      fullText,
      provider: provider || null,
      modelId: modelId || null,
      runtimeKind: classifyRuntimeKind(provider, entry.message?.baseUrl, localProviders),
      timestamp: parseTimestampMs(entry),
      branchLabel: label,
      checkpointId: cp?.id ?? null,
      checkpointReason: cp?.reason ?? null,
      changedFileCount: typeof cp?.fileCount === "number" ? cp.fileCount : 0,
      arenaGroupId: arenaMeta?.arenaGroupId ?? null,
      arenaSide: arenaMeta?.side ?? null,
      arenaRole: arenaMeta?.role ?? null,
      active: activeRawPath.has(entry.id),
      isLeaf: false,
      isForkPoint: false,
      lane: 0,
      depth: 0,
      childrenIds: [],
    };
    nodesById.set(node.id, node);
    orderedIds.push(node.id);
  }

  // Compose related forked/rewound sibling sessions from the same lineage family (read-only).
  const related = Array.isArray(relatedSessions) ? relatedSessions : [];
  for (const rel of related) {
    if (!rel || typeof rel.id !== "string" || !rel.id || rel.id === sessionId || rel.archived) continue;
    const forkAnchorRaw = rel.forkEntryId;
    const anchorVisibleId = forkAnchorRaw && nodesById.has(forkAnchorRaw)
      ? forkAnchorRaw
      : (forkAnchorRaw ? nearestVisibleAncestor(byId, visibleSet, forkAnchorRaw) : null);

    // If related session has divergent entries, attach its divergent tail; otherwise attach one branch node.
    const relEntries = Array.isArray(rel.entries)
      ? rel.entries.filter((e) => isVisibleConversationEntry(e) && !nodesById.has(e.id))
      : [];

    if (relEntries.length > 0) {
      const relById = new Map(relEntries.map((e) => [e.id, e]));
      let prevExternalId = anchorVisibleId;
      for (const relEntry of relEntries) {
        const extId = `session:${rel.id}:${relEntry.id}`;
        if (nodesById.has(extId)) continue;
        let parentId = prevExternalId;
        if (relEntry.parentId && nodesById.has(relEntry.parentId)) {
          parentId = relEntry.parentId;
        } else if (relEntry.parentId && relById.has(relEntry.parentId)) {
          parentId = `session:${rel.id}:${relEntry.parentId}`;
        }
        const fullText = entryFullText(relEntry);
        const role = relEntry.type === "message" ? (relEntry.message?.role || "message") : relEntry.type;
        const provider = relEntry.message?.provider || null;
        const modelId = relEntry.message?.model || null;
        nodesById.set(extId, {
          id: extId,
          rawEntryId: relEntry.id,
          parentId,
          sessionId: rel.id,
          externalSession: true,
          role,
          snippet: conciseSnippet(fullText || rel.title || role, 140),
          fullText,
          provider,
          modelId,
          runtimeKind: classifyRuntimeKind(provider, relEntry.message?.baseUrl, localProviders),
          timestamp: parseTimestampMs(relEntry) || rel.updatedAt || 0,
          branchLabel: rel.title || null,
          checkpointId: null,
          checkpointReason: null,
          changedFileCount: 0,
          arenaGroupId: null,
          arenaSide: null,
          arenaRole: null,
          active: false,
          isLeaf: false,
          isForkPoint: false,
          lane: 0,
          depth: 0,
          childrenIds: [],
        });
        orderedIds.push(extId);
        prevExternalId = extId;
      }
    } else if (anchorVisibleId || orderedIds.length > 0) {
      const extId = `session:${rel.id}`;
      if (!nodesById.has(extId)) {
        nodesById.set(extId, {
          id: extId,
          rawEntryId: rel.leafId || rel.id,
          parentId: anchorVisibleId ?? orderedIds[0] ?? null,
          sessionId: rel.id,
          externalSession: true,
          role: "assistant",
          snippet: conciseSnippet(rel.title || rel.id, 140),
          fullText: rel.title || "",
          provider: null,
          modelId: null,
          runtimeKind: "unknown",
          timestamp: rel.updatedAt || 0,
          branchLabel: rel.title || null,
          checkpointId: null,
          checkpointReason: null,
          changedFileCount: 0,
          arenaGroupId: null,
          arenaSide: null,
          arenaRole: null,
          active: false,
          isLeaf: false,
          isForkPoint: false,
          lane: 0,
          depth: 0,
          childrenIds: [],
        });
        orderedIds.push(extId);
      }
    }
  }

  // Link childrenIds.
  const roots = [];
  for (const id of orderedIds) {
    const node = nodesById.get(id);
    if (node.parentId && nodesById.has(node.parentId)) {
      nodesById.get(node.parentId).childrenIds.push(id);
    } else {
      node.parentId = null;
      roots.push(id);
    }
  }

  // Resolve active visible leaf.
  const activeVisibleLeafId = effectiveRawLeaf ? nearestVisibleAncestor(byId, visibleSet, effectiveRawLeaf) : null;

  // Assign lanes (0 = active spine, >= 1 = sibling branches) and topological depths.
  let nextFreeLane = 1;
  const visited = new Set();

  const assignLayout = (startId, startLane, startDepth) => {
    const stack = [{
      nodeId: startId,
      lane: startLane,
      depth: startDepth,
      phase: "enter",
      node: null,
      children: null,
      childIndex: 0,
      firstChildAssignedSameLane: false,
    }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame.phase === "enter") {
        if (visited.has(frame.nodeId)) { stack.pop(); continue; }
        visited.add(frame.nodeId);
        const node = nodesById.get(frame.nodeId);
        if (!node) { stack.pop(); continue; }
        node.lane = node.active ? 0 : frame.lane;
        node.depth = frame.depth;
        node.isLeaf = node.childrenIds.length === 0;
        node.isForkPoint = node.childrenIds.length > 1;

        // Order children so the active child continues in the same lane (lane 0),
        // and inactive siblings fan out into distinct lanes.
        const sortedChildren = [...node.childrenIds].sort((a, b) => {
          const na = nodesById.get(a);
          const nb = nodesById.get(b);
          if (na.active !== nb.active) return na.active ? -1 : 1;
          return (na.timestamp || 0) - (nb.timestamp || 0);
        });
        node.childrenIds = sortedChildren;
        frame.node = node;
        frame.children = sortedChildren;
        frame.phase = "children";
      }

      if (frame.childIndex >= frame.children.length) {
        stack.pop();
        continue;
      }
      const childId = frame.children[frame.childIndex++];
      const child = nodesById.get(childId);
      if (!child) continue;
      let childLane;
      if (child.active) {
        childLane = 0;
        frame.firstChildAssignedSameLane = true;
      } else if (!frame.firstChildAssignedSameLane && !frame.node.active) {
        childLane = frame.node.lane;
        frame.firstChildAssignedSameLane = true;
      } else {
        childLane = nextFreeLane++;
      }
      stack.push({
        nodeId: childId,
        lane: childLane,
        depth: frame.depth + 1,
        phase: "enter",
        node: null,
        children: null,
        childIndex: 0,
        firstChildAssignedSameLane: false,
      });
    }
  };

  const sortedRoots = [...roots].sort((a, b) => {
    const na = nodesById.get(a);
    const nb = nodesById.get(b);
    if (na.active !== nb.active) return na.active ? -1 : 1;
    return (na.timestamp || 0) - (nb.timestamp || 0);
  });

  for (let i = 0; i < sortedRoots.length; i++) {
    const rootId = sortedRoots[i];
    const rootNode = nodesById.get(rootId);
    assignLayout(rootId, rootNode.active ? 0 : (i === 0 ? 0 : nextFreeLane++), 0);
  }

  // Produce topological DFS list (active spine first) and SVG edges.
  const nodes = [];
  const edges = [];
  const emitted = new Set();

  const walkEmit = (startId) => {
    const stack = [{ nodeId: startId, phase: "enter", node: null, childIndex: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame.phase === "enter") {
        if (emitted.has(frame.nodeId)) { stack.pop(); continue; }
        emitted.add(frame.nodeId);
        const node = nodesById.get(frame.nodeId);
        if (!node) { stack.pop(); continue; }
        nodes.push(node);
        frame.node = node;
        frame.phase = "children";
      }
      if (frame.childIndex >= frame.node.childrenIds.length) {
        stack.pop();
        continue;
      }
      const childId = frame.node.childrenIds[frame.childIndex++];
      const child = nodesById.get(childId);
      if (!child) continue;
      edges.push({
        fromId: frame.node.id,
        toId: child.id,
        fromLane: frame.node.lane,
        toLane: child.lane,
        active: Boolean(frame.node.active && child.active),
      });
      stack.push({ nodeId: childId, phase: "enter", node: null, childIndex: 0 });
    }
  };

  for (const rootId of sortedRoots) walkEmit(rootId);

  // Build leaf branch summaries.
  const branches = nodes
    .filter((node) => node.isLeaf)
    .map((leaf) => {
      let count = 0;
      let cur = leaf;
      const seen = new Set();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        count++;
        cur = cur.parentId ? nodesById.get(cur.parentId) : null;
      }
      return {
        leafId: leaf.id,
        sessionId: leaf.sessionId,
        externalSession: leaf.externalSession,
        label: leaf.branchLabel || leaf.snippet || leaf.role,
        modelId: leaf.modelId,
        runtimeKind: leaf.runtimeKind,
        updatedAt: leaf.timestamp,
        active: Boolean(leaf.active && leaf.id === activeVisibleLeafId),
        lane: leaf.lane,
        nodeCount: count,
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.updatedAt || 0) - (a.updatedAt || 0));

  const branchCount = branches.length;
  const checkpointCount = checkpointList.length;
  const linear = branchCount <= 1 && checkpointCount === 0;
  const maxLane = nodes.reduce((max, n) => Math.max(max, n.lane), 0);

  return {
    sessionId: sessionId || null,
    sessionFile: sessionFile || null,
    activeLeafId: activeVisibleLeafId,
    rawLeafId: effectiveRawLeaf || null,
    nodes,
    edges,
    branches,
    branchCount,
    checkpointCount,
    maxLane,
    linear,
  };
}

function nodeAncestry(nodesById, targetId) {
  const chain = [];
  const seen = new Set();
  let cur = nodesById.get(targetId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? nodesById.get(cur.parentId) : null;
  }
  return chain.reverse();
}

function diffLinesLcs(leftText, rightText) {
  const left = String(leftText || "").split(/\r?\n/);
  const right = String(rightText || "").split(/\r?\n/);
  const maxCells = 120_000;
  if (left.length * right.length > maxCells) {
    const out = [];
    const maxLen = Math.max(left.length, right.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < left.length && i < right.length && left[i] === right[i]) {
        out.push({ kind: "same", leftLine: i + 1, rightLine: i + 1, text: left[i] });
      } else {
        if (i < left.length) out.push({ kind: "removed", leftLine: i + 1, text: left[i] });
        if (i < right.length) out.push({ kind: "added", rightLine: i + 1, text: right[i] });
      }
    }
    return out;
  }

  const rows = left.length + 1;
  const cols = right.length + 1;
  const dp = new Uint32Array(rows * cols);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      dp[i * cols + j] = left[i] === right[j]
        ? dp[(i + 1) * cols + (j + 1)] + 1
        : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }

  const out = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      out.push({ kind: "same", leftLine: i + 1, rightLine: j + 1, text: left[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      out.push({ kind: "removed", leftLine: i + 1, text: left[i] });
      i++;
    } else {
      out.push({ kind: "added", rightLine: j + 1, text: right[j] });
      j++;
    }
  }
  while (i < left.length) out.push({ kind: "removed", leftLine: i + 1, text: left[i++] });
  while (j < right.length) out.push({ kind: "added", rightLine: j + 1, text: right[j++] });
  return out;
}

function compareBranchTexts(dag, leftNodeId, rightNodeId) {
  const nodesById = new Map((dag?.nodes || []).map((n) => [n.id, n]));
  const leftNode = nodesById.get(leftNodeId);
  const rightNode = nodesById.get(rightNodeId);
  if (!leftNode || !rightNode) {
    throw new Error("branch_dag_compare_node_not_found");
  }

  const leftChain = nodeAncestry(nodesById, leftNodeId);
  const rightChain = nodeAncestry(nodesById, rightNodeId);
  let commonLen = 0;
  while (commonLen < leftChain.length && commonLen < rightChain.length && leftChain[commonLen].id === rightChain[commonLen].id) {
    commonLen++;
  }
  const lcaNodeId = commonLen > 0 ? leftChain[commonLen - 1].id : null;
  const leftDiverged = leftChain.slice(commonLen);
  const rightDiverged = rightChain.slice(commonLen);

  const leftText = (leftDiverged.length ? leftDiverged : [leftNode])
    .map((n) => n.fullText || n.snippet)
    .filter(Boolean)
    .join("\n\n");
  const rightText = (rightDiverged.length ? rightDiverged : [rightNode])
    .map((n) => n.fullText || n.snippet)
    .filter(Boolean)
    .join("\n\n");

  const diffLines = diffLinesLcs(leftText, rightText);
  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  for (const line of diffLines) {
    if (line.kind === "added") addedLines++;
    else if (line.kind === "removed") removedLines++;
    else unchangedLines++;
  }

  return {
    lcaNodeId,
    left: {
      id: leftNode.id,
      label: leftNode.branchLabel || leftNode.snippet,
      modelId: leftNode.modelId,
      text: leftText,
    },
    right: {
      id: rightNode.id,
      label: rightNode.branchLabel || rightNode.snippet,
      modelId: rightNode.modelId,
      text: rightText,
    },
    diffLines,
    stats: { addedLines, removedLines, unchangedLines },
  };
}

function generateEntryId(existingIds = new Set()) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = crypto.randomBytes(4).toString("hex");
    if (!existingIds.has(candidate)) {
      existingIds.add(candidate);
      return candidate;
    }
  }
  return crypto.randomUUID().slice(0, 12);
}

async function appendSessionEntriesAtomic(sessionFile, headerDefaults, newEntries) {
  if (typeof sessionFile !== "string" || !path.isAbsolute(sessionFile)) {
    throw new Error("branch_dag_session_file_invalid");
  }
  const dir = path.dirname(sessionFile);
  await fsp.mkdir(dir, { recursive: true });

  let exists = false;
  let needsLeadingNewline = false;
  try {
    const stat = await fsp.stat(sessionFile);
    exists = stat.isFile() && stat.size > 0;
    if (exists) {
      const handle = await fsp.open(sessionFile, "r");
      try {
        const buf = Buffer.alloc(1);
        await handle.read(buf, 0, 1, stat.size - 1);
        needsLeadingNewline = buf[0] !== 0x0a;
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const lines = [];
  if (!exists) {
    lines.push(JSON.stringify({
      type: "session",
      version: 3,
      id: headerDefaults?.sessionId || crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      cwd: headerDefaults?.cwd || process.cwd(),
    }));
  }
  for (const entry of newEntries) {
    lines.push(JSON.stringify(entry));
  }
  const payload = (needsLeadingNewline ? "\n" : "") + lines.join("\n") + "\n";
  await fsp.appendFile(sessionFile, payload, "utf8");
}

function isSafeNodeId(nodeId) {
  return typeof nodeId === "string" && SAFE_NODE_ID.test(nodeId);
}

module.exports = {
  CUSTOM_BRANCH_HEAD,
  CUSTOM_BRANCH_PRUNE,
  CUSTOM_ARENA_META,
  isLocalEndpoint,
  isSafeNodeId,
  buildBranchDag,
  compareBranchTexts,
  diffLinesLcs,
  generateEntryId,
  appendSessionEntriesAtomic,
};
