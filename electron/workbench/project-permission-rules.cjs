"use strict";

// Per-project `.beichen/permissions.json` rules (trust-gated, deny-wins merge
// with user rules) and read-only 1-click import from Claude Code and Codex
// configuration files.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isInside } = require("../workspace/workspace-paths.cjs");
const { EFFECTS, RULE_LIMIT, normalizeRules, parseRule, readRules } = require("./permission-rules.cjs");

const PROJECT_RULES_VERSION = 1;
const MAX_RULE_FILE_BYTES = 256 * 1024;
const PROJECT_RULES_RELATIVE = Object.freeze([".beichen", "permissions.json"]);

function issue(code) { return Object.assign(new Error(code), { code }); }

function emptyRules() {
  return { deny: [], ask: [], allow: [] };
}

function real(location) {
  try { return fs.realpathSync.native(location); } catch { return undefined; }
}

function projectRulesPath(cwd) {
  if (typeof cwd !== "string" || !cwd) return "";
  return path.join(path.resolve(cwd), ...PROJECT_RULES_RELATIVE);
}

/**
 * Safely reads a regular file inside `root` (when `root` is given, rejects any
 * symlink or target that resolves outside `root`). Strictly read-only.
 */
function readBoundedFile(target, root) {
  if (typeof target !== "string" || !target) return undefined;
  let info;
  try { info = fs.lstatSync(target); } catch { return undefined; }
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_RULE_FILE_BYTES) return undefined;
  if (root) {
    const realRoot = real(root);
    const realTarget = real(target);
    if (!realRoot || !realTarget || !isInside(realRoot, realTarget)) return undefined;
    // Also ensure intermediate directory segments inside root are not symlinks escaping root.
    let cursor = path.dirname(target);
    while (cursor && cursor !== root && cursor !== path.dirname(cursor)) {
      let dirInfo;
      try { dirInfo = fs.lstatSync(cursor); } catch { return undefined; }
      if (dirInfo.isSymbolicLink()) return undefined;
      const realDir = real(cursor);
      if (!realDir || !isInside(realRoot, realDir)) return undefined;
      cursor = path.dirname(cursor);
    }
  }
  try { return fs.readFileSync(target, "utf8"); } catch { return undefined; }
}

function readJsonFile(target, root) {
  const raw = readBoundedFile(target, root);
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Reads `<cwd>/.beichen/permissions.json` leniently; missing, unreadable, or symlink-escaped files return empty lists. */
function readProjectRules(cwd) {
  if (typeof cwd !== "string" || !cwd) return emptyRules();
  const root = real(cwd);
  if (!root) return emptyRules();
  const target = path.join(root, ...PROJECT_RULES_RELATIVE);
  const parsed = readJsonFile(target, root);
  if (!parsed) return emptyRules();
  const source = parsed.rules && typeof parsed.rules === "object" && !Array.isArray(parsed.rules) ? parsed.rules : parsed;
  return readRules(source);
}

function writeAtomically(file, data) {
  const staging = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const handle = fs.openSync(staging, "w");
  try {
    fs.writeSync(handle, data, "utf8");
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(staging, file);
      return;
    } catch (error) {
      if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) {
        try { fs.unlinkSync(staging); } catch {}
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** Validates and atomically writes `<cwd>/.beichen/permissions.json`. */
function saveProjectRules(cwd, input) {
  if (typeof cwd !== "string" || !cwd) throw issue("project_rules_cwd_required");
  const root = real(cwd);
  if (!root) throw issue("project_rules_cwd_unavailable");
  const rules = normalizeRules(input);
  const dir = path.join(root, ".beichen");
  const file = path.join(dir, "permissions.json");
  try {
    const dirInfo = fs.lstatSync(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw issue("project_rules_path_invalid");
    const realDir = real(dir);
    if (!realDir || !isInside(root, realDir)) throw issue("project_rules_path_invalid");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    fs.mkdirSync(dir, { recursive: true });
  }
  try {
    const fileInfo = fs.lstatSync(file);
    if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) throw issue("project_rules_path_invalid");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const payload = JSON.stringify({ v: PROJECT_RULES_VERSION, deny: rules.deny, ask: rules.ask, allow: rules.allow }, null, 2) + "\n";
  writeAtomically(file, payload);
  return { path: file, rules };
}

/**
 * Merges user rules with project rules using strict trust-gating and deny-wins precedence.
 * - Untrusted workspaces NEVER contribute allow (or any project) rules: user rules alone govern.
 * - Trusted workspaces merge user + project rules where deny beats ask beats allow.
 */
function mergePermissionRules(userRules, projectRules, { trusted = false } = {}) {
  const user = readRules(userRules);
  if (!trusted) return user;
  const project = readRules(projectRules);

  const merged = emptyRules();
  const pushUnique = (list, items, blocked = new Set()) => {
    for (const item of items) {
      if (blocked.has(item) || list.includes(item)) continue;
      if (list.length >= RULE_LIMIT) break;
      list.push(item);
    }
  };

  pushUnique(merged.deny, [...user.deny, ...project.deny]);
  const denied = new Set(merged.deny);
  pushUnique(merged.ask, [...user.ask, ...project.ask], denied);
  const blockedFromAllow = new Set([...merged.deny, ...merged.ask]);
  pushUnique(merged.allow, [...user.allow, ...project.allow], blockedFromAllow);
  return merged;
}

/** Resolves effective rules for a workspace folder given user rules and trust status. */
function resolveWorkspaceRules(userRules, cwd, trusted) {
  const user = readRules(userRules);
  if (!trusted || typeof cwd !== "string" || !cwd) return user;
  return mergePermissionRules(user, readProjectRules(cwd), { trusted: true });
}

/** Merges imported rules into an existing rule set without duplicates, returning `{ rules, added }`. */
function mergeImportedRules(existing, incoming) {
  const base = readRules(existing);
  const valid = normalizeRules(incoming);
  const next = { deny: [...base.deny], ask: [...base.ask], allow: [...base.allow] };
  let added = 0;
  for (const effect of EFFECTS) {
    for (const entry of valid[effect]) {
      if (next[effect].includes(entry)) continue;
      if (next[effect].length >= RULE_LIMIT) break;
      next[effect].push(entry);
      added++;
    }
  }
  return { rules: next, added };
}

// --- 1-Click Claude Code & Codex Rule Import (strictly read-only on source files) ---

function tryCanonical(text) {
  try { return parseRule(text).text; } catch { return undefined; }
}

/** Converts a Claude Code permission rule string into a canonical Beichen rule string, or undefined if unsafe/unsupported. */
function mapClaudeRule(raw) {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text || /[\0\r\n]/.test(text)) return undefined;

  // Direct native Beichen rule form.
  const direct = tryCanonical(text);
  if (direct) return direct;

  // Claude MCP tool shorthand: mcp__<server>__<tool>
  const mcpDirect = /^mcp__([A-Za-z0-9_.-]+)__([A-Za-z0-9_.:-]+)$/.exec(text);
  if (mcpDirect) return tryCanonical(`MCP(${mcpDirect[2]})`);

  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\((.+)\))?$/.exec(text);
  if (!match) return undefined;
  const [, rawTool, rawSpec] = match;
  const tool = rawTool.toLowerCase();
  const spec = rawSpec?.trim();

  if (tool === "read" || tool === "glob" || tool === "grep" || tool === "ls") {
    if (!spec) return "Read";
    const glob = spec.replaceAll("\\", "/").replace(/^\.\//, "");
    return tryCanonical(`Read(${glob})`);
  }
  if (tool === "edit" || tool === "write" || tool === "multiedit" || tool === "notebookedit") {
    if (!spec) return "Edit";
    const glob = spec.replaceAll("\\", "/").replace(/^\.\//, "");
    return tryCanonical(`Edit(${glob})`);
  }
  if (tool === "bash" || tool === "shell" || tool === "powershell") {
    if (!spec) return "PowerShell";
    // Claude uses `Bash(npm test:*)` or `Bash(git status *)` for prefix rules.
    let normalized = spec;
    if (normalized.endsWith(":*")) normalized = `${normalized.slice(0, -2).trimEnd()}*`;
    return tryCanonical(`PowerShell(${normalized})`);
  }
  if (tool === "webfetch") {
    if (!spec) return "WebFetch";
    const domain = spec.startsWith("domain:") ? spec : `domain:${spec.replace(/^https?:\/\//i, "").split("/")[0]}`;
    return tryCanonical(`WebFetch(${domain})`);
  }
  if (tool === "websearch") {
    return spec === undefined ? "WebSearch" : undefined;
  }
  if (tool === "mcp") {
    return spec ? tryCanonical(`MCP(${spec})`) : "MCP";
  }
  return undefined;
}

function collectMappedRules(lists, mapper) {
  const out = emptyRules();
  for (const effect of EFFECTS) {
    const items = Array.isArray(lists?.[effect]) ? lists[effect] : [];
    for (const raw of items) {
      const mapped = mapper(raw);
      if (mapped && !out[effect].includes(mapped) && out[effect].length < RULE_LIMIT) {
        out[effect].push(mapped);
      }
    }
  }
  return out;
}

function hasAnyRule(rules) {
  return Boolean(rules && (rules.deny.length || rules.ask.length || rules.allow.length));
}

function parseClaudeSettings(parsed) {
  const perms = parsed?.permissions && typeof parsed.permissions === "object" && !Array.isArray(parsed.permissions)
    ? parsed.permissions
    : parsed;
  return collectMappedRules(perms, mapClaudeRule);
}

/** Expands Codex `pattern = ["git", ["status", "diff"]]` into command prefix strings. */
function expandCodexPattern(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return [];
  let combos = [[]];
  for (const part of tokens) {
    const choices = Array.isArray(part)
      ? part.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
      : typeof part === "string" && part.trim() ? [part.trim()] : [];
    if (!choices.length) return [];
    const next = [];
    for (const prefix of combos) {
      for (const choice of choices) {
        next.push([...prefix, choice]);
        if (next.length >= 64) break;
      }
      if (next.length >= 64) break;
    }
    combos = next;
  }
  return combos.map((parts) => `${parts.join(" ")}*`);
}

function parseJsonStringArray(text) {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function mapCodexDecision(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "forbidden" || normalized === "deny" || normalized === "block") return "deny";
  if (normalized === "prompt" || normalized === "ask" || normalized === "confirm") return "ask";
  if (normalized === "allow") return "allow";
  return undefined;
}

/** Parses Codex Starlark `.rules` files containing `prefix_rule(pattern = [...], decision = "...")` entries. */
function parseCodexStarlarkRules(content) {
  const out = emptyRules();
  if (typeof content !== "string" || !content.trim()) return out;
  // Strip line comments (#...) outside quotes.
  const stripped = content.replace(/(["'])(?:\\.|(?!\1).)*\1|#[^\r\n]*/g, (m, q) => (q ? m : ""));
  const callRegex = /prefix_rule\s*\(([\s\S]*?)\)/g;
  let match;
  while ((match = callRegex.exec(stripped)) !== null) {
    const body = match[1];
    const decisionMatch = /\bdecision\s*=\s*["']([a-zA-Z_-]+)["']/.exec(body);
    const effect = mapCodexDecision(decisionMatch?.[1]);
    if (!effect) continue;
    const patternMatch = /\bpattern\s*=\s*(\[[\s\S]*?\])(?=\s*(?:,|\)|$))/.exec(body);
    if (!patternMatch) continue;
    // Normalize single-quoted strings and trailing commas for safe JSON parsing.
    const jsonLike = patternMatch[1]
      .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, inner) => JSON.stringify(inner.replace(/\\'/g, "'")))
      .replace(/,\s*([}\]])/g, "$1");
    const parsedPattern = parseJsonStringArray(jsonLike);
    if (!parsedPattern) continue;
    for (const cmd of expandCodexPattern(parsedPattern)) {
      const canonical = tryCanonical(`PowerShell(${cmd})`);
      if (canonical && !out[effect].includes(canonical) && out[effect].length < RULE_LIMIT) {
        out[effect].push(canonical);
      }
    }
  }
  return out;
}

/** Parses Codex TOML (`config.toml`) explicit permission rule lists under `[permissions]` / `[rules]`. */
function parseCodexToml(content) {
  const out = emptyRules();
  if (typeof content !== "string" || !content.trim()) return out;
  let section = "";
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/#[^\n]*$/, "").trim();
    if (!line) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) { section = sec[1].trim().toLowerCase(); continue; }
    if (section !== "permissions" && section !== "rules" && section !== "") continue;
    const assign = /^([a-zA-Z0-9_-]+)\s*=\s*(\[[\s\S]*)$/.exec(line);
    if (!assign) continue;
    const key = assign[1].toLowerCase();
    let rhs = assign[2];
    while (!rhs.includes("]") && i + 1 < lines.length) {
      i++;
      rhs += " " + lines[i].replace(/#[^\n]*$/, "").trim();
    }
    const endIdx = rhs.indexOf("]");
    if (endIdx < 0) continue;
    const arrText = rhs.slice(0, endIdx + 1)
      .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, inner) => JSON.stringify(inner.replace(/\\'/g, "'")))
      .replace(/,\s*\]/g, "]");
    const items = parseJsonStringArray(arrText);
    if (!items) continue;

    let effect;
    let isCommandList = false;
    if (key === "deny" || key === "forbidden") effect = "deny";
    else if (key === "ask" || key === "prompt") effect = "ask";
    else if (key === "allow") effect = "allow";
    else if (key === "denied_commands" || key === "forbidden_commands") { effect = "deny"; isCommandList = true; }
    else if (key === "prompt_commands" || key === "ask_commands") { effect = "ask"; isCommandList = true; }
    else if (key === "allowed_commands" || key === "allow_commands") { effect = "allow"; isCommandList = true; }
    if (!effect) continue;

    for (const item of items) {
      if (typeof item !== "string") continue;
      const canonical = isCommandList ? tryCanonical(`PowerShell(${item.trim()})`) : mapClaudeRule(item);
      if (canonical && !out[effect].includes(canonical) && out[effect].length < RULE_LIMIT) {
        out[effect].push(canonical);
      }
    }
  }
  return out;
}

function parseCodexJson(parsed) {
  const perms = parsed?.permissions && typeof parsed.permissions === "object" && !Array.isArray(parsed.permissions)
    ? parsed.permissions
    : parsed;
  const out = collectMappedRules(perms, mapClaudeRule);
  if (Array.isArray(parsed?.rules)) {
    for (const item of parsed.rules) {
      if (!item || typeof item !== "object") continue;
      const effect = mapCodexDecision(item.decision ?? item.effect);
      if (!effect) continue;
      const candidates = Array.isArray(item.pattern)
        ? expandCodexPattern(item.pattern).map((cmd) => `PowerShell(${cmd})`)
        : typeof item.rule === "string"
          ? [item.rule]
          : typeof item.command === "string"
            ? [`PowerShell(${item.command.trim()})`]
            : [];
      for (const raw of candidates) {
        const canonical = mapClaudeRule(raw);
        if (canonical && !out[effect].includes(canonical) && out[effect].length < RULE_LIMIT) {
          out[effect].push(canonical);
        }
      }
    }
  }
  return out;
}

/**
 * Inspects Claude Code and Codex configuration files (strictly read-only) and returns
 * previewable, validated rule lists ready for 1-click import into User or Project rules.
 */
function previewRuleImport({ cwd, homeDir = os.homedir() } = {}) {
  const sources = [];
  const seenPaths = new Set();

  const addSource = (source, filePath, rules) => {
    const key = process.platform === "win32" ? path.resolve(filePath).toLowerCase() : path.resolve(filePath);
    if (seenPaths.has(key) || !hasAnyRule(rules)) return;
    seenPaths.add(key);
    sources.push({ source, path: filePath, rules });
  };

  const realCwd = typeof cwd === "string" && cwd ? real(cwd) : undefined;
  const realHome = typeof homeDir === "string" && homeDir ? real(homeDir) : undefined;

  // 1. Claude Code project & user settings (never modified).
  const claudeCandidates = [
    ...(realCwd ? [
      { file: path.join(realCwd, ".claude", "settings.json"), root: realCwd },
      { file: path.join(realCwd, ".claude", "settings.local.json"), root: realCwd },
    ] : []),
    ...(realHome ? [
      { file: path.join(realHome, ".claude", "settings.json"), root: realHome },
    ] : []),
  ];
  for (const { file, root } of claudeCandidates) {
    const parsed = readJsonFile(file, root);
    if (parsed) addSource("claude", file, parseClaudeSettings(parsed));
  }

  // 2. Codex project & user rule configs (never modified).
  const codexRoots = [
    ...(realCwd ? [{ base: path.join(realCwd, ".codex"), root: realCwd }] : []),
    ...(realHome ? [{ base: path.join(realHome, ".codex"), root: realHome }] : []),
  ];
  for (const { base, root } of codexRoots) {
    const tomlPath = path.join(base, "config.toml");
    const tomlContent = readBoundedFile(tomlPath, root);
    if (tomlContent !== undefined) addSource("codex", tomlPath, parseCodexToml(tomlContent));

    for (const jsonName of ["rules.json", "permissions.json"]) {
      const jsonPath = path.join(base, jsonName);
      const parsed = readJsonFile(jsonPath, root);
      if (parsed) addSource("codex", jsonPath, parseCodexJson(parsed));
    }

    const rulesDir = path.join(base, "rules");
    let entries = [];
    try {
      const dirInfo = fs.lstatSync(rulesDir);
      const realRulesDir = real(rulesDir);
      if (!dirInfo.isSymbolicLink() && dirInfo.isDirectory() && realRulesDir && isInside(root, realRulesDir)) {
        entries = fs.readdirSync(rulesDir).filter((name) => name.endsWith(".rules")).sort().slice(0, 16);
      }
    } catch { /* missing */ }
    for (const name of entries) {
      const ruleFile = path.join(rulesDir, name);
      const raw = readBoundedFile(ruleFile, root);
      if (raw !== undefined) addSource("codex", ruleFile, parseCodexStarlarkRules(raw));
    }
  }

  return { sources };
}

module.exports = {
  PROJECT_RULES_VERSION,
  PROJECT_RULES_RELATIVE,
  projectRulesPath,
  readProjectRules,
  saveProjectRules,
  mergePermissionRules,
  resolveWorkspaceRules,
  mergeImportedRules,
  previewRuleImport,
  mapClaudeRule,
  parseCodexStarlarkRules,
  parseCodexToml,
};
