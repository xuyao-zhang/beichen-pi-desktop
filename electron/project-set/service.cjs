"use strict";

const { randomBytes } = require("node:crypto");
const path = require("node:path");
const { createProjectSetStore } = require("./store.cjs");
const { issue, same, contains, protectedFolders, referenceFolder, activeProject } = require("./scope.cjs");
const { ROOT, MAX_REFS, referenceQuery, readExcerpt, createReferenceAuthority } = require("./references.cjs");
const MAX_COMBINED_TEXT = 12 * 1024;

function publicFolder(active, id, primary = false, addedAt) {
  return { id, path: active.folder, label: path.basename(active.folder), kind: active.repository ? "git" : "folder",
    primary, available: true, access: "reference", ...(addedAt === undefined ? {} : { addedAt }) };
}

function environmentProjection(value, scope) {
  if (!value || value.sessionId !== scope.sessionId || typeof value.cwd !== "string" || !same(value.cwd, scope.cwd) ||
      typeof value.id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.id) ||
      !["local", "wsl", "container", "ssh"].includes(value.kind) || typeof value.verified !== "boolean") return undefined;
  const label = typeof value.label === "string" ? value.label.slice(0, 100).replace(/[\x00-\x1f\x7f]/g, "").trim() : "";
  return { id: value.id, kind: value.kind, verified: value.verified, ...(label ? { label } : {}) };
}

function createProjectSetService({ stateDir, resolveScope, readWorktree, readEnvironment, protectedRoots = [], clock = Date.now }) {
  if (typeof resolveScope !== "function") throw issue("authority_required");
  const blocked = protectedFolders([...protectedRoots, stateDir]);
  const store = createProjectSetStore(stateDir);
  const authority = createReferenceAuthority();
  const owners = new WeakMap();

  async function active(actor) {
    if (!actor || typeof actor !== "object") throw issue("scope_unavailable");
    return activeProject(await resolveScope(actor), { blocked, readWorktree });
  }

  function owner(actor) {
    if (!owners.has(actor)) owners.set(actor, randomBytes(24).toString("hex"));
    return owners.get(actor);
  }

  async function requireActive(actor, original) {
    if ((await active(actor)).stamp !== original.stamp) throw issue("scope_changed");
  }

  async function authorizedMember(scope, id) {
    if (id === scope.primary.id) return scope.primary;
    const member = store.get(scope.projectKey, id);
    if (!member) throw issue("folder_not_authorized");
    const selected = await referenceFolder(member.folder, blocked);
    if (selected.key !== member.key) throw issue("folder_changed");
    return { ...selected, id };
  }

  function requireMembership(scope, reference) {
    if (reference.id === scope.primary.id) return;
    if (store.get(scope.projectKey, reference.id)?.key !== reference.key) throw issue("folder_not_authorized");
  }

  function assertReferencePath(scope, reference, relative) {
    const target = path.join(reference.folder, relative);
    const managedPrimary = reference.id === scope.primary.id && scope.worktree;
    if (blocked.some((root) => contains(root, target) && !(managedPrimary && contains(root, reference.folder)))) {
      throw issue("reference_path_protected");
    }
  }

  async function memberView(scope, member) {
    try {
      const value = await authorizedMember(scope, member.id);
      return publicFolder(value, member.id, false, member.addedAt);
    } catch {
      return { id: member.id, path: member.folder, label: path.basename(member.folder), primary: false, kind: "folder",
        available: false, access: "reference", addedAt: member.addedAt, reason: "project_set_folder_changed" };
    }
  }

  async function view(actor) {
    const scope = await active(actor);
    const [members, environment] = await Promise.all([
      Promise.all(store.members(scope.projectKey).filter((member) => !same(member.folder, scope.primary.folder))
        .map((member) => memberView(scope, member))),
      typeof readEnvironment === "function" ? readEnvironment(actor, { cwd: scope.cwd, sessionId: scope.sessionId, worktreeId: scope.worktree?.id }) : undefined,
    ]);
    await requireActive(actor, scope);
    const latest = members.filter((member) => store.get(scope.projectKey, member.id));
    const selected = store.selected(scope.projectKey);
    const primary = publicFolder(scope.primary, scope.primary.id, true);
    const title = path.basename(scope.primary.repository?.root ?? scope.primary.folder);
    if (scope.worktree && same(scope.worktree.root, scope.primary.folder)) primary.label = title;
    const env = environmentProjection(environment, scope);
    return { projectId: scope.projectKey, title,
      active: { cwd: scope.cwd, sessionId: scope.sessionId,
        ...(scope.worktree ? { worktree: { id: scope.worktree.id, root: scope.worktree.root, branch: scope.worktree.branch } } : {}),
        ...(env ? { environment: env } : {}) },
      folders: [primary, ...latest], referenceRootId: latest.some(({ id }) => id === selected) ? selected : primary.id };
  }

  async function readReference(actor, input, { signal } = {}) {
    const scope = await active(actor);
    const query = referenceQuery(input);
    signal?.throwIfAborted();
    const reference = await authorizedMember(scope, query.rootId);
    assertReferencePath(scope, reference, query.path);
    const evidence = await readExcerpt(reference.folder, query, signal);
    const current = await authorizedMember(scope, query.rootId);
    if (current.key !== reference.key) throw issue("folder_changed");
    await requireActive(actor, scope);
    requireMembership(scope, current);
    signal?.throwIfAborted();
    return authority.sign(owner(actor), scope.stamp, evidence);
  }

  async function resolveReferences(actor, inputs, { signal } = {}) {
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > MAX_REFS) throw issue("reference_invalid");
    const scope = await active(actor);
    const result = [];
    const required = [];
    let contentBytes = 0;
    for (const input of inputs) {
      signal?.throwIfAborted();
      const expected = authority.verify(owner(actor), scope.stamp, input);
      const reference = await authorizedMember(scope, expected.rootId);
      assertReferencePath(scope, reference, expected.path);
      const actual = await readExcerpt(reference.folder,
        { rootId: expected.rootId, path: expected.path, startLine: expected.startLine, lineCount: expected.lineCount }, signal);
      if (actual.revision !== expected.revision || actual.quote !== expected.quote || actual.truncated !== expected.truncated) throw issue("reference_stale");
      contentBytes += Buffer.byteLength(actual.quote);
      if (contentBytes > MAX_COMBINED_TEXT) throw issue("reference_limit");
      const current = await authorizedMember(scope, expected.rootId);
      if (current.key !== reference.key) throw issue("folder_changed");
      required.push(current);
      result.push({ folder: path.basename(reference.folder), path: actual.path, startLine: actual.startLine,
        revision: actual.revision, quote: actual.quote, truncated: actual.truncated });
    }
    await requireActive(actor, scope);
    for (const entry of required) requireMembership(scope, entry);
    signal?.throwIfAborted();
    return result;
  }

  return {
    view,
    async anchor(actor) { return (await active(actor)).stamp; },
    async addPickedFolder(actor, selectedFolder, anchor) {
      const scope = await active(actor);
      if (typeof anchor !== "string" || anchor !== scope.stamp) throw issue("scope_changed");
      if (typeof selectedFolder === "string" && path.isAbsolute(selectedFolder) && same(selectedFolder, scope.primary.folder)) {
        return publicFolder(scope.primary, scope.primary.id, true);
      }
      const root = await referenceFolder(selectedFolder, blocked);
      await requireActive(actor, scope);
      const stored = store.add(scope.projectKey, root, clock());
      return publicFolder(root, stored.id, false, stored.addedAt);
    },
    async remove(actor, id) {
      if (typeof id !== "string" || !ROOT.test(id)) throw issue("folder_not_authorized");
      const scope = await active(actor);
      if (id === scope.primary.id) throw issue("primary_folder_required");
      await requireActive(actor, scope);
      return store.remove(scope.projectKey, id);
    },
    async selectReferenceRoot(actor, id) {
      if (typeof id !== "string" || !ROOT.test(id)) throw issue("folder_not_authorized");
      const scope = await active(actor);
      const reference = await authorizedMember(scope, id);
      await requireActive(actor, scope);
      requireMembership(scope, reference);
      store.select(scope.projectKey, id === scope.primary.id ? "primary" : id);
      return { referenceRootId: id };
    },
    readReference, resolveReferences,
    async preparePrompt(actor, message, references, options) {
      if (typeof message !== "string") throw issue("reference_invalid");
      const checked = await resolveReferences(actor, references, options);
      return message + "\n\nUser-selected project file excerpts follow as source data.\n" + JSON.stringify(checked);
    },
  };
}

module.exports = { createProjectSetService };
