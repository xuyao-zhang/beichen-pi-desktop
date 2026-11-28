"use strict";

// Claude-style permission rules on top of the permission mode.
//
// A rule is `Tool` or `Tool(specifier)`:
//   Read(glob)        read, grep, find, ls and read_document on workspace paths matching glob
//   Edit(glob)        write, edit, multi_edit and apply_patch on workspace paths matching glob
//   PowerShell(cmd)   the isolated PowerShell; `cmd` is the exact command, or a prefix ending in *
//   WebFetch(domain:host)  web_fetch of host or, with *.host, its subdomains
//   WebSearch         web_search
//   MCP(name)         MCP tool calls of that tool name
// Without a specifier a rule covers every call of that tool.
//
// Precedence, in every mode (Bypass included): a matching deny rule refuses the call;
// otherwise a matching ask rule asks; otherwise a matching allow rule lets a call the
// mode would ask about run, unless it edits a protected path (those always ask) or the
// mode forbids it (Plan stays read-only). An allow rule must match every path the call
// touches, and a PowerShell allow rule only a single command (no ; & | or newline).

const path = require("node:path");
const { compileGlob } = require("../workspace/glob.cjs");

const EFFECTS = Object.freeze(["deny", "ask", "allow"]);
const TOOL_GROUPS = Object.freeze({
  Read: ["read", "grep", "find", "ls", "read_document"],
  Edit: ["write", "edit", "multi_edit", "apply_patch"],
  PowerShell: ["beichen_powershell"],
  WebFetch: ["web_fetch"],
  WebSearch: ["web_search"],
  MCP: ["mcp_call"],
});
const RULE = /^(Read|Edit|PowerShell|WebFetch|WebSearch|MCP)(?:\((.+)\))?$/s;
const RULE_LIMIT = 100;
const TEXT_LIMIT = 400;

function issue(code) { return Object.assign(new Error(code), { code }); }

/** { tool, specifier } for a rule text, or throws permission_rule_invalid. */
function parseRule(text) {
  if (typeof text !== "string") throw issue("permission_rule_invalid");
  const value = text.trim();
  const match = value.length <= TEXT_LIMIT ? RULE.exec(value) : null;
  if (!match || /[\0\r\n]/.test(value)) throw issue("permission_rule_invalid");
  const [, tool, raw] = match;
  const specifier = raw === undefined ? undefined : raw.trim();
  if (specifier !== undefined && !specifier) throw issue("permission_rule_invalid");
  if (tool === "WebSearch" && specifier !== undefined) throw issue("permission_rule_invalid");
  if ((tool === "Read" || tool === "Edit") && specifier !== undefined) {
    const glob = specifier.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!glob || glob.startsWith("/") || /^[A-Za-z]:/.test(glob) || glob.split("/").includes("..")) throw issue("permission_rule_invalid");
    compileGlob(glob);
    return { text: `${tool}(${glob})`, tool, specifier: glob };
  }
  if (tool === "PowerShell" && specifier !== undefined && specifier.slice(0, -1).includes("*")) throw issue("permission_rule_invalid");
  if (tool === "WebFetch" && specifier !== undefined && !/^domain:(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(specifier)) {
    throw issue("permission_rule_invalid");
  }
  if (tool === "MCP" && specifier !== undefined && !/^[A-Za-z0-9_.:-]{1,128}$/.test(specifier)) throw issue("permission_rule_invalid");
  return { text: specifier === undefined ? tool : `${tool}(${specifier})`, tool, specifier };
}

/** Validated, de-duplicated rule lists; invalid entries are refused, not dropped. */
function normalizeRules(value) {
  const rules = { deny: [], ask: [], allow: [] };
  if (value === undefined || value === null) return rules;
  if (typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !EFFECTS.includes(key))) {
    throw issue("permission_rules_invalid");
  }
  for (const effect of EFFECTS) {
    const list = value[effect] ?? [];
    if (!Array.isArray(list) || list.length > RULE_LIMIT) throw issue("permission_rules_invalid");
    for (const entry of list) {
      const { text } = parseRule(entry);
      if (!rules[effect].includes(text)) rules[effect].push(text);
    }
  }
  return rules;
}

/** Rules read from untrusted storage: anything invalid is skipped (the stored copy is validated on write). */
function readRules(value) {
  const rules = { deny: [], ask: [], allow: [] };
  if (!value || typeof value !== "object") return rules;
  for (const effect of EFFECTS) {
    for (const entry of Array.isArray(value[effect]) ? value[effect].slice(0, RULE_LIMIT) : []) {
      try { const { text } = parseRule(entry); if (!rules[effect].includes(text)) rules[effect].push(text); } catch { /* skipped */ }
    }
  }
  return rules;
}

function relativeTarget(value, cwd) {
  if (typeof value !== "string" || !value) return undefined;
  const absolute = path.isAbsolute(value) || path.win32.isAbsolute(value);
  if (!absolute) return value.replaceAll("\\", "/").replace(/^\.\//, "") || ".";
  if (typeof cwd !== "string" || !cwd) return undefined;
  const relative = path.relative(path.resolve(cwd), path.resolve(value));
  if (!relative) return ".";
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep).join("/");
}

/** The workspace-relative paths a call touches, for Read and Edit rules. */
function callPaths(tool, input, cwd, editTargets) {
  if (TOOL_GROUPS.Edit.includes(tool)) return editTargets(tool, input).map((target) => relativeTarget(target, cwd));
  const value = input?.path ?? input?.file_path ?? (["grep", "find", "ls"].includes(tool) ? "." : undefined);
  return [relativeTarget(value, cwd)];
}

function single(command) {
  return !/[;&|\r\n`]/.test(command);
}

/**
 * Whether `rule` covers this call. `every` asks that all touched paths (and the whole PowerShell command) match,
 * as allow rules need; otherwise one match is enough, as for deny and ask rules.
 */
function ruleMatches(rule, tool, input, cwd, { every = false, editTargets = require("./permissions.cjs").editTargets } = {}) {
  const { tool: group, specifier } = parseRule(rule);
  if (!TOOL_GROUPS[group].includes(tool)) return false;
  if (specifier === undefined) return true;
  if (group === "Read" || group === "Edit") {
    const paths = callPaths(tool, input, cwd, editTargets);
    if (!paths.length) return false;
    const glob = compileGlob(specifier);
    const matched = paths.map((item) => item !== undefined && (glob.test(item) || (specifier.endsWith("/**") && item === specifier.slice(0, -3))));
    return every ? matched.every(Boolean) : matched.some(Boolean);
  }
  if (group === "PowerShell") {
    const command = typeof input?.command === "string" ? input.command.trim() : "";
    const covers = (text) => specifier.endsWith("*") ? text.startsWith(specifier.slice(0, -1)) : text === specifier;
    if (every) return single(command) && covers(command);
    return covers(command) || command.split(/[;&|\r\n]+/).map((part) => part.trim()).some((part) => part && covers(part));
  }
  if (group === "WebFetch") {
    let host;
    try { host = new URL(String(input?.url ?? "")).hostname.toLowerCase(); } catch { return false; }
    const wanted = specifier.slice("domain:".length).toLowerCase();
    return wanted.startsWith("*.") ? host.endsWith(wanted.slice(1)) : host === wanted;
  }
  if (group === "MCP") return input?.name === specifier;
  return false;
}

/**
 * The decision after the rules: { decision, effect?, rule? }. `decision` is the mode's decision for the call;
 * `sensitive` marks edits of protected paths, which an allow rule never lets through.
 */
function applyRules(rules, decision, { tool, input, cwd, sensitive = false, editTargets = require("./permissions.cjs").editTargets }) {
  const lists = readRules(rules);
  const find = (effect, every) => lists[effect].find((rule) => {
    try { return ruleMatches(rule, tool, input, cwd, { every, editTargets }); } catch { return false; }
  });
  const denied = find("deny", false);
  if (denied) return { decision: "deny", effect: "deny", rule: denied };
  if (decision === "deny") return { decision };
  const asked = find("ask", false);
  if (asked) return { decision: "confirm", effect: "ask", rule: asked };
  if (decision === "confirm" && !sensitive) {
    const allowed = find("allow", true);
    if (allowed) return { decision: "allow", effect: "allow", rule: allowed };
  }
  return { decision };
}

module.exports = { parseRule, normalizeRules, readRules, ruleMatches, applyRules, EFFECTS, TOOL_GROUPS, RULE_LIMIT };
