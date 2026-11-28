"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { withWorkspaceImageLease } = require("../workspace/apply-patch.cjs");
const { isInside, pathKey, realDirectory, relativePath, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { issue, objectId, branchRef, currentScope, repositoryFor, branchState, gitRef } = require("./git.cjs");
const { GitPublicationStore, fingerprint, processIsActive } = require("./store.cjs");

const INDEX_LIMIT = 32 * 1024 * 1024;
const FILE_LIMIT = 500;
const SAFE_HOOK_PATH = process.platform === "win32" ? "NUL" : "/dev/null";
const PRIVATE_COMPONENT = /^(?:\.(?:git|ssh|codex|claude|gemini|pi|beichen|env(?:\..*)?)|auth\.json|credentials\.json)$/i;
const OPERATIONS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer", "index.lock"];
const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction"];

function commitMessage(value) {
  if (typeof value !== "string" || value.includes("\0") || Buffer.byteLength(value) > 16 * 1024) throw issue("message_invalid");
  const message = value.replace(/\r\n/g, "\n");
  const subject = message.split("\n", 1)[0];
  if (!subject.trim() || subject.length > 240 || /[\x00-\x08\x0b-\x1f\x7f]/.test(message)) throw issue("message_invalid");
  return message.endsWith("\n") ? message : message + "\n";
}

function safeChangedPath(value) {
  let name;
  try { name = relativePath(value); } catch { throw issue("path_unavailable"); }
  if (name !== value || name.split("/").some((part) => PRIVATE_COMPONENT.test(part))) throw issue("path_unavailable");
  return name;
}

function changesFrom(output) {
  let tokens;
  try { tokens = new TextDecoder("utf-8", { fatal: true }).decode(output).split("\0"); }
  catch { throw issue("path_unavailable"); }
  if (tokens.pop() !== "") throw issue("git_response_invalid");
  const changes = [];
  for (let index = 0; index < tokens.length; index++) {
    if (changes.length >= FILE_LIMIT) throw issue("too_many_changes");
    const status = tokens[index];
    if (!/^(?:[AMDT]|[RC]\d{1,3})$/.test(status)) throw issue("index_unavailable");
    const first = safeChangedPath(tokens[++index]);
    const renamed = /^[RC]/.test(status);
    changes.push({ status: status[0], path: renamed ? safeChangedPath(tokens[++index]) : first,
      ...(renamed ? { from: first } : {}) });
  }
  if (!changes.length) throw issue("no_staged_changes");
  return changes;
}

async function ensureCommitPolicy(git, { root, gitDir }) {
  const [hookPath, localHooks, operations, signing, encoding] = await Promise.all([
    git(root, ["config", "--path", "--get", "core.hooksPath"], { allowed: [0, 1] }),
    git(root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]),
    Promise.all(OPERATIONS.map((file) => statIfPresent(path.join(gitDir, file)))),
    git(root, ["config", "--type=bool", "--get", "commit.gpgSign"], { allowed: [0, 1] }),
    git(root, ["config", "--get", "i18n.commitEncoding"], { allowed: [0, 1] }),
  ]);
  if (operations.some(Boolean)) throw issue("git_operation_in_progress");
  if (signing.text() === "true") throw issue("signing_required");
  if (encoding.code === 0 && !/^utf-?8$/i.test(encoding.text())) throw issue("commit_encoding_unsupported");
  const hooks = hookPath.code === 0 ? path.resolve(root, hookPath.text()) : localHooks.text();
  if (!path.isAbsolute(hooks)) throw issue("hooks_unavailable");
  if (hookPath.code === 0 && /^\s*$/.test(hookPath.text())) throw issue("hooks_unavailable");
  if ((await Promise.all(COMMIT_HOOKS.map((name) => statIfPresent(path.join(hooks, name))))).some(Boolean)) {
    throw issue("commit_hooks_configured");
  }
}

async function identity(git, root, type) {
  const part = await git(root, ["var", "GIT_" + type + "_IDENT"], { allowed: [0, 128] });
  const value = part.text().match(/^(.+ <[^<>\r\n]+>) \d+ [+-]\d{4}$/)?.[1];
  if (part.code || !value || value.length > 1024) throw issue("identity_unavailable");
  return value;
}

async function withFrozenIndex({ gitDir }, stateDir, use) {
  const source = path.join(gitDir, "index");
  const before = await statIfPresent(source);
  if (!before?.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > INDEX_LIMIT) throw issue("index_unavailable");
  const scratch = await fs.mkdtemp(path.join(stateDir, "index-preview-"));
  const index = path.join(scratch, "index");
  try {
    await fs.copyFile(source, index);
    const after = await statIfPresent(source);
    if (!after || ["dev", "ino", "size", "mtimeMs", "ctimeMs"].some((key) => before[key] !== after[key])) throw issue("index_changed");
    return await use(index);
  } finally {
    for (const file of [index + ".lock", index]) await fs.unlink(file).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await fs.rmdir(scratch);
  }
}

async function captureCommit(git, repository, stateDir, message) {
  const { root, gitDir } = repository;
  const branch = await branchState(git, root);
  await ensureCommitPolicy(git, repository);
  const [author, committer, staged] = await Promise.all([
    identity(git, root, "AUTHOR"), identity(git, root, "COMMITTER"),
    withFrozenIndex(repository, stateDir, async (index) => {
      const tree = await git(root, ["-c", "core.splitIndex=false", "write-tree"], { index, allowed: [0, 128] });
      if (tree.code) throw issue("index_unavailable");
      const changes = await git(root, ["diff", "--cached", "--name-status", "-z", "--no-ext-diff", "--no-textconv",
        "--find-renames", ...(branch.head ? [branch.head] : []), "--"], { index });
      return { tree: objectId(tree.text()), changes: changesFrom(changes.output) };
    }),
  ]);
  const current = await branchState(git, root);
  if (current.ref !== branch.ref || current.head !== branch.head) throw issue("checkout_changed");
  return { gitDir, ...branch, ...staged, author, committer, message };
}

async function createCommit(git, root, proposal) {
  const args = ["-c", "i18n.commitEncoding=UTF-8", "commit-tree", objectId(proposal.tree), "--no-gpg-sign",
    ...(proposal.head ? ["-p", objectId(proposal.head)] : []), "-F", "-"];
  const oid = objectId((await git(root, args, { input: proposal.message })).text());
  const { output } = await git(root, ["cat-file", "commit", oid]);
  const start = output.indexOf("\n\n");
  if (start === -1 || !output.subarray(start + 2).equals(Buffer.from(proposal.message))) throw issue("commit_integrity");
  const header = output.toString("utf8", 0, start).split("\n");
  if (header[0] !== "tree " + proposal.tree || (proposal.head && header[1] !== "parent " + proposal.head) ||
      !header.some((line) => line.startsWith("author " + proposal.author + " ")) ||
      !header.some((line) => line.startsWith("committer " + proposal.committer + " "))) throw issue("commit_integrity");
  return oid;
}

async function advanceBranch(git, root, proposal, oid) {
  const ref = branchRef(proposal.ref);
  const next = objectId(oid);
  const prior = proposal.head ? objectId(proposal.head) : "0".repeat(next.length);
  try {
    // The approved full ref remains the only possible target if HEAD changes independently.
    await git(root, ["-c", "core.hooksPath=" + SAFE_HOOK_PATH, "update-ref", "--no-deref", "--create-reflog",
      "-m", "Workbench approved commit", ref, next, prior]);
  } catch (error) {
    const observed = await gitRef(git, root, ref).catch(() => undefined);
    if (observed === next) return;
    if (observed !== undefined && error.gitCode === 128 && /cannot lock ref|reference already exists/.test(error.detail ?? "")) {
      throw issue("checkout_changed");
    }
    throw error;
  }
}

function publicCommit(entry) {
  const { gitDir: _gitDir, committer: _committer, ...proposal } = entry.proposal;
  const { id, status, fingerprint: digest, createdAt, expiresAt, receipt, issue: problem } = entry;
  return { id, status, fingerprint: digest, createdAt, expiresAt, ...proposal, ...(receipt ? { receipt } : {}), ...(problem ? { issue: problem } : {}) };
}

class GitCommitService {
  constructor({ git, stateDir, workspaceStateDir, store = new GitPublicationStore(path.join(stateDir, "git-publication.sqlite")) }) {
    this.git = git;
    this.stateDir = stateDir;
    this.workspaceStateDir = workspaceStateDir;
    this.store = store;
  }

  async scope(input) {
    const scope = await currentScope(input);
    const storage = await realDirectory(this.stateDir);
    if (pathKey(scope.cwd) === pathKey(storage) || isInside(scope.cwd, storage)) throw issue("storage_unavailable");
    const repository = await repositoryFor(this.git, scope);
    if (pathKey(repository.gitDir) === pathKey(storage) || isInside(repository.gitDir, storage)) throw issue("storage_unavailable");
    return { ...scope, repository, storage };
  }

  async preview(input, { message }) {
    const exact = commitMessage(message);
    const scope = await this.scope(input);
    const proposal = await captureCommit(this.git, scope.repository, scope.storage, exact);
    scope.assertCurrent?.();
    return publicCommit(this.store.create(scope, "commit", proposal));
  }

  async reconcile(scope, entry) {
    if (["applying", "uncertain"].includes(entry.status) && !processIsActive(entry.owner)) {
      if (pathKey(scope.repository.gitDir) !== pathKey(entry.proposal.gitDir)) throw issue("checkout_changed");
      const reached = entry.candidate && await gitRef(this.git, scope.cwd, branchRef(entry.proposal.ref)) === entry.candidate;
      scope.assertCurrent?.();
      return this.store.reconcile(scope, entry.id, reached ? {
        oid: entry.candidate, ref: entry.proposal.ref, tree: entry.proposal.tree,
      } : null);
    }
    return entry;
  }

  async details(input, { id }) {
    const scope = await this.scope(input);
    return publicCommit(await this.reconcile(scope, this.store.get(scope, id, "commit")));
  }

  async history(input) {
    return this.store.history(await this.scope(input));
  }

  async confirm(input, { id, fingerprint: digest }) {
    const scope = await this.scope(input);
    const initial = this.store.get(scope, id, "commit");
    if (initial.fingerprint !== digest) throw issue("approval_invalid");
    if (initial.status !== "preview") return publicCommit(await this.reconcile(scope, initial));
    let leased = false;
    try {
      return await this.confirmLeased(scope, id, digest, initial, () => { leased = true; });
    } catch (error) {
      // A concurrent patch, checkpoint restore or recovery holds the same workspace image lease.
      if (!leased && !/^git_publish_[a-z_]+$/.test(error?.message ?? "")) throw Object.assign(issue("workspace_busy"), { cause: error });
      throw error;
    }
  }

  confirmLeased(scope, id, digest, initial, entered) {
    return withWorkspaceImageLease({ cwd: scope.cwd, stateDir: this.workspaceStateDir }, async () => {
      entered();
      scope.assertCurrent?.();
      const fresh = await captureCommit(this.git, scope.repository, scope.storage, initial.proposal.message);
      if (fingerprint("commit", fresh) !== digest) throw issue("index_or_checkout_changed");
      scope.assertCurrent?.();
      const { entry, claimed } = this.store.claim(scope, id, "commit", digest);
      if (!claimed) return publicCommit(entry);

      let refStarted = false;
      let oid;
      try {
        oid = await createCommit(this.git, scope.cwd, fresh);
        this.store.stageCandidate(id, oid);
        const final = await captureCommit(this.git, await repositoryFor(this.git, scope), scope.storage, fresh.message);
        if (fingerprint("commit", final) !== digest) throw issue("index_or_checkout_changed");
        scope.assertCurrent?.();
        refStarted = true;
        await advanceBranch(this.git, scope.cwd, fresh, oid);
      } catch (error) {
        const problem = /^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message : "git_publish_unavailable";
        const status = refStarted && problem !== "git_publish_checkout_changed" ? "uncertain" : "failed";
        return publicCommit(this.store.finish(scope, id, status, { issue: problem }));
      }
      return publicCommit(this.store.finish(scope, id, "applied", { receipt: { oid, tree: fresh.tree, ref: fresh.ref } }));
    });
  }
}

module.exports = { GitCommitService, commitMessage, captureCommit };
