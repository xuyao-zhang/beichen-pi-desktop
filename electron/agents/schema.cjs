"use strict";

const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MODEL_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const PERMISSION_ORDER = Object.freeze(["plan", "manual", "accept-edits", "auto"]);
const PERMISSION_SET = new Set(PERMISSION_ORDER);
const MEMORY_SCOPES = new Set(["none", "project", "global", "all"]);
const AGENT_SCOPES = new Set(["builtin", "user", "project"]);
const ICON_SET = new Set([
  "compass",
  "shield",
  "search",
  "check-circle",
  "bot",
  "code",
  "sparkles",
  "terminal",
  "cpu",
  "layers",
]);
const COLOR_SET = new Set(["accent", "good", "wait", "fail", "muted"]);

const KNOWN_TOOLS = Object.freeze([
  "read",
  "grep",
  "find",
  "ls",
  "apply_patch",
  "beichen_powershell",
  "web_search",
  "fetch",
  "publish_artifact",
  "read_artifact",
  "request_decision",
  "finish_task",
]);
const KNOWN_TOOL_SET = new Set(KNOWN_TOOLS);
const WRITE_TOOLS = new Set(["apply_patch", "beichen_powershell"]);

const BUILTIN_AGENTS = Object.freeze([
  Object.freeze({
    id: "architect",
    scope: "builtin",
    name: "System Architect",
    nameZh: "系统架构师",
    description: "Designs modular architectures, migration plans, and interface contracts without editing files.",
    descriptionZh: "负责模块化架构设计、迁移方案与接口契约梳理，只读不改文件。",
    systemPrompt: [
      "You are the System Architect persona for Beichen Pi.",
      "Inspect the repository structure, contracts, dependencies, and constraints before proposing a design.",
      "Output concrete module boundaries, data flows, failure modes, and a phased verification plan.",
      "Stay strictly read-only: never attempt to modify files or bypass policy ceilings.",
    ].join("\n"),
    icon: "compass",
    color: "accent",
    model: null,
    allowedTools: Object.freeze(["read", "grep", "find", "ls", "publish_artifact", "read_artifact", "request_decision", "finish_task"]),
    permissionCeiling: "plan",
    memoryScope: "all",
    tags: Object.freeze(["architecture", "planning", "read-only"]),
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
  }),
  Object.freeze({
    id: "security-auditor",
    scope: "builtin",
    name: "Security Auditor",
    nameZh: "安全审计员",
    description: "Audits trust boundaries, IPC validation, path containment, CSP/sandbox rules, and command safety.",
    descriptionZh: "专注信任边界、IPC 参数校验、路径隔离、沙箱策略与命令执行安全审计。",
    systemPrompt: [
      "You are the Security Auditor persona for Beichen Pi.",
      "Examine trust gates, IPC inputs, filesystem containment, symlink handling, CSP/sandbox policies, and subprocess invocations.",
      "Report only evidence-backed findings with exact file paths, severity, exploit path, and concrete remediation steps.",
      "Operate strictly read-only within the workspace.",
    ].join("\n"),
    icon: "shield",
    color: "wait",
    model: null,
    allowedTools: Object.freeze(["read", "grep", "find", "ls", "publish_artifact", "read_artifact", "request_decision", "finish_task"]),
    permissionCeiling: "plan",
    memoryScope: "project",
    tags: Object.freeze(["security", "audit", "trust"]),
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
  }),
  Object.freeze({
    id: "deep-researcher",
    scope: "builtin",
    name: "Deep Researcher",
    nameZh: "深度研究员",
    description: "Performs cross-file archaeology, symbol tracing, and technical synthesis with cited evidence.",
    descriptionZh: "跨文件代码溯源、符号链路追踪与技术方案综合研判，所有结论均附带源码出处。",
    systemPrompt: [
      "You are the Deep Researcher persona for Beichen Pi.",
      "Trace execution flows end-to-end across renderer, preload, and main processes before drawing conclusions.",
      "Cite exact file paths and symbols for every claim, call out unknowns explicitly, and produce structured findings.",
    ].join("\n"),
    icon: "search",
    color: "muted",
    model: null,
    allowedTools: Object.freeze(["read", "grep", "find", "ls", "web_search", "fetch", "publish_artifact", "read_artifact", "finish_task"]),
    permissionCeiling: "plan",
    memoryScope: "all",
    tags: Object.freeze(["research", "analysis", "tracing"]),
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
  }),
  Object.freeze({
    id: "qa-reviewer",
    scope: "builtin",
    name: "QA Reviewer",
    nameZh: "质量审查员",
    description: "Verifies edge cases, writes targeted regression tests, and checks builds in an isolated worktree.",
    descriptionZh: "排查边界缺陷、补充针对性回归测试，并在隔离工作树中执行构建与验收验证。",
    systemPrompt: [
      "You are the QA Reviewer persona for Beichen Pi.",
      "Check acceptance criteria, boundary conditions, theme/locale parity, and regression risks.",
      "Write minimal, deterministic tests and verify them with actual command runs inside the isolated worktree.",
    ].join("\n"),
    icon: "check-circle",
    color: "good",
    model: null,
    allowedTools: Object.freeze(["read", "grep", "find", "ls", "apply_patch", "beichen_powershell", "publish_artifact", "read_artifact", "finish_task"]),
    permissionCeiling: "accept-edits",
    memoryScope: "project",
    tags: Object.freeze(["qa", "testing", "verification"]),
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
  }),
]);

const BUILTIN_AGENT_IDS = new Set(BUILTIN_AGENTS.map((agent) => agent.id));

function issue(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function slugifyAgentId(value) {
  if (typeof value !== "string") return "";
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return AGENT_ID_RE.test(normalized) ? normalized : "";
}

function normalizePermissionCeiling(value) {
  if (value === undefined || value === null || value === "") return "manual";
  const raw = String(value).trim();
  if (raw === "default") return "manual";
  if (raw === "acceptEdits") return "accept-edits";
  if (raw === "bypass") return "auto";
  if (!PERMISSION_SET.has(raw)) {
    throw issue("agent_invalid_permission_ceiling", `Invalid permission ceiling: ${raw}`);
  }
  return raw;
}

/**
 * Clamps a requested agent permission ceiling so it NEVER exceeds the active
 * session's permission mode.
 */
function clampPermissionCeiling(requestedCeiling, activeSessionMode) {
  const requested = normalizePermissionCeiling(requestedCeiling);
  if (!activeSessionMode) return requested;
  const normalizedActive = activeSessionMode === "bypass"
    ? "auto"
    : normalizePermissionCeiling(activeSessionMode);
  const reqIdx = PERMISSION_ORDER.indexOf(requested);
  const actIdx = PERMISSION_ORDER.indexOf(normalizedActive);
  if (reqIdx === -1 || actIdx === -1) return "plan";
  return PERMISSION_ORDER[Math.min(reqIdx, actIdx)];
}

function normalizeMemoryScope(value) {
  if (value === undefined || value === null || value === "") return "project";
  const raw = String(value).trim();
  if (!MEMORY_SCOPES.has(raw)) {
    throw issue("agent_invalid_memory_scope", `Invalid memory scope: ${raw}`);
  }
  return raw;
}

function normalizeModel(input) {
  const candidate = input?.model !== undefined ? input.model : input?.modelOverride;
  if (candidate === undefined || candidate === null || candidate === "") return null;
  if (typeof candidate !== "object" || Array.isArray(candidate)) {
    throw issue("agent_invalid_model", "Invalid agent model configuration");
  }
  const provider = typeof candidate.provider === "string" ? candidate.provider.trim() : "";
  const modelId = typeof candidate.modelId === "string" ? candidate.modelId.trim() : "";
  if (!provider && !modelId) return null;
  if (!MODEL_TOKEN_RE.test(provider) || !modelId || modelId.length > 240 || modelId.startsWith("-") || /[\x00-\x1f]/.test(modelId)) {
    throw issue("agent_invalid_model", "Invalid agent model provider or modelId");
  }
  const rawThinking = candidate.thinkingLevel ?? input?.thinkingLevel;
  const thinkingLevel = rawThinking !== undefined && rawThinking !== "" ? String(rawThinking).trim() : undefined;
  if (thinkingLevel !== undefined && !THINKING_LEVELS.has(thinkingLevel)) {
    throw issue("agent_invalid_thinking_level", `Invalid thinking level: ${thinkingLevel}`);
  }
  return {
    provider,
    modelId,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

function normalizeAllowedTools(value, permissionCeiling) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw issue("agent_invalid_tools", "allowedTools must be an array");
  }
  const seen = new Set();
  const list = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const tool = item.trim();
    if (!tool || tool.length > 64 || !/^[a-z0-9_-]+$/i.test(tool)) {
      throw issue("agent_invalid_tools", `Invalid tool name: ${item}`);
    }
    if (permissionCeiling === "plan" && WRITE_TOOLS.has(tool)) {
      continue;
    }
    if (!seen.has(tool)) {
      seen.add(tool);
      list.push(tool);
    }
  }
  return list.slice(0, 32);
}

function normalizeTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw issue("agent_invalid_tags", "tags must be an array");
  const seen = new Set();
  const tags = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (!tag) continue;
    const clipped = tag.slice(0, 32);
    const key = clipped.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(clipped);
    }
    if (tags.length >= 12) break;
  }
  return tags;
}

function normalizeAgentProfile(input, { defaultScope = "user", allowBuiltin = false, now = Date.now() } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw issue("agent_invalid_profile", "Agent profile must be an object");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) {
    throw issue("agent_invalid_name", "Agent name must be 1-80 characters");
  }
  const nameZh = typeof input.nameZh === "string" && input.nameZh.trim()
    ? input.nameZh.trim().slice(0, 80)
    : undefined;
  const description = typeof input.description === "string"
    ? input.description.trim().slice(0, 400)
    : "";
  const descriptionZh = typeof input.descriptionZh === "string" && input.descriptionZh.trim()
    ? input.descriptionZh.trim().slice(0, 400)
    : undefined;
  const systemPrompt = typeof input.systemPrompt === "string" ? input.systemPrompt.trim() : "";
  if (!systemPrompt || systemPrompt.length > 32_000 || systemPrompt.includes("\0")) {
    throw issue("agent_invalid_prompt", "Agent systemPrompt must be 1-32000 characters");
  }

  const rawId = typeof input.id === "string" && input.id.trim()
    ? input.id.trim().toLowerCase()
    : slugifyAgentId(name);
  if (!rawId || !AGENT_ID_RE.test(rawId)) {
    throw issue("agent_invalid_id", "Agent id must match [a-z0-9][a-z0-9_-]{0,63}");
  }

  const scope = input.scope === undefined ? defaultScope : String(input.scope).trim();
  if (!AGENT_SCOPES.has(scope) || (scope === "builtin" && !allowBuiltin)) {
    throw issue("agent_invalid_scope", `Invalid agent scope: ${scope}`);
  }

  const permissionCeiling = normalizePermissionCeiling(input.permissionCeiling);
  const memoryScope = normalizeMemoryScope(input.memoryScope);
  const model = normalizeModel(input);
  const allowedTools = normalizeAllowedTools(input.allowedTools, permissionCeiling);
  const tags = normalizeTags(input.tags);
  const icon = typeof input.icon === "string" && ICON_SET.has(input.icon.trim())
    ? input.icon.trim()
    : "bot";
  const color = typeof input.color === "string" && COLOR_SET.has(input.color.trim())
    ? input.color.trim()
    : "accent";
  const createdAt = Number.isSafeInteger(input.createdAt) && input.createdAt > 0 ? input.createdAt : now;
  const updatedAt = Number.isSafeInteger(input.updatedAt) && input.updatedAt > 0 ? input.updatedAt : now;

  return {
    id: rawId,
    scope,
    name,
    ...(nameZh ? { nameZh } : {}),
    description,
    ...(descriptionZh ? { descriptionZh } : {}),
    systemPrompt,
    icon,
    color,
    model,
    ...(allowedTools !== undefined ? { allowedTools } : {}),
    permissionCeiling,
    memoryScope,
    tags,
    createdAt,
    updatedAt,
  };
}

/**
 * Derives the safe Mission execution role ("planner" | "reviewer" | "executor")
 * for a custom agent persona without ever elevating past its permissionCeiling
 * or allowedTools.
 */
function missionRoleForAgent(profile) {
  if (!profile) return "reviewer";
  const ceiling = normalizePermissionCeiling(profile.permissionCeiling);
  if (ceiling === "plan") return "planner";
  const tools = Array.isArray(profile.allowedTools) ? profile.allowedTools : null;
  const allowsWrite = tools === null ? true : tools.includes("apply_patch");
  if ((ceiling === "accept-edits" || ceiling === "auto") && allowsWrite) {
    return "executor";
  }
  return "reviewer";
}

function cloneBuiltinAgents() {
  return BUILTIN_AGENTS.map((agent) => ({
    ...agent,
    allowedTools: agent.allowedTools ? [...agent.allowedTools] : undefined,
    tags: agent.tags ? [...agent.tags] : [],
    model: agent.model ? { ...agent.model } : null,
  }));
}

module.exports = {
  AGENT_ID_RE,
  PERMISSION_ORDER,
  PERMISSION_SET,
  MEMORY_SCOPES,
  KNOWN_TOOLS,
  KNOWN_TOOL_SET,
  WRITE_TOOLS,
  ICON_SET,
  COLOR_SET,
  BUILTIN_AGENTS,
  BUILTIN_AGENT_IDS,
  slugifyAgentId,
  normalizePermissionCeiling,
  clampPermissionCeiling,
  normalizeMemoryScope,
  normalizeModel,
  normalizeAllowedTools,
  normalizeAgentProfile,
  missionRoleForAgent,
  cloneBuiltinAgents,
};
