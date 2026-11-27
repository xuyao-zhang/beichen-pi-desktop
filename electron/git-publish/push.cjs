"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isInside, pathKey, realDirectory } = require("../workspace/workspace-paths.cjs");
const { issue, branchRef, currentScope, repositoryFor, branchState } = require("./git.cjs");
const { fingerprint } = require("./store.cjs");

const REMOTE_NAME = /^[a-z\d][a-z\d._-]{0,127}$/i;

async function configuredTarget(git, cwd, name, allowLocalRemote) {
  if (!REMOTE_NAME.test(name ?? "")) throw issue("remote_invalid");
  const urls = await git(cwd, ["remote", "get-url", "--push", "--all", name], { allowed: [0, 2] });
  if (urls.code) throw issue("remote_unavailable");
  const address = urls.text();
  if (!address || address.length > 2048 || /[\x00-\x1f\x7f]/.test(address)) throw issue("remote_ambiguous");
  if (path.isAbsolute(address) && allowLocalRemote) {
    const directory = await realDirectory(address).catch(() => { throw issue("remote_unavailable"); });
    if (!await allowLocalRemote(directory)) throw issue("remote_unavailable");
    if ((await git(directory, ["rev-parse", "--is-bare-repository"])).text() !== "true") throw issue("remote_unavailable");
    return { remote: name, address: directory, protocol: "file" };
  }
  let url;
  try { url = new URL(address); } catch { throw issue("remote_protocol_unsupported"); }
  if (url.protocol !== "https:") throw issue("remote_protocol_unsupported");
  if (url.username || url.password || url.search || url.hash) throw issue("remote_embedded_credentials");
  if (!url.hostname || url.pathname === "/" || address.includes("\\")) throw issue("remote_invalid");
  return { remote: name, address: url.href, protocol: "https" };
}

async function capturePush(git, scope, { remote, targetRef }, allowLocalRemote) {
  const repository = await repositoryFor(git, scope);
  const [{ ref: sourceRef, head: commit }, target] = await Promise.all([
    branchState(git, repository.root), configuredTarget(git, repository.root, remote, allowLocalRemote),
  ]);
  if (!commit) throw issue("commit_required");
  const destinationRef = branchRef(targetRef ?? sourceRef);
  scope.assertCurrent?.();
  return { gitDir: repository.gitDir, sourceRef, commit, ...target, destinationRef };
}

async function withObjectView(git, source, stateDir, use) {
  const [objectPath, format] = await Promise.all([
    git(source, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]),
    git(source, ["rev-parse", "--show-object-format"]),
  ]);
  const objects = await realDirectory(objectPath.text());
  const objectFormat = format.text();
  if (!["sha1", "sha256"].includes(objectFormat) || /[\r\n]/.test(objects)) throw issue("git_response_invalid");
  const directory = await fs.mkdtemp(path.join(stateDir, "push-objects-"));
  const env = { GIT_CONFIG_GLOBAL: path.join(directory, "unused-config"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" };
  try {
    await git(directory, ["init", "--bare", "--template=", "--object-format=" + objectFormat], { networkEnv: env });
    await fs.writeFile(path.join(directory, "objects", "info", "alternates"), objects.replaceAll("\\", "/") + "\n", { flag: "wx", mode: 0o600 });
    return await use(directory, env);
  } finally {
    const real = await realDirectory(directory);
    if (!isInside(stateDir, real) || pathKey(path.dirname(real)) !== pathKey(stateDir) || pathKey(real) !== pathKey(directory)) {
      throw issue("storage_unavailable");
    }
    await fs.rm(real, { recursive: true, force: true });
  }
}

function inputHeaders(target, header) {
  if (header === undefined || header === null) return {};
  if (target.protocol !== "https" || typeof header !== "string" || header.length > 8192 ||
      !/^(?:Basic|Bearer) [A-Za-z0-9+/_=.-]+$/.test(header)) throw issue("credential_invalid");
  return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http." + target.address + ".extraHeader", GIT_CONFIG_VALUE_0: "Authorization: " + header };
}

function parsePush(output, target) {
  const lines = output.text().split(/\r?\n/).map((line) => line.split("\t")).filter((fields) => fields.length === 3);
  if (lines.length !== 1 || lines[0][1] !== target.commit + ":" + target.destinationRef) throw issue("push_receipt_unavailable");
  const flag = lines[0][0];
  if (flag === "!") throw issue("push_rejected");
  const states = { " ": "fast-forward", "=": "up-to-date", "*": "created" };
  if (output.code || !Object.hasOwn(states, flag)) throw issue("push_receipt_unavailable");
  return { commit: target.commit, destination: target.address, ref: target.destinationRef, result: states[flag] };
}

function publicPush(entry) {
  const { gitDir: _gitDir, address, ...target } = entry.proposal;
  const { id, fingerprint: digest, status, issue: problem, createdAt, expiresAt, receipt } = entry;
  return { id, fingerprint: digest, status, createdAt, expiresAt, ...target, destination: address,
    ...(problem ? { issue: problem } : {}), ...(receipt ? { receipt } : {}) };
}

class GitPushService {
  constructor({ git, store, stateDir, allowLocalRemote, authorizationHeader }) {
    Object.assign(this, { git, store, stateDir, allowLocalRemote, authorizationHeader });
  }

  async scope(input) {
    const scope = await currentScope(input);
    const storage = await realDirectory(this.stateDir);
    if (pathKey(scope.cwd) === pathKey(storage) || isInside(scope.cwd, storage)) throw issue("storage_unavailable");
    return { ...scope, storage };
  }

  async remotes(input) {
    const scope = await this.scope(input);
    await repositoryFor(this.git, scope);
    const names = (await this.git(scope.cwd, ["remote"])).text().split(/\r?\n/).filter((name) => REMOTE_NAME.test(name));
    if (names.length > 100) throw issue("too_many_remotes");
    const result = [];
    for (const name of names) {
      try {
        const { protocol, address } = await configuredTarget(this.git, scope.cwd, name, this.allowLocalRemote);
        result.push({ name, protocol, destination: address });
      } catch (error) {
        result.push({ name, issue: /^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message : "git_publish_remote_unavailable" });
      }
      scope.assertCurrent?.();
    }
    return result;
  }

  async preview(input, proposal) {
    const scope = await this.scope(input);
    const target = await capturePush(this.git, scope, proposal, this.allowLocalRemote);
    return publicPush(this.store.create(scope, "push", target));
  }

  async details(input, { id }) {
    const scope = await this.scope(input);
    const row = this.store.get(scope, id, "push");
    return publicPush(["applying", "uncertain"].includes(row.status) ? this.store.reconcile(scope, id, null) : row);
  }

  async confirm(input, { id, fingerprint: digest }) {
    const scope = await this.scope(input);
    const original = this.store.get(scope, id, "push");
    if (original.fingerprint !== digest) throw issue("approval_invalid");
    if (original.status !== "preview") return this.details(scope, { id });
    const options = { remote: original.proposal.remote, targetRef: original.proposal.destinationRef };
    const target = await capturePush(this.git, scope, options, this.allowLocalRemote);
    if (fingerprint("push", target) !== digest) throw issue("remote_or_commit_changed");
    const { entry, claimed } = this.store.claim(scope, id, "push", digest);
    if (!claimed) return publicPush(entry);

    let requested = false;
    let receipt;
    try {
      await withObjectView(this.git, scope.cwd, scope.storage, async (directory, env) => {
        const header = target.protocol === "https" ? await this.authorizationHeader?.({ cwd: scope.cwd, sessionId: scope.sessionId,
          origin: new URL(target.address).origin, destination: target.address, remote: target.remote, operation: "push" }) : undefined;
        const credentials = inputHeaders(target, header);
        const final = await capturePush(this.git, scope, options, this.allowLocalRemote);
        if (fingerprint("push", final) !== digest) throw issue("remote_or_commit_changed");
        scope.assertCurrent?.();
        this.store.stageCandidate(id, target.commit);
        requested = true;
        const output = await this.git(directory, ["-c", "http.followRedirects=false", "push", "--porcelain", "--no-follow-tags",
          "--recurse-submodules=no", "--", target.address, target.commit + ":" + target.destinationRef], {
          allowed: [0, 1], timeout: 30_000, networkEnv: { ...env, ...credentials, GIT_ALLOW_PROTOCOL: target.protocol },
        });
        receipt = parsePush(output, target);
      });
    } catch (error) {
      if (!receipt) {
        const problem = /^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message : "git_publish_unavailable";
        return publicPush(this.store.finish(scope, id, requested && problem !== "git_publish_push_rejected" ? "uncertain" : "failed", { issue: problem }));
      }
      return publicPush(this.store.finish(scope, id, "applied", { receipt, issue: "git_publish_scratch_cleanup_failed" }));
    }
    return publicPush(this.store.finish(scope, id, "applied", { receipt }));
  }
}

module.exports = { GitPushService, capturePush };
