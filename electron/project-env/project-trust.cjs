"use strict";

// Beichen-owned workspace trust.
//
// Pi always starts with project trust off (--no-approve), so a folder's
// .pi/settings.json (packages, npmCommand, shellPath), .pi/extensions,
// themes and system-prompt files are never loaded, and nothing from the
// repository runs on the host. This module records an explicit, per-folder,
// revocable decision. A trusted folder contributes only text resources: its
// .pi/skills, .agents/skills and .pi/prompts, passed to Pi by path. Code and
// settings stay unloaded even when trusted.
//
// A managed Git worktree inherits the decision of its repository, but only
// when Git's own back-link proves the worktree belongs to that repository.

const fs = require("node:fs");
const path = require("node:path");
const { updateState, readState } = require("../config/atomic-json.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");

const DECISIONS = new Set(["trusted", "untrusted"]);
const MAX_FOLDERS = 500;

// What Pi would load with project trust, and what Beichen does with each.
const RESOURCES = [
  { id: "skills", relative: [".pi", "skills"], kind: "directory", effect: "text", flag: "--skill" },
  { id: "agent-skills", relative: [".agents", "skills"], kind: "directory", effect: "text", flag: "--skill" },
  { id: "prompts", relative: [".pi", "prompts"], kind: "directory", effect: "text", flag: "--prompt-template" },
  { id: "settings", relative: [".pi", "settings.json"], kind: "file", effect: "never" },
  { id: "extensions", relative: [".pi", "extensions"], kind: "directory", effect: "never" },
  { id: "themes", relative: [".pi", "themes"], kind: "directory", effect: "never" },
  { id: "system-prompt", relative: [".pi", "SYSTEM.md"], kind: "file", effect: "never" },
  { id: "append-system-prompt", relative: [".pi", "APPEND_SYSTEM.md"], kind: "file", effect: "never" },
  // Other agents' project wiring Beichen never runs either; listed so the person sees it.
  { id: "claude-settings", relative: [".claude", "settings.json"], kind: "file", effect: "never" },
  { id: "mcp-servers", relative: [".mcp.json"], kind: "file", effect: "never" },
];

function issue(code) { return Object.assign(new Error(code), { code }); }

function real(location) {
  try { return fs.realpathSync.native(location); } catch { return undefined; }
}

// A resource counts only when it is a real entry inside the folder (a link out of it is ignored).
function present(root, resource) {
  const target = path.join(root, ...resource.relative);
  let info;
  try { info = fs.lstatSync(target); } catch { return undefined; }
  if (info.isSymbolicLink()) return undefined;
  if (resource.kind === "directory" ? !info.isDirectory() : !info.isFile()) return undefined;
  const resolved = real(target);
  if (!resolved || !isInside(root, resolved)) return undefined;
  return resolved;
}

/** Project resources in `cwd` that Pi's project trust would govern. */
function detectProjectResources(cwd) {
  const root = real(cwd);
  if (!root) return [];
  return RESOURCES.flatMap((resource) => {
    const location = present(root, resource);
    return location ? [{ id: resource.id, path: path.relative(root, location).replaceAll("\\", "/"), effect: resource.effect }] : [];
  });
}

/**
 * The folder whose decision applies to `cwd`: the folder itself, or for a
 * linked Git worktree, its main repository when Git's back-link confirms it.
 */
function trustRoot(cwd) {
  const root = real(cwd);
  if (!root) return undefined;
  let pointer;
  try {
    const info = fs.lstatSync(path.join(root, ".git"));
    if (!info.isFile() || info.size > 4096) return root;
    pointer = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(root, ".git"), "utf8"))?.[1];
  } catch { return root; }
  if (!pointer) return root;
  const gitdir = real(path.resolve(root, pointer));
  if (!gitdir || path.basename(path.dirname(gitdir)).toLowerCase() !== "worktrees") return root;
  const common = path.dirname(path.dirname(gitdir));
  if (path.basename(common).toLowerCase() !== ".git") return root;
  // Git's back-link: <common>/worktrees/<name>/gitdir names this worktree's .git file.
  let backLink;
  try { backLink = fs.readFileSync(path.join(gitdir, "gitdir"), "utf8").trim(); } catch { return root; }
  const linked = real(path.resolve(gitdir, backLink));
  if (!linked || pathKey(linked) !== pathKey(path.join(root, ".git"))) return root;
  return real(path.dirname(common)) ?? root;
}

function createProjectTrust({ stateDir, clock = Date.now }) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw issue("project_trust_state_required");
  const file = path.join(stateDir, "project-trust.json");
  const folders = () => {
    const value = readState(file).value.folders;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };

  function decisionFor(cwd) {
    const rootPath = trustRoot(cwd);
    if (!rootPath) return { root: undefined, decision: undefined };
    const entry = folders()[pathKey(rootPath)];
    return { root: rootPath, decision: entry && DECISIONS.has(entry.decision) ? entry.decision : undefined, at: entry?.at };
  }

  /** Trust state for the run context: none (nothing to trust), undecided, trusted or untrusted. */
  function view(cwd) {
    const resources = detectProjectResources(cwd);
    const { root: rootPath, decision, at } = decisionFor(cwd);
    const state = decision ?? (resources.length ? "undecided" : "none");
    return { state, resources, ...(rootPath ? { root: rootPath } : {}), ...(at ? { decidedAt: at } : {}) };
  }

  function decide(cwd, decision) {
    if (!DECISIONS.has(decision) && decision !== "reset") throw issue("project_trust_request_invalid");
    const rootPath = trustRoot(cwd);
    if (!rootPath) throw issue("project_trust_folder_unavailable");
    updateState(file, (current) => {
      const entries = Object.entries(current.folders && typeof current.folders === "object" ? current.folders : {})
        .filter(([key, value]) => key !== pathKey(rootPath) && value && DECISIONS.has(value.decision))
        .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MAX_FOLDERS - 1);
      const next = decision === "reset" ? entries : [[pathKey(rootPath), { decision, path: rootPath, at: clock() }], ...entries];
      return { ...current, folders: Object.fromEntries(next) };
    });
    return view(cwd);
  }

  /** Folders with a saved decision, newest first, for Settings → Safety. */
  function list() {
    return Object.values(folders()).filter((entry) => entry && DECISIONS.has(entry.decision) && typeof entry.path === "string")
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).map(({ decision, path: folder, at }) => ({ decision, path: folder, at }));
  }

  function revoke(folder) {
    if (typeof folder !== "string" || !path.isAbsolute(folder)) throw issue("project_trust_request_invalid");
    updateState(file, (current) => {
      const entries = { ...(current.folders ?? {}) };
      delete entries[pathKey(folder)];
      return { ...current, folders: entries };
    });
    return list();
  }

  /**
   * Pi arguments for a trusted folder's text resources. Untrusted and
   * undecided folders contribute nothing; code and settings never do.
   */
  function piArgs(cwd) {
    if (decisionFor(cwd).decision !== "trusted") return [];
    const root = real(cwd);
    if (!root) return [];
    return RESOURCES.filter((resource) => resource.flag).flatMap((resource) => {
      const location = present(root, resource);
      return location ? [resource.flag, location] : [];
    });
  }

  return Object.freeze({ view, decide, list, revoke, piArgs });
}

module.exports = { createProjectTrust, detectProjectResources, trustRoot };
