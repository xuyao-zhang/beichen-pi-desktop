"use strict";

const { branchRef, currentScope, issue, objectId } = require("./git.cjs");
const { capturePush } = require("./push.cjs");
const { githubRepository } = require("./github-credentials.cjs");
const { fingerprint } = require("./store.cjs");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const GITHUB_API = "https://api.github.com";
const MAX_RESPONSE = 1024 * 1024;
const CHECK_STATES = new Set(["queued", "in_progress", "completed", "waiting", "requested", "pending"]);
const CONCLUSIONS = new Set(["action_required", "cancelled", "failure", "neutral", "success", "skipped", "stale", "timed_out", "startup_failure"]);
const REPAIRABLE = new Set(["failure", "timed_out", "startup_failure"]);
const failedCheck = (value) => value?.status === "completed" && REPAIRABLE.has(value.conclusion);
const branchName = (ref) => branchRef(ref).slice("refs/heads/".length);
const sha = (commit) => {
  if (!/^[a-f0-9]{40}$/.test(objectId(commit))) throw issue("github_object_format_unsupported");
  return commit;
};

function apiOrigin(value, allowLoopback) {
  const url = new URL(value ?? GITHUB_API);
  if (url.href === GITHUB_API + "/") return url.origin;
  if (allowLoopback === true && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port && url.href === url.origin + "/") {
    return url.origin;
  }
  throw issue("github_endpoint_invalid");
}

async function boundedJson(response) {
  const length = Number(response.headers.get("content-length"));
  if (!response.body || length > MAX_RESPONSE || !/application\/(?:json|[^;]+\+json)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel().catch(() => {});
    throw issue("github_response_invalid");
  }
  const stream = response.body.getReader();
  const blocks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) throw issue("github_response_invalid");
      blocks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(blocks, size)));
  } catch {
    await stream.cancel().catch(() => {});
    throw issue("github_response_invalid");
  }
}

function location(target) {
  return "/repos/" + encodeURIComponent(target.owner) + "/" + encodeURIComponent(target.repo);
}

class GithubRest {
  constructor(apiBase, allowLoopback) { this.origin = apiOrigin(apiBase, allowLoopback); }

  async request(target, endpoint, token, body) {
    if (getActivePrivacyGate()?.isAirGapped?.()) {
      throw issue("airgap_network_blocked");
    }
    let response;
    try {
      response = await fetch(this.origin + location(target) + endpoint, {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: {
          "Accept": "application/vnd.github+json", "Authorization": "Bearer " + token, "User-Agent": "Beichen-Workbench",
          "X-GitHub-Api-Version": "2026-03-10", ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw issue("github_network_unavailable"); }
    const expected = body === undefined ? 200 : 201;
    if (response.status !== expected) {
      await response.body?.cancel().catch(() => {});
      const status = response.status;
      const problem = issue([401, 403].includes(status) ? "github_access_denied"
        : status === 404 ? "github_not_found" : status === 422 ? "github_request_rejected"
          : status === 429 ? "github_rate_limited" : "github_response_invalid");
      problem.httpStatus = status;
      throw problem;
    }
    return boundedJson(response);
  }

  async ref(target, ref, token) {
    const suffix = branchName(ref).split("/").map(encodeURIComponent).join("/");
    const found = await this.request(target, "/git/ref/heads/" + suffix, token);
    if (found?.ref !== ref || found.object?.type !== "commit") throw issue("github_response_invalid");
    return sha(found.object.sha);
  }
}

function pullRequestInput(input) {
  if (!input || typeof input.title !== "string" || !input.title.trim() || input.title.length > 240 || /[\x00-\x1f\x7f]/.test(input.title) ||
      (input.body !== undefined && (typeof input.body !== "string" || input.body.includes("\0") || Buffer.byteLength(input.body) > 24 * 1024)) ||
      (input.draft !== undefined && typeof input.draft !== "boolean")) throw issue("pull_request_invalid");
  return {
    remote: input.remote, targetRef: input.headRef, baseRef: branchRef(input.baseRef),
    title: input.title, body: input.body ?? "", draft: input.draft ?? false,
  };
}

function exactLink(value, expected) {
  try {
    const url = new URL(value);
    return url.href.toLowerCase() === expected.toLowerCase() ? url.href : undefined;
  } catch { return undefined; }
}

function pullReceipt(rest, proposal, value, baseCommit) {
  const { target, headRef, baseRef, commit } = proposal;
  const fullName = target.owner + "/" + target.repo;
  if (!Number.isSafeInteger(value?.number) || value.number < 1 || value?.head?.ref !== branchName(headRef) ||
      value?.base?.ref !== branchName(baseRef) ||
      value.head.repo?.full_name?.toLowerCase() !== fullName || value.base.repo?.full_name?.toLowerCase() !== fullName ||
      value.title !== proposal.title || (value.body ?? "") !== proposal.body || value.draft !== proposal.draft) {
    throw issue("github_response_invalid");
  }
  const number = value.number;
  const html = "https://github.com/" + fullName + "/pull/" + number;
  const officialUrl = typeof value.html_url === "string" && value.html_url.toLowerCase() === html ? value.html_url : undefined;
  if (!officialUrl) throw issue("github_response_invalid");
  const actual = sha(value.head.sha);
  const base = sha(value.base.sha);
  const api = rest.origin + location(target);
  const commentsUrl = exactLink(value.comments_url, api + "/issues/" + number + "/comments");
  const statusesUrl = exactLink(value.statuses_url, api + "/statuses/" + actual);
  return {
    number, url: officialUrl, head: actual, base, commit,
    ...(commentsUrl ? { commentsUrl } : {}), ...(statusesUrl ? { statusesUrl } : {}),
    matchedHead: actual === commit, matchedBase: base === baseCommit,
  };
}

function checkLink(value, target) {
  try {
    const url = new URL(value);
    const root = "/" + target.owner + "/" + target.repo + "/";
    if (url.origin === "https://github.com" && !url.username && !url.password && url.pathname.toLowerCase().startsWith(root)) return url.href;
  } catch {}
}

function statusReceipt(proposal, checks, legacy) {
  const { commit, target } = proposal;
  if (!Number.isSafeInteger(checks?.total_count) || !Array.isArray(checks.check_runs) || checks.total_count < checks.check_runs.length ||
      checks.check_runs.length > 50 || !Array.isArray(legacy?.statuses) || legacy.statuses.length > 50 || legacy.sha !== commit ||
      !["failure", "pending", "success"].includes(legacy.state) || !Number.isSafeInteger(legacy.total_count) || legacy.total_count < legacy.statuses.length) {
    throw issue("github_response_invalid");
  }
  const runs = checks.check_runs.map((run) => {
    if (!Number.isSafeInteger(run?.id) || run.id < 1 || run.head_sha !== commit || !CHECK_STATES.has(run.status) ||
        (run.conclusion != null && !CONCLUSIONS.has(run.conclusion)) || typeof run.name !== "string") throw issue("github_response_invalid");
    const url = checkLink(run.html_url, target);
    return { id: run.id, name: run.name.slice(0, 240), status: run.status, conclusion: run.conclusion ?? null, ...(url ? { url } : {}) };
  });
  const statuses = legacy.statuses.map((value) => {
    if (!["error", "failure", "pending", "success"].includes(value?.state) || typeof value.context !== "string") throw issue("github_response_invalid");
    const url = checkLink(value.target_url, target);
    return { context: value.context.slice(0, 240), state: value.state, ...(url ? { url } : {}) };
  });
  return { commit, observedAt: Date.now(), checks: runs, checkCount: checks.total_count,
    legacy: { state: legacy.state, total: legacy.total_count, statuses } };
}

function publicGithub(entry) {
  const { gitDir: _gitDir, credentialRevision: _credential, ...proposal } = entry.proposal;
  const { id, fingerprint: digest, status, issue: problem, createdAt, expiresAt, receipt } = entry;
  return { id, fingerprint: digest, status, createdAt, expiresAt, ...proposal, ...(problem ? { issue: problem } : {}), ...(receipt ? { receipt } : {}) };
}

class GitHubPublicationService {
  constructor({ git, store, credentials, apiBase, allowLoopback = false }) {
    Object.assign(this, { git, store, credentials });
    this.rest = new GithubRest(apiBase, allowLoopback);
  }

  async capture(scope, { remote, targetRef }, operation) {
    const push = await capturePush(this.git, scope, { remote, targetRef });
    const target = githubRepository(push.address);
    const credentialRevision = this.credentials.revision(scope.cwd, target, operation);
    return { gitDir: push.gitDir, remote, target, headRef: push.destinationRef, sourceRef: push.sourceRef,
      commit: sha(push.commit), credentialRevision };
  }

  async previewPullRequest(input, proposal) {
    const scope = await currentScope(input);
    const { remote, targetRef, baseRef, title, body, draft } = pullRequestInput(proposal);
    const capture = await this.capture(scope, { remote, targetRef }, "pull-request");
    if (baseRef === capture.headRef) throw issue("pull_request_invalid");
    scope.assertCurrent?.();
    return publicGithub(this.store.create(scope, "pull-request", { ...capture, baseRef, title, body, draft }));
  }

  async verifiedPull(scope, proposal) {
    const { remote, headRef, gitDir, sourceRef, commit, credentialRevision, target } = proposal;
    const actual = await this.capture(scope, { remote, targetRef: headRef }, "pull-request");
    if (fingerprint("pull-request", actual) !== fingerprint("pull-request", { gitDir, remote, target, headRef, sourceRef, commit, credentialRevision })) {
      throw issue("remote_or_commit_changed");
    }
  }

  async confirmPullRequest(input, { id, fingerprint: digest }) {
    const scope = await currentScope(input);
    const prior = this.store.get(scope, id, "pull-request");
    if (prior.fingerprint !== digest) throw issue("approval_invalid");
    if (prior.status !== "preview") return this.details(scope, { id }, "pull-request");
    const proposal = prior.proposal;
    await this.verifiedPull(scope, proposal);
    scope.assertCurrent?.();
    const { entry, claimed } = this.store.claim(scope, id, "pull-request", digest);
    if (!claimed) return publicGithub(entry);
    const { target, headRef, baseRef, commit, credentialRevision } = proposal;
    const token = () => this.credentials.token(scope.cwd, target, "pull-request", credentialRevision);
    let submitted = false;
    try {
      const base = await this.rest.ref(target, baseRef, token());
      await this.verifiedPull(scope, proposal);
      scope.assertCurrent?.();
      const head = await this.rest.ref(target, headRef, token());
      if (head !== commit) throw issue("github_head_changed");
      scope.assertCurrent?.();
      this.store.stageCandidate(id, commit);
      const verified = token();
      submitted = true;
      const value = await this.rest.request(target, "/pulls", verified, {
        title: proposal.title, body: proposal.body, head: branchName(headRef), base: branchName(baseRef), draft: proposal.draft,
      });
      const receipt = pullReceipt(this.rest, proposal, value, base);
      return publicGithub(this.store.finish(scope, id, receipt.matchedHead ? "applied" : "uncertain",
        { receipt, ...(!receipt.matchedHead ? { issue: "git_publish_github_head_changed" } : {}) }));
    } catch (error) {
      const problem = /^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message : "git_publish_unavailable";
      const definite = [401, 403, 404, 422, 429].includes(error.httpStatus);
      return publicGithub(this.store.finish(scope, id, submitted && !definite ? "uncertain" : "failed", { issue: problem }));
    }
  }

  async previewChecks(input, { remote, pullRequestId }) {
    const scope = await currentScope(input);
    let proposal;
    if (pullRequestId) {
      const parent = this.store.get(scope, pullRequestId, "pull-request");
      if (remote !== undefined || parent.status !== "applied" || !parent.receipt?.matchedHead) throw issue("pull_request_invalid");
      const { target, commit, headRef, remote: selected } = parent.proposal;
      proposal = { remote: selected, target, headRef, commit, pullRequestId,
        credentialRevision: this.credentials.revision(scope.cwd, target, "checks") };
    } else {
      proposal = await this.capture(scope, { remote }, "checks");
    }
    scope.assertCurrent?.();
    return publicGithub(this.store.create(scope, "checks", proposal));
  }

  async confirmChecks(input, { id, fingerprint: digest }) {
    const scope = await currentScope(input);
    const prior = this.store.get(scope, id, "checks");
    if (prior.fingerprint !== digest) throw issue("approval_invalid");
    if (prior.status !== "preview") return this.details(scope, { id }, "checks");
    const { proposal } = prior;
    if (!proposal.pullRequestId && fingerprint("checks", await this.capture(scope, { remote: proposal.remote }, "checks")) !== digest) {
      throw issue("remote_or_commit_changed");
    }
    scope.assertCurrent?.();
    const { entry, claimed } = this.store.claim(scope, id, "checks", digest);
    if (!claimed) return publicGithub(entry);
    try {
      const { commit, target, credentialRevision } = proposal;
      const token = this.credentials.token(scope.cwd, target, "checks", credentialRevision);
      const prefix = "/commits/" + sha(commit);
      const [checks, legacy] = await Promise.all([
        this.rest.request(target, prefix + "/check-runs?filter=latest&per_page=50", token),
        this.rest.request(target, prefix + "/status?per_page=50", token),
      ]);
      const receipt = statusReceipt(proposal, checks, legacy);
      return publicGithub(this.store.finish(scope, id, "applied", { receipt }));
    } catch (error) {
      const problem = /^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message : "git_publish_unavailable";
      return publicGithub(this.store.finish(scope, id, "failed", { issue: problem }));
    }
  }

  async details(input, { id }, kind) {
    const scope = await currentScope(input);
    const row = this.store.get(scope, id, kind);
    if (!["pull-request", "checks"].includes(row.kind)) throw issue("operation_invalid");
    return publicGithub(row.status === "applying" ? this.store.reconcile(scope, id, null) : row);
  }

  async checkAnnotations(scope, { target, commit, check, credentialRevision }) {
    if (!Number.isSafeInteger(check?.id) || check.id < 1 || !failedCheck(check)) throw issue("ci_check_invalid");
    const token = () => this.credentials.token(scope.cwd, target, "checks", credentialRevision);
    const endpoint = "/check-runs/" + check.id;
    scope.assertCurrent?.();
    const observed = await this.rest.request(target, endpoint, token());
    if (observed?.id !== check.id || observed.head_sha !== sha(commit) || !failedCheck(observed) || observed.conclusion !== check.conclusion) {
      throw issue("ci_check_changed");
    }
    scope.assertCurrent?.();
    const response = await this.rest.request(target, endpoint + "/annotations?per_page=16", token());
    scope.assertCurrent?.();
    if (!Array.isArray(response) || response.length > 16) throw issue("github_response_invalid");
    return response;
  }
}

module.exports = { GitHubPublicationService, failedCheck };
