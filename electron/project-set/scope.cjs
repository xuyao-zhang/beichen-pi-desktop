"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { directStat, portableSegment, protectedName, readSource } = require("../ecosystem/source-files.cjs");
const { pathKey, isInside } = require("../workspace/workspace-paths.cjs");

const SESSION = /^[A-Za-z0-9_.-]{1,128}$/;
const WORKTREE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PRIVATE = /^(?:\.(?:ssh|beichen|chatgpt|agents|pi|svn|hg|gnupg|aws|kube)|archived_sessions|thread_history)$/i;
const GIT_HEAD = /^(?:ref: refs\/[^\u0000-\u0020\u007f]+|[a-f0-9]{40}|[a-f0-9]{64})\r?\n?$/u;

function issue(code) { return Object.assign(new Error("project_set_" + code), { code: "project_set_" + code }); }
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function same(left, right) { return pathKey(left) === pathKey(right); }
function contains(root, target) { return same(root, target) || isInside(root, target); }
function inode(stat) { return [stat.dev, stat.ino].join(":"); }

function externalFolder(value) {
  if (typeof value !== "string" || !value.isWellFormed() || value.length > 4096 || !path.isAbsolute(value) ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) throw issue("folder_path_invalid");
  const pieces = value.slice(path.parse(value).root.length).replaceAll("\\", "/").split("/");
  if (pieces.some((part) => !portableSegment(part) || part === "." || part === "..")) throw issue("folder_path_invalid");
  if (pieces.some((part) => PRIVATE.test(part) || protectedName(part))) throw issue("folder_protected");
  const folder = path.resolve(value);
  if (same(folder, os.homedir())) throw issue("folder_protected");
  return folder;
}

function protectedFolders(additional) {
  if (!Array.isArray(additional) || additional.some((value) => typeof value !== "string" || !path.isAbsolute(value))) throw issue("authority_required");
  const standard = process.platform === "win32" ? [process.env.SystemRoot, process.env.ProgramData, process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"], process.env.APPDATA] : ["/etc", "/private/etc", "/dev", "/proc", "/sys", "/usr", "/System", "/boot"];
  return [...standard, ...additional].filter((value) => typeof value === "string" && path.isAbsolute(value)).map((value) => path.resolve(value));
}

async function physical(value, roots) {
  const folder = externalFolder(value);
  if (roots.some((root) => contains(root, folder))) throw issue("folder_protected");
  try {
    return { folder, identity: inode(await directStat(folder, "directory")) };
  } catch { throw issue("folder_unavailable"); }
}

async function repositoryAt(directory, blocked) {
  let current = directory;
  for (let depth = 0; depth < 32; depth++) {
    if (same(current, path.parse(current).root) || same(current, os.homedir()) || blocked.some((root) => contains(root, current))) return undefined;
    const gitDirectory = path.join(current, ".git");
    const marker = await fs.lstat(gitDirectory, { bigint: true }).catch((error) => {
      if (error.code !== "ENOENT") throw issue("git_identity_unavailable");
      return undefined;
    });
    if (marker) {
      if (marker.isSymbolicLink()) throw issue("git_identity_unavailable");
      // A linked .git pointer can target arbitrary outside metadata. Only a
      // separately authenticated managed registry may resolve it.
      if (!marker.isDirectory()) return undefined;
      try {
        const [metadata, objects, head, folder] = await Promise.all([
          directStat(gitDirectory, "directory"), directStat(path.join(gitDirectory, "objects"), "directory"),
          readSource(path.join(gitDirectory, "HEAD"), 1024), directStat(current, "directory"),
        ]);
        if (!objects || !head || !GIT_HEAD.test(head.bytes.toString("utf8"))) throw issue("git_identity_unavailable");
        return { root: current, identity: sha(JSON.stringify([pathKey(current), inode(folder), inode(metadata)])) };
      } catch { throw issue("git_identity_unavailable"); }
    }
    current = path.dirname(current);
  }
  return undefined;
}

async function referenceFolder(value, blocked) {
  const { folder, identity } = await physical(value, blocked);
  const repository = await repositoryAt(folder, blocked);
  const sameFolder = await physical(folder, blocked);
  if (sameFolder.identity !== identity) throw issue("folder_changed");
  return { folder, identity, ...(repository ? { repository } : {}), key: sha(JSON.stringify([pathKey(folder), identity, repository?.identity])) };
}

async function activeProject(input, { blocked, readWorktree }) {
  if (typeof input?.sessionId !== "string" || !SESSION.test(input.sessionId) || !Number.isSafeInteger(input.generation) ||
      input.generation < 0 || (input.workspaceId !== undefined && input.workspaceId !== null && !WORKTREE.test(input.workspaceId))) {
    throw issue("scope_unavailable");
  }
  let primary;
  let worktree;
  if (input.workspaceId) {
    if (typeof readWorktree !== "function") throw issue("worktree_unavailable");
    const current = await readWorktree({ workspaceId: input.workspaceId });
    if (current?.workspaceId !== input.workspaceId || current.phase !== "active" || !current.exists ||
        !current.registered || !current.branchMatches) throw issue("worktree_unavailable");
    const [checkout, original] = await Promise.all([physical(current.cwd, []), physical(current.repository, blocked)]);
    const selected = await physical(input.cwd, []);
    if (!contains(checkout.folder, selected.folder) || same(checkout.folder, original.folder)) throw issue("worktree_unavailable");
    const repository = await repositoryAt(original.folder, blocked);
    if (!repository || !same(repository.root, original.folder)) throw issue("worktree_unavailable");
    worktree = { id: current.workspaceId, root: checkout.folder, branch: typeof current.branch === "string" ? current.branch.slice(0, 240) : "",
      identity: checkout.identity };
    primary = { ...selected, repository, key: sha(JSON.stringify([pathKey(selected.folder), selected.identity, repository.identity, worktree.identity])) };
  } else primary = await referenceFolder(input.cwd, blocked);

  const projectKey = primary.repository?.identity ?? primary.key;
  const id = sha(JSON.stringify([projectKey, "primary", primary.key]));
  const { folder: cwd } = primary;
  const { sessionId, generation } = input;
  return { primary: { ...primary, id }, projectKey, cwd, sessionId, generation, worktree,
    stamp: sha(JSON.stringify([projectKey, id, sessionId, generation, worktree?.id])) };
}

function diagnostic(error) {
  return /^project_set_[a-z_]{1,52}$/.test(error?.code ?? "") ? error.code : "project_set_unavailable";
}

module.exports = { issue, sha, same, contains, externalFolder, protectedFolders, referenceFolder, activeProject, diagnostic };
