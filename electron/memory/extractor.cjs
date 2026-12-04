"use strict";

const path = require("node:path");
const { normalizeTags, normalizeTitle } = require("./store.cjs");

const MIN_STATEMENT_LEN = 12;
const MAX_STATEMENT_LEN = 600;
const MAX_TITLE_LEN = 96;
const MAX_CANDIDATES = 8;

/**
 * Conservative, zero-hallucination rule patterns for explicit durable memories.
 * Only triggers on explicit user/project directives, architecture conventions,
 * decisions, preferences, or pitfall warnings.
 */
const EXTRACTION_RULES = [
  {
    name: "explicit-remember-zh",
    pattern: /^(?:请记住|记住|长期记忆|以后都|以后请|默认使用|偏好)[:：\s]+(.+)$/i,
    kind: "preference",
    tier: "semantic",
    confidence: 0.92,
    preferGlobal: true,
    tags: ["preference"],
  },
  {
    name: "explicit-remember-en",
    pattern: /^(?:remember(?:\s+that)?|always\s+remember|preference|my\s+preference\s+is)[:\s]+(.+)$/i,
    kind: "preference",
    tier: "semantic",
    confidence: 0.92,
    preferGlobal: true,
    tags: ["preference"],
  },
  {
    name: "architecture-zh",
    pattern: /^(?:架构约定|项目架构|架构|技术栈|项目约定|约定|规范)[:：\s]+(.+)$/i,
    kind: "architecture",
    tier: "semantic",
    confidence: 0.88,
    preferGlobal: false,
    tags: ["architecture", "convention"],
  },
  {
    name: "architecture-en",
    pattern: /^(?:architecture|convention|project\s+convention|stack|invariant)[:\s]+(.+)$/i,
    kind: "architecture",
    tier: "semantic",
    confidence: 0.88,
    preferGlobal: false,
    tags: ["architecture", "convention"],
  },
  {
    name: "decision-zh",
    pattern: /^(?:决定|最终决定|最终方案|架构决策|决策)[:：\s]+(.+)$/i,
    kind: "decision",
    tier: "episodic",
    confidence: 0.88,
    preferGlobal: false,
    tags: ["decision"],
  },
  {
    name: "decision-en",
    pattern: /^(?:decision|we\s+decided(?:\s+to)?|decided\s+to|adr)[:\s]+(.+)$/i,
    kind: "decision",
    tier: "episodic",
    confidence: 0.88,
    preferGlobal: false,
    tags: ["decision"],
  },
  {
    name: "pitfall-zh",
    pattern: /^(?:踩坑|注意坑|避坑|禁忌|禁止|警告|不要直接)[:：\s]+(.+)$/i,
    kind: "pitfall",
    tier: "episodic",
    confidence: 0.87,
    preferGlobal: false,
    tags: ["pitfall"],
  },
  {
    name: "pitfall-en",
    pattern: /^(?:pitfall|gotcha|warning|never\s+use|do\s+not\s+use|avoid\s+using)[:\s]+(.+)$/i,
    kind: "pitfall",
    tier: "episodic",
    confidence: 0.87,
    preferGlobal: false,
    tags: ["pitfall"],
  },
  {
    name: "always-never-en",
    pattern: /^((?:always|never)\s+(?:use|run|prefer|keep|avoid|commit|write)\s+.+)$/i,
    kind: "preference",
    tier: "semantic",
    confidence: 0.84,
    preferGlobal: false,
    tags: ["rule"],
  },
  {
    name: "must-forbid-zh",
    pattern: /^((?:必须使用|禁止使用|始终使用|永远不要|切勿).+)$/i,
    kind: "decision",
    tier: "semantic",
    confidence: 0.85,
    preferGlobal: false,
    tags: ["rule"],
  },
];

function stripMarkdownPrefix(line) {
  return String(line || "")
    .trim()
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+|>\s+|#{1,6}\s+)/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

function deriveTitle(statement, kind) {
  const cleaned = statement.replace(/\s+/g, " ").trim();
  // Prefer clause before first sentence terminator / semicolon / dash separator
  const firstClause = cleaned.split(/[。！？!?\n;；]/)[0]?.trim() || cleaned;
  if (firstClause.length <= MAX_TITLE_LEN) return firstClause;
  const shortened = firstClause.slice(0, MAX_TITLE_LEN - 1).trim();
  return `${shortened}…`;
}

function deriveTags(statement, baseTags) {
  const found = [...(baseTags || [])];
  const lower = statement.toLowerCase();
  const keywordTags = [
    "typescript", "react", "electron", "sqlite", "fts5", "vite", "powershell",
    "sandbox", "css", "git", "python", "rust", "go", "node", "test", "security",
    "ipc", "preload", "bundle", "zh", "en",
  ];
  for (const kw of keywordTags) {
    if (new RegExp(`\\b${kw}\\b`, "i").test(lower)) found.push(kw);
  }
  return normalizeTags(found);
}

function inferScope(statement, rule, cwd, explicitScope) {
  if (explicitScope === "global" || explicitScope === "project") {
    return explicitScope === "project" && (!cwd || !path.isAbsolute(cwd)) ? "global" : explicitScope;
  }
  const hasCwd = typeof cwd === "string" && path.isAbsolute(cwd);
  if (!hasCwd) return "global";
  if (/(?:所有项目|全局|跨项目|globally|across all projects|always reply in|默认用中文|默认英文)/i.test(statement)) {
    return "global";
  }
  if (/(?:本项目|当前项目|仓库|worktree|this repo|this project|this codebase)/i.test(statement)) {
    return "project";
  }
  return rule.preferGlobal ? "global" : "project";
}

/**
 * Extracts conservative, high-signal durable memory candidates from text.
 * Never fabricates information not literally present in `text`.
 */
function extractDurableMemories({ text, cwd, sessionId, scope } = {}) {
  if (typeof text !== "string" || !text.trim()) return [];

  // Skip fenced code blocks so code comments/strings aren't misread as user directives.
  const withoutCode = text.replace(/```[\s\S]*?```/g, "\n");
  const lines = withoutCode.split(/\r?\n/);

  const seenTitles = new Set();
  const candidates = [];

  for (const rawLine of lines) {
    const line = stripMarkdownPrefix(rawLine);
    if (line.length < MIN_STATEMENT_LEN) continue;
    // Skip questions — questions are not durable facts/decisions.
    if (/[?？]$/.test(line)) continue;

    for (const rule of EXTRACTION_RULES) {
      const match = rule.pattern.exec(line);
      if (!match) continue;
      const body = (match[1] || "").trim().slice(0, MAX_STATEMENT_LEN);
      if (body.length < MIN_STATEMENT_LEN) break;

      const title = deriveTitle(body, rule.kind);
      const norm = normalizeTitle(title);
      if (!norm || seenTitles.has(norm)) break;
      seenTitles.add(norm);

      const resolvedScope = inferScope(body, rule, cwd, scope);
      candidates.push({
        scope: resolvedScope,
        ...(resolvedScope === "project" && cwd ? { cwd } : {}),
        tier: rule.tier,
        kind: rule.kind,
        title,
        content: body,
        tags: deriveTags(body, rule.tags),
        confidence: rule.confidence,
        pinned: false,
        ...(sessionId ? { sourceSessionId: String(sessionId) } : {}),
      });
      break;
    }

    if (candidates.length >= MAX_CANDIDATES) break;
  }

  return candidates;
}

function persistExtractedMemories(store, input = {}) {
  const candidates = extractDurableMemories(input);
  const saved = [];
  for (const candidate of candidates) {
    saved.push(store.save(candidate));
  }
  return saved;
}

module.exports = {
  extractDurableMemories,
  persistExtractedMemories,
};
