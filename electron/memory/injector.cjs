"use strict";

const DEFAULT_MAX_TOKENS = 900;
const MIN_MAX_TOKENS = 120;
const MAX_MAX_TOKENS = 4_000;
const MAX_INJECTED_NODES = 16;

const TIER_WEIGHT = Object.freeze({
  semantic: 8,
  episodic: 5,
  working: 3,
});

const KIND_WEIGHT = Object.freeze({
  architecture: 6,
  decision: 6,
  pitfall: 5,
  preference: 5,
  fact: 3,
  entity: 2,
});

/**
 * Bilingual token estimator calibrated for mixed CJK + ASCII/code text.
 * CJK characters average ~1.35 tokens each in modern BPE tokenizers; ASCII averages ~0.25 tokens/char.
 */
function estimateTokens(text) {
  if (typeof text !== "string" || !text.length) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.35 + other / 4));
}

function clipTextToTokens(text, maxTokens) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean || maxTokens <= 0) return "";
  if (estimateTokens(clean) <= maxTokens) return clean;
  // Binary search longest prefix within maxTokens
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(clean.slice(0, mid) + "…") <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${clean.slice(0, lo).trim()}…` : "";
}

function formatMemoryLine(item, maxLineTokens) {
  const meta = [
    `id:${item.node.id}`,
    item.node.scope,
    item.node.tier || "semantic",
    item.node.kind || "fact",
    ...(item.node.pinned ? ["pinned"] : []),
    `conf:${Number(item.node.confidence).toFixed(2)}`,
    ...(item.via ? [`via:${item.via}`] : []),
  ];
  const prefix = `- [${meta.join(" | ")}] ${item.node.title}: `;
  const tagSuffix = item.node.tags?.length ? ` (tags: ${item.node.tags.slice(0, 5).join(", ")})` : "";
  const full = `${prefix}${item.node.content.replace(/\s+/g, " ").trim()}${tagSuffix}`;
  if (estimateTokens(full) <= maxLineTokens) return full;

  const overhead = estimateTokens(prefix + tagSuffix);
  const contentBudget = maxLineTokens - overhead;
  if (contentBudget < 12) return "";
  const clippedContent = clipTextToTokens(item.node.content, contentBudget);
  if (!clippedContent) return "";
  return `${prefix}${clippedContent}${tagSuffix}`;
}

function stripMemoryBlock(systemPrompt) {
  if (typeof systemPrompt !== "string" || !systemPrompt) return "";
  return systemPrompt.replace(/\n*<beichen_memory\b[^>]*>[\s\S]*?<\/beichen_memory>\n*/g, "\n").trimEnd();
}

function appendMemoryBlock(systemPrompt, memoryBlock) {
  const base = stripMemoryBlock(systemPrompt || "");
  if (!memoryBlock || !memoryBlock.trim()) return base;
  return base ? `${base}\n\n${memoryBlock}` : memoryBlock;
}

/**
 * Ranks pinned + high-confidence + FTS5-relevant + 1-hop graph-connected memories across
 * project & global scopes and enforces a strict token budget.
 */
function buildMemoryInjection({
  store,
  cwd,
  query = "",
  prompt = "",
  maxTokens = DEFAULT_MAX_TOKENS,
  tokenBudget,
  scope = "all",
  maxNodes = MAX_INJECTED_NODES,
  includeRelated = true,
  trackRecall = false,
  deterministic = false,
} = {}) {
  const budget = Math.max(
    MIN_MAX_TOKENS,
    Math.min(MAX_MAX_TOKENS, Math.floor(Number(tokenBudget ?? maxTokens) || DEFAULT_MAX_TOKENS)),
  );
  const effectiveQuery = String(query || prompt || "").trim();

  if (!store) {
    return { text: "", tokens: 0, nodeIds: [], budget, items: [], edges: [] };
  }

  const candidateMap = new Map();
  const upsertCandidate = (node, scoreDelta, reason, via = "") => {
    const existing = candidateMap.get(node.id);
    if (existing) {
      existing.score += scoreDelta;
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      if (!existing.via && via) existing.via = via;
      return;
    }
    const tierBonus = TIER_WEIGHT[node.tier] ?? 3;
    const kindBonus = KIND_WEIGHT[node.kind] ?? 2;
    const scopeBonus = node.scope === "project" ? 18 : 0;
    const pinnedBonus = node.pinned ? 100 : 0;
    const confidenceBonus = Number(node.confidence || 0.8) * 15;
    // In deterministic mode, avoid Date.now() wall-clock decay jitter so KV-cache prefixes/envelopes stay stable.
    const recencyDays = deterministic ? 0 : Math.max(0, (Date.now() - Number(node.updatedAt || Date.now())) / 86_400_000);
    const recencyBonus = deterministic ? 0 : Math.max(0, 5 - recencyDays * 0.15);
    candidateMap.set(node.id, {
      node,
      score: pinnedBonus + scopeBonus + tierBonus + kindBonus + confidenceBonus + recencyBonus + scoreDelta,
      reasons: [reason],
      via,
    });
  };

  // 1. Pinned + high-priority browse set (always evaluated so pinned items are never missed)
  const browseNodes = store.search({
    query: "",
    cwd,
    scope,
    limit: 32,
    includeRelated: false,
    trackRecall: false,
  });
  for (const node of browseNodes) {
    if (node.pinned) {
      upsertCandidate(node, 15, "pinned");
    } else if (!effectiveQuery) {
      upsertCandidate(node, 2, "baseline");
    }
  }

  // 2. FTS5 query relevance
  const ftsSeedIds = [];
  if (effectiveQuery) {
    const ftsMatches = store.search({
      query: effectiveQuery,
      cwd,
      scope,
      limit: 16,
      includeRelated: false,
      trackRecall: false,
    });
    ftsMatches.forEach((node, idx) => {
      const rankBonus = Math.max(8, 42 - idx * 3);
      upsertCandidate(node, rankBonus, "fts");
      ftsSeedIds.push(node.id);
    });
  }

  // 3. 1-hop graph expansion from top seeds (pinned + FTS matches)
  const seedIds = Array.from(
    new Set([
      ...ftsSeedIds.slice(0, 6),
      ...browseNodes.filter((n) => n.pinned).slice(0, 4).map((n) => n.id),
    ]),
  );
  let graphEdges = [];
  if (includeRelated && seedIds.length > 0) {
    const related = store.getRelated(seedIds, { cwd, scope, limit: 12 });
    graphEdges = related.edges;
    const seedSet = new Set(seedIds);
    for (const relNode of related.nodes) {
      const edge = (relNode.viaEdges || [])[0];
      const anchorId = edge ? (seedSet.has(edge.sourceId) ? edge.sourceId : edge.targetId) : "";
      const via = edge && anchorId ? `${edge.relation}->${anchorId}` : "related";
      const graphBonus = 14 * Number(relNode.graphWeight || 1);
      upsertCandidate(relNode, graphBonus, "graph", via);
    }
  }

  // 4. Fill fallback baseline if query returned sparse results and room remains
  if (candidateMap.size < 4 && browseNodes.length > 0) {
    for (const node of browseNodes.slice(0, 6)) {
      if (!candidateMap.has(node.id)) {
        upsertCandidate(node, 1, "baseline");
      }
    }
  }

  const ranked = Array.from(candidateMap.values())
    .sort((a, b) => (b.score - a.score) || (b.node.updatedAt - a.node.updatedAt));

  if (!ranked.length) {
    return { text: "", tokens: 0, nodeIds: [], budget, items: [], edges: [] };
  }

  const wrapperOverhead = estimateTokens(
    `<beichen_memory scope="${scope}" count="99" tokens="9999" budget="${budget}">\n\n</beichen_memory>`,
  );
  const availableForLines = Math.max(0, budget - wrapperOverhead);
  const lines = [];
  const selected = [];
  let usedLineTokens = 0;

  for (const candidate of ranked) {
    if (selected.length >= maxNodes) break;
    const remaining = availableForLines - usedLineTokens;
    if (remaining < 24) break;
    const line = formatMemoryLine(candidate, remaining);
    if (!line) continue;
    const lineTokens = estimateTokens(line + "\n");
    if (usedLineTokens + lineTokens > availableForLines) continue;
    lines.push(line);
    usedLineTokens += lineTokens;
    selected.push({
      id: candidate.node.id,
      title: candidate.node.title,
      scope: candidate.node.scope,
      tier: candidate.node.tier,
      kind: candidate.node.kind,
      pinned: candidate.node.pinned,
      confidence: candidate.node.confidence,
      score: Math.round(candidate.score * 10) / 10,
      reasons: candidate.reasons,
      ...(candidate.via ? { via: candidate.via } : {}),
      tokens: lineTokens,
    });
  }

  if (!lines.length) {
    return { text: "", tokens: 0, nodeIds: [], budget, items: [], edges: [] };
  }

  const selectedIds = selected.map((item) => item.id);
  const scopeLabel = selected.some((i) => i.scope === "project") && selected.some((i) => i.scope === "global")
    ? "project+global"
    : selected[0].scope;
  const draftHeader = `<beichen_memory scope="${scopeLabel}" count="${selected.length}" tokens="0" budget="${budget}">`;
  const footer = "</beichen_memory>";
  const body = lines.join("\n");
  const preliminaryTokens = estimateTokens(`${draftHeader}\n${body}\n${footer}`);
  const finalText = `<beichen_memory scope="${scopeLabel}" count="${selected.length}" tokens="${preliminaryTokens}" budget="${budget}">\n${body}\n${footer}`;
  const finalTokens = estimateTokens(finalText);

  if (trackRecall && selectedIds.length > 0) {
    try {
      store.recordRecall(selectedIds);
    } catch {
      // Recall stats update never blocks turn injection.
    }
  }

  const selectedSet = new Set(selectedIds);
  const includedEdges = store.listEdgesForIds(selectedIds).length
    ? store.listEdgesForIds(selectedIds)
    : graphEdges.filter((e) => selectedSet.has(e.sourceId) && selectedSet.has(e.targetId));

  return {
    text: finalText,
    tokens: finalTokens,
    nodeIds: selectedIds,
    budget,
    items: selected,
    edges: includedEdges,
  };
}

module.exports = {
  DEFAULT_MAX_TOKENS,
  estimateTokens,
  clipTextToTokens,
  stripMemoryBlock,
  appendMemoryBlock,
  buildMemoryInjection,
};
