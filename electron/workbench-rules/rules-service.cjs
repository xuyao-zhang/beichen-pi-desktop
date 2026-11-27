"use strict";

const { pathKey } = require("../workspace/workspace-paths.cjs");
const { createGlobalRules } = require("./global-rules.cjs");
const { compareText, depthOf, hash, projectCandidates, readRule, workspaceScope } = require("./rule-files.cjs");
const { projectBody, ruleBlock, ruleConflicts } = require("./rule-content.cjs");

const MAX_CONTEXT_BYTES = 32 * 1024;
const MAX_READ_BYTES = 256 * 1024;
const MAX_ISSUES = 128;
const PRIORITY = Object.freeze(["gemini", "claude", "agents", "guardrails"]);
const INTRO = "## Workbench project instructions\n\nApply each instruction only in its indicated scope. Later sources have higher priority when instructions in overlapping scopes differ.\n\n";
const OMISSIONS = "\nSome rule sources could not be loaded. Review the Workbench Rules panel for the affected paths and limits.\n";

function sourceId(file) {
  return `project:${hash(pathKey(file)).slice(0, 32)}`;
}

function sourcePriority(left, right) {
  return (left.origin === "project") - (right.origin === "project") ||
    depthOf(left.scope.directory) - depthOf(right.scope.directory) ||
    PRIORITY.indexOf(left.standard) - PRIORITY.indexOf(right.standard) || left.order - right.order ||
    compareText(left.file ?? left.label, right.file ?? right.label);
}

function globalSource(rule) {
  return {
    id: `global:${rule.id}`, storageId: rule.id, standard: rule.standard, label: rule.label, origin: "global", order: 0,
    state: rule.enabled ? "available" : "disabled", scope: { directory: "", selected: true, targets: [] },
    sha256: rule.sha256, bytes: Buffer.byteLength(rule.content, "utf8"), body: rule.content,
  };
}

async function projectSource(scope, candidate, budget, issues) {
  const image = await readRule(scope.root, candidate.file, budget);
  if (image.state === "missing") return undefined;
  const source = {
    id: sourceId(candidate.file), standard: candidate.standard, file: candidate.file, origin: "project", order: candidate.order,
    scope: { directory: candidate.directory, selected: candidate.selected, targets: candidate.targets }, state: image.state,
    ...(image.sha256 ? { sha256: image.sha256, bytes: image.bytes } : {}),
  };
  if (image.state !== "available") {
    if (image.reason) { source.reason = image.reason; issues.push({ file: candidate.file, reason: image.reason }); }
    return source;
  }
  const parsed = await projectBody(scope, candidate, image, budget, issues);
  if (parsed.targets) source.scope.targets = parsed.targets;
  if (parsed.rulePaths) source.scope.rulePaths = parsed.rulePaths;
  source.state = parsed.state ?? (parsed.reason ? "refused" : "available");
  if (parsed.includes?.length) source.includes = parsed.includes;
  if (parsed.body?.trim()) source.body = parsed.body;
  else if (source.state === "available") source.state = "empty";
  if (parsed.reason) { source.reason = parsed.reason; issues.push({ file: source.file, reason: parsed.reason }); }
  return source;
}

function applyOverrides(sources) {
  const overrideByDirectory = new Map(sources.filter((source) => source.state === "available" && source.standard === "agents" &&
    source.file?.endsWith("AGENTS.override.md")).map((source) => [pathKey(source.scope.directory), source]));
  const conflicts = [];
  for (const source of sources) {
    if (source.state !== "available" || source.standard !== "agents" || !source.file?.endsWith("AGENTS.md")) continue;
    const override = overrideByDirectory.get(pathKey(source.scope.directory));
    if (!override) continue;
    source.state = "shadowed";
    source.higherPriority = override.id;
    conflicts.push({ kind: "override", sourceIds: [source.id, override.id], higherPriority: override.id });
  }
  return conflicts;
}

function resolveContext(sources, maxBytes, issues) {
  const entries = [];
  let remaining = maxBytes - Buffer.byteLength(INTRO + OMISSIONS, "utf8");
  for (const source of sources.toReversed()) {
    if (source.state !== "available") continue;
    const value = ruleBlock(source);
    const bytes = Buffer.byteLength(value, "utf8") + 1;
    if (bytes > remaining) {
      source.state = "omitted";
      source.reason = "context-limit";
      issues.push({ file: source.file, sourceId: source.id, reason: source.reason });
    } else {
      source.state = "active";
      entries.push(value);
      remaining -= bytes;
    }
  }
  if (!entries.length && !issues.length) return "";
  return INTRO + entries.reverse().join("\n") + (issues.length ? OMISSIONS : "");
}

function createRulesService({ stateDir }) {
  const global = createGlobalRules(stateDir);

  async function discover({ cwd, projectRoot, targetPaths, tolerateUnsafeTargets, maxContextBytes = MAX_CONTEXT_BYTES } = {}) {
    if (!Number.isSafeInteger(maxContextBytes) || maxContextBytes < 1_024 || maxContextBytes > MAX_CONTEXT_BYTES) {
      throw new Error("Invalid rule context byte limit");
    }
    const scope = await workspaceScope({ cwd, projectRoot, targetPaths, tolerateUnsafeTargets });
    const issues = [...scope.issues];
    const candidates = await projectCandidates(scope, issues);
    candidates.sort((left, right) => depthOf(right.directory) - depthOf(left.directory) ||
      PRIORITY.indexOf(right.standard) - PRIORITY.indexOf(left.standard) || right.order - left.order || compareText(left.file, right.file));
    const budget = { read: MAX_READ_BYTES };
    const sources = [];
    for (const candidate of candidates) {
      const source = await projectSource(scope, candidate, budget, issues);
      if (source) sources.push(source);
    }
    sources.push(...global.listGlobalRules().map(globalSource));
    sources.sort(sourcePriority);
    const overrides = applyOverrides(sources);
    const context = resolveContext(sources, maxContextBytes, issues);
    const conflicts = ruleConflicts(sources.filter(({ state }) => state === "active"), overrides, issues);
    return {
      schemaVersion: 1, root: scope.root, cwd: scope.cwd, targets: scope.targets.map(({ path }) => path), priority: [...PRIORITY],
      sources: sources.map(({ order, ...source }, priority) => ({ ...source, priority })),
      issues: issues.length > MAX_ISSUES ? [...issues.slice(0, MAX_ISSUES), { reason: "issue-limit" }] : issues,
      conflicts, context, digest: hash(context), bytes: Buffer.byteLength(context, "utf8"), maxContextBytes,
    };
  }

  return Object.freeze({ ...global, discover });
}

module.exports = { createRulesService, MAX_CONTEXT_BYTES };
