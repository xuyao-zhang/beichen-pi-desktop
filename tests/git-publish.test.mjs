import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withWorkspaceImageLease } from "../electron/workspace/apply-patch.cjs";
import { createGit, resolveGitExecutable } from "../electron/git-publish/git.cjs";
import { GitCommitService } from "../electron/git-publish/commit.cjs";
import { GitPushService } from "../electron/git-publish/push.cjs";
import { GitHubPublicationService } from "../electron/git-publish/github.cjs";
import { GithubCredentials } from "../electron/git-publish/github-credentials.cjs";
import { registerGitPublishIpc } from "../electron/git-publish/ipc.cjs";
import { GitMessageService, openNativeMessageReviewer } from "../electron/git-publish/message.cjs";

async function fixture(t, options = {}) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-git-publish-test-"));
  const cwd = path.join(root, "source");
  const stateDir = path.join(root, "data");
  const workspaceStateDir = path.join(root, "workbench");
  await fs.mkdir(cwd);
  const git = createGit({ executable: await resolveGitExecutable(), configNoSystem: true, configGlobal: path.join(root, "missing-git-config") });
  const run = (args, extra) => git(cwd, args, extra);
  await run(["init", "--initial-branch=main"]);
  await run(["config", "user.name", "Workbench Fixture"]);
  await run(["config", "user.email", "fixture@invalid"]);
  await run(["config", "core.autocrlf", "false"]);
  const p = (name) => path.join(cwd, name);
  await fs.writeFile(p("selected.txt"), "approved baseline\n");
  await fs.writeFile(p("independent.txt"), "independent baseline\n");
  if (!options.unborn) {
    await run(["add", "--", "selected.txt", "independent.txt"]);
    await run(["commit", "-qm", "Baseline"]);
    await fs.writeFile(p("selected.txt"), "approved staged text\n");
    await fs.writeFile(p("independent.txt"), "independent unfinished work\n");
  }
  await run(["add", "--", "selected.txt"]);
  let service = new GitCommitService({ git, stateDir, workspaceStateDir });
  const disposals = [];
  t.after(async () => {
    for (const release of disposals) await release();
    service.store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, stateDir, workspaceStateDir, git, run, p, scope: { cwd, sessionId: "native-session" },
    get service() { return service; },
    onClose(release) { disposals.push(release); },
    reopen() { service.store.close(); service = new GitCommitService({ git, stateDir, workspaceStateDir }); return service; },
  };
}

test("approval commits the exact staged tree and selected message while preserving native index and independent working files", async (t) => {
  const f = await fixture(t);
  const old = (await f.run(["rev-parse", "HEAD"])).text();
  const nativeIndex = f.p(".git/index");
  const indexBefore = await fs.readFile(nativeIndex);
  const proposal = await f.service.preview(f.scope, { message: "修复 selected file\r\n\r\nReviewed staged change." });
  assert.equal(proposal.status, "preview");
  assert.equal(proposal.head, old);
  assert.equal(proposal.ref, "refs/heads/main");
  assert.deepEqual(proposal.changes, [{ status: "M", path: "selected.txt" }]);
  assert.match(proposal.author, /Workbench Fixture/);
  assert.equal(proposal.message, "修复 selected file\n\nReviewed staged change.\n");
  assert.equal((await f.run(["rev-parse", "HEAD"])).text(), old);
  assert.deepEqual(await fs.readFile(nativeIndex), indexBefore);
  const fakedApproval = { id: proposal.id, fingerprint: "0".repeat(64) };
  await assert.rejects(f.service.confirm(f.scope, fakedApproval), /git_publish_approval_invalid/);
  await assert.rejects(f.service.confirm({ ...f.scope, sessionId: "sibling-session" }, proposal), /git_publish_not_found/);
  await fs.writeFile(f.p("independent.txt"), "external edit retained\n");
  const applied = await f.service.confirm(f.scope, proposal);
  assert.equal(applied.status, "applied", applied.issue);
  assert.equal(applied.receipt.tree, proposal.tree);
  assert.equal(applied.receipt.oid, (await f.run(["rev-parse", "HEAD"])).text());
  const commit = (await f.run(["cat-file", "commit", applied.receipt.oid])).output.toString("utf8");
  assert(commit.endsWith("\n\n" + proposal.message));
  assert(commit.includes("parent " + old));
  assert.equal((await f.run(["show", "HEAD:selected.txt"])).text(), "approved staged text");
  assert.equal((await f.run(["show", "HEAD:independent.txt"])).text(), "independent baseline");
  assert.equal(await fs.readFile(f.p("independent.txt"), "utf8"), "external edit retained\n");
  assert.deepEqual(await fs.readFile(nativeIndex), indexBefore);
  assert.deepEqual(await f.reopen().confirm(f.scope, proposal), applied);
});

test("reviewed index or branch drift, a stale session, and a real workspace lease all fence native ref updates", async (t) => {
  const f = await fixture(t);
  const original = (await f.run(["rev-parse", "HEAD"])).text();
  const first = await f.service.preview(f.scope, { message: "Review staging" });
  await fs.writeFile(f.p("selected.txt"), "new staged bytes require review\n");
  await f.run(["add", "--", "selected.txt"]);
  await assert.rejects(f.service.confirm(f.scope, first), /git_publish_index_or_checkout_changed/);
  const next = await f.service.preview(f.scope, { message: "Review another branch" });
  await f.run(["switch", "-c", "sibling"]);
  await assert.rejects(f.service.confirm(f.scope, next), /git_publish_index_or_checkout_changed/);
  const active = await f.service.preview(f.scope, { message: "Review current branch" });
  await assert.rejects(f.service.confirm({ ...f.scope, assertCurrent() { throw new Error("native session changed"); } }, active), /native session changed/);
  await withWorkspaceImageLease({ cwd: f.cwd, stateDir: f.workspaceStateDir }, async () => {
    await assert.rejects(f.service.confirm(f.scope, active), /Another process is applying or recovering/);
  });
  assert.equal((await f.run(["rev-parse", "refs/heads/main"])).text(), original);
  assert.equal((await f.run(["rev-parse", "refs/heads/sibling"])).text(), original);
});

test("initial branch commits work and configured active Git/signing policy blocks unattended plumbing", async (t) => {
  const f = await fixture(t, { unborn: true });
  const hooks = f.p(".git/hooks/pre-commit");
  await fs.writeFile(hooks, "#!/bin/sh\nexit 9\n", { mode: 0o700 });
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_commit_hooks_configured/);
  await fs.unlink(hooks);
  await f.run(["config", "commit.gpgSign", "true"]);
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_signing_required/);
  await f.run(["config", "--unset", "commit.gpgSign"]);
  await fs.mkdir(f.p(".ssh"));
  await fs.writeFile(f.p(".ssh/policy-fixture.txt"), "protected fixture bytes");
  await f.run(["add", "--", ".ssh/policy-fixture.txt"]);
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_path_unavailable/);
  await f.run(["rm", "--cached", "--", ".ssh/policy-fixture.txt"]);
  const proposal = await f.service.preview(f.scope, { message: "Initial" });
  assert.equal(proposal.head, null);
  const applied = await f.service.confirm(f.scope, proposal);
  assert.equal(applied.status, "applied", applied.issue);
  assert.equal((await f.run(["rev-list", "--count", "HEAD"])).text(), "1");
  assert.deepEqual(proposal.changes, [{ status: "A", path: "selected.txt" }]);
  assert.equal(await fs.readFile(f.p(".ssh/policy-fixture.txt"), "utf8"), "protected fixture bytes");
});

async function bareRemote(f, name) {
  const remote = path.join(f.root, name);
  await fs.mkdir(remote);
  await f.git(remote, ["init", "--bare"]);
  return remote;
}

test("explicit non-force push updates only the approved ref on a real disposable bare remote", { timeout: 18_000 }, async (t) => {
  const f = await fixture(t);
  const first = await bareRemote(f, "approved-remote.git");
  const alternate = await bareRemote(f, "other-remote.git");
  await f.run(["remote", "add", "fixture", first]);
  await f.run(["config", "remote.fixture.mirror", "true"]);
  await f.run(["config", "remote.fixture.push", "+refs/heads/*:refs/heads/*"]);
  await f.run(["tag", "other-history"]);
  await f.run(["remote", "add", "embedded", "https://fixture-private-token@127.0.0.1:1/owner/project.git"]);
  const commit = await f.service.confirm(f.scope, await f.service.preview(f.scope, { message: "Review the staged revision" }));
  assert.equal(commit.status, "applied", commit.issue);
  const create = () => new GitPushService({ git: f.git, store: f.service.store, stateDir: f.stateDir,
    allowLocalRemote: (directory) => directory === first || directory === alternate });
  let push = create();
  const remotes = await push.remotes(f.scope);
  assert.deepEqual(remotes.find(({ name }) => name === "embedded"), { name: "embedded", issue: "git_publish_remote_embedded_credentials" });
  assert(!JSON.stringify(remotes).includes("fixture-private-token"));
  const targetRef = "refs/heads/review/approved";
  const preview = await push.preview(f.scope, { remote: "fixture", targetRef });
  assert.equal(preview.commit, commit.receipt.oid);
  assert.equal(preview.destination, first);
  assert.equal(preview.destinationRef, targetRef);
  assert.equal((await f.git(first, ["show-ref"], { allowed: [0, 1] })).code, 1);
  await f.run(["remote", "set-url", "--push", "fixture", alternate]);
  await assert.rejects(push.confirm(f.scope, preview), /git_publish_remote_or_commit_changed/);
  assert.equal((await f.git(alternate, ["show-ref"], { allowed: [0, 1] })).code, 1);
  await f.run(["remote", "set-url", "--push", "fixture", first]);
  await assert.rejects(push.confirm(f.scope, { id: preview.id, fingerprint: "0".repeat(64) }), /git_publish_approval_invalid/);
  const receipt = await push.confirm(f.scope, preview);
  assert.equal(receipt.status, "applied", receipt.issue);
  assert.deepEqual(receipt.receipt, { commit: commit.receipt.oid, destination: first, ref: targetRef, result: "created" });
  assert.equal((await f.git(first, ["show-ref"])).text(), commit.receipt.oid + " " + targetRef);
  f.reopen();
  push = create();
  assert.deepEqual(await push.confirm(f.scope, preview), receipt);
  assert.equal((await f.git(alternate, ["show-ref"], { allowed: [0, 1] })).code, 1);
});

test("a divergent native remote rejects publication without changing the remote branch", { timeout: 18_000 }, async (t) => {
  const f = await fixture(t);
  const remote = await bareRemote(f, "non-fast-forward.git");
  await f.run(["remote", "add", "fixture", remote]);
  const sourceRef = "refs/heads/main";
  await f.run(["push", "--", remote, "HEAD:" + sourceRef]);
  const alternate = path.join(f.root, "independent-writer");
  await f.git(f.root, ["clone", "--branch", "main", remote, alternate]);
  await f.git(alternate, ["-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
    "commit", "--allow-empty", "-m", "Independent writer"]);
  await f.git(alternate, ["push", "--", remote, "HEAD:" + sourceRef]);
  const remoteCommit = (await f.git(remote, ["rev-parse", sourceRef])).text();
  const local = await f.service.confirm(f.scope, await f.service.preview(f.scope, { message: "Divergent local commit" }));
  assert.equal(local.status, "applied");
  const service = new GitPushService({ git: f.git, store: f.service.store, stateDir: f.stateDir, allowLocalRemote: (value) => value === remote });
  const preview = await service.preview(f.scope, { remote: "fixture" });
  const outcome = await service.confirm(f.scope, preview);
  assert.equal(outcome.status, "failed", outcome.issue);
  assert.equal(outcome.issue, "git_publish_push_rejected");
  assert.equal(outcome.receipt, undefined);
  assert.equal((await f.git(remote, ["rev-parse", sourceRef])).text(), remoteCommit);
  assert.notEqual(remoteCommit, local.receipt.oid);
});

function encryptedFixtureVault() {
  const key = randomBytes(32);
  return {
    seal(token) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const sealed = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), sealed]);
    },
    open(sealed) {
      const decoder = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
      decoder.setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([decoder.update(sealed.subarray(28)), decoder.final()]).toString("utf8");
    },
  };
}

async function listen(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

async function githubFixture(t) {
  const f = await fixture(t);
  const remote = "publication";
  const owner = "fixture-team";
  const repo = "source";
  const fullName = owner + "/" + repo;
  const root = "/repos/" + fullName;
  const scoped = { cwd: f.cwd, owner, repo };
  const credentialFile = path.join(f.stateDir, "github.sqlite");
  const vault = encryptedFixtureVault();
  let credentials = new GithubCredentials(credentialFile, vault);
  f.onClose(() => credentials.close());
  const secret = "fixture_secret_" + randomBytes(12).toString("hex");
  credentials.configure({ ...scoped, token: secret, operations: ["pull-request", "checks"] });
  const base = (await f.run(["rev-parse", "HEAD"])).text();
  await f.run(["switch", "-c", "feature/approved"]);
  await f.run(["remote", "add", remote, "https://github.com/" + fullName + ".git"]);
  const result = await f.service.confirm(f.scope, await f.service.preview(f.scope, { message: "Publish the reviewed test changes" }));
  assert.equal(result.status, "applied", result.issue);
  const commit = result.receipt.oid;
  const seen = [];
  const behavior = { head: commit, postedHead: commit, unauthorizedCalls: 0, rejectPost: false };
  const reply = (response, status, value) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(value));
  };
  const origin = await listen(t, (request, response) => {
    void (async () => {
      seen.push([request.method, request.url]);
      if (request.headers.authorization !== "Bearer " + secret || request.headers["x-github-api-version"] !== "2026-03-10") {
        behavior.unauthorizedCalls++;
        return reply(response, 401, {});
      }
      if (request.method === "GET" && request.url === root + "/git/ref/heads/main") {
        return reply(response, 200, { ref: "refs/heads/main", object: { type: "commit", sha: base } });
      }
      if (request.method === "GET" && request.url === root + "/git/ref/heads/feature/approved") {
        if (behavior.redirect) { response.writeHead(302, { Location: behavior.redirect }); response.end(); return; }
        return reply(response, 200, { ref: "refs/heads/feature/approved", object: { type: "commit", sha: behavior.head } });
      }
      if (request.method === "POST" && request.url === root + "/pulls") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        behavior.posted = body;
        if (behavior.rejectPost) { response.destroy(); return; }
        return reply(response, 201, { number: 42, html_url: "https://github.com/" + fullName + "/pull/42",
          head: { sha: behavior.postedHead, ref: body.head, repo: { full_name: fullName } },
          base: { sha: base, ref: body.base, repo: { full_name: fullName } },
          title: body.title, body: body.body, draft: body.draft,
          comments_url: origin + root + "/issues/42/comments", statuses_url: origin + root + "/statuses/" + behavior.postedHead });
      }
      if (request.method === "GET" && request.url === root + "/commits/" + commit + "/check-runs?filter=latest&per_page=50") {
        return reply(response, 200, { total_count: 2, check_runs: [
          { id: 1, head_sha: commit, name: "Lint", status: "completed", conclusion: "failure", html_url: "https://github.com/" + fullName + "/actions/runs/1" },
          { id: 2, head_sha: commit, name: "Unit", status: "queued", conclusion: null, html_url: "https://external.invalid/untrusted" },
        ] });
      }
      if (request.method === "GET" && request.url === root + "/commits/" + commit + "/status?per_page=50") {
        return reply(response, 200, { sha: commit, total_count: 1, state: "failure", statuses: [{ state: "failure", context: "ci/e2e" }] });
      }
      reply(response, 404, {});
    })().catch(() => { response.destroy(); });
  });
  const open = () => new GitHubPublicationService({ git: f.git, store: f.service.store, credentials, apiBase: origin, allowLoopback: true });
  return { ...f, scoped, origin, remote, fullName, secret, commit, base, root, seen, behavior, open,
    get credentials() { return credentials; },
    async verifySealed() {
      assert(!(await fs.readFile(credentialFile)).includes(secret));
      assert(!(await fs.readFile(credentialFile + "-wal")).includes(secret));
    },
    reopenAll() { f.reopen(); credentials.close(); credentials = new GithubCredentials(credentialFile, vault); return open(); },
  };
}

const pullDraft = (f) => ({ remote: f.remote, baseRef: "refs/heads/main", title: "Reviewed fix", body: "A precise change", draft: true });

test("authorized GitHub PR and check requests use exact verified commit, project-bound sealed token and durable real receipts", { timeout: 18_000 }, async (t) => {
  const f = await githubFixture(t);
  await f.verifySealed();
  let service = f.open();
  assert.throws(() => new GitHubPublicationService({ apiBase: f.origin }), /git_publish_github_endpoint_invalid/);
  const channels = new Map();
  const caller = { sender: 1 };
  const record = { config: { surface: "codex", routeTier: "full" } };
  const dispose = registerGitPublishIpc({
    ipcMain: { handle: (key, fn) => channels.set(key, fn), removeHandler: (key) => channels.delete(key) },
    recordForEvent: ({ sender }) => sender === 1 ? record : undefined, scopeForRecord: () => f.scope, github: service,
  });
  let draft;
  let result;
  try {
    await assert.rejects(channels.get("git-publish:preview-pr")({ sender: 2 }, pullDraft(f)), /git_publish_scope_unavailable/);
    draft = await channels.get("git-publish:preview-pr")(caller, pullDraft(f));
    assert.equal(draft.commit, f.commit);
    assert.deepEqual(f.seen, []);
    await assert.rejects(service.confirmPullRequest({ ...f.scope, sessionId: "another-session" }, draft), /git_publish_not_found/);
    assert.deepEqual(f.seen, []);
    result = await channels.get("git-publish:confirm-pr")(caller, draft);
  } finally { await dispose(); }
  assert.equal(channels.size, 0);
  assert.equal(result.status, "applied", result.issue);
  assert.deepEqual(f.behavior.posted, { title: "Reviewed fix", body: "A precise change", head: "feature/approved", base: "main", draft: true });
  assert.deepEqual(f.seen.map(([method]) => method), ["GET", "GET", "POST"]);
  assert.deepEqual(result.receipt, { number: 42, url: "https://github.com/" + f.fullName + "/pull/42", head: f.commit, base: f.base,
    commit: f.commit, commentsUrl: f.origin + f.root + "/issues/42/comments", statusesUrl: f.origin + f.root + "/statuses/" + f.commit,
    matchedHead: true, matchedBase: true });
  service = f.reopenAll();
  assert.deepEqual(await service.confirmPullRequest(f.scope, draft), result);
  assert.equal(f.seen.length, 3);
  const refresh = await service.previewChecks(f.scope, { pullRequestId: result.id });
  assert.equal(f.seen.length, 3);
  const checks = await service.confirmChecks(f.scope, refresh);
  assert.equal(checks.status, "applied", checks.issue);
  assert.equal(checks.receipt.commit, f.commit);
  assert.equal(checks.receipt.legacy.statuses[0].context, "ci/e2e");
  assert.deepEqual(checks.receipt.checks.map(({ status, conclusion }) => [status, conclusion]), [["completed", "failure"], ["queued", null]]);
  assert.equal(checks.receipt.checks[1].url, undefined);
  assert.equal(f.behavior.unauthorizedCalls, 0);
  assert(!JSON.stringify([result, checks]).includes(f.secret));
  assert.equal(f.seen.length, 5);
});

test("remote SHA drift, redirect, token rotation and ambiguous PR results fail before any unapproved retry", { timeout: 18_000 }, async (t) => {
  const f = await githubFixture(t);
  const service = f.open();
  const stale = await service.previewPullRequest(f.scope, pullDraft(f));
  f.behavior.head = f.base;
  const stopped = await service.confirmPullRequest(f.scope, stale);
  assert.equal(stopped.status, "failed");
  assert.equal(stopped.issue, "git_publish_github_head_changed");
  assert(f.seen.every(([method]) => method === "GET"));
  f.behavior.head = f.commit;
  let redirects = 0;
  f.behavior.redirect = await listen(t, (_request, response) => { redirects++; response.end(); });
  const redirect = await service.previewPullRequest(f.scope, pullDraft(f));
  assert.equal((await service.confirmPullRequest(f.scope, redirect)).status, "failed");
  assert.equal(redirects, 0);
  f.behavior.redirect = undefined;

  const rotation = await service.previewPullRequest(f.scope, pullDraft(f));
  f.credentials.configure({ ...f.scoped, token: f.secret, operations: ["pull-request", "checks"] });
  const before = f.seen.length;
  await assert.rejects(service.confirmPullRequest(f.scope, rotation), /git_publish_remote_or_commit_changed/);
  assert.equal(f.seen.length, before);

  const raced = await service.previewPullRequest(f.scope, pullDraft(f));
  f.behavior.postedHead = f.base;
  const unconfirmed = await service.confirmPullRequest(f.scope, raced);
  assert.equal(unconfirmed.status, "uncertain");
  assert.equal(unconfirmed.receipt.number, 42);
  assert.equal(unconfirmed.receipt.matchedHead, false);
  assert.equal(unconfirmed.receipt.head, f.base);
  assert.deepEqual(await service.confirmPullRequest(f.scope, raced), unconfirmed);
  assert.equal(f.seen.filter(([method]) => method === "POST").length, 1);

  const disconnected = await service.previewPullRequest(f.scope, pullDraft(f));
  f.behavior.rejectPost = true;
  const noResponse = await service.confirmPullRequest(f.scope, disconnected);
  assert.equal(noResponse.status, "uncertain");
  assert.equal(noResponse.receipt, undefined);
  assert.deepEqual(await service.details(f.scope, disconnected, "pull-request"), noResponse);
  assert.equal(f.seen.filter(([method]) => method === "POST").length, 2);
});

test("optional commit message review freezes actual staged evidence and boots the selected tool-free Pi session offline", { timeout: 18_000 }, async (t) => {
  const f = await fixture(t);
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const selection = { provider: "git-review-fixture", modelId: "offline-reviewer", thinkingLevel: "off" };
  let traffic = 0;
  const endpoint = await listen(t, (_request, response) => { traffic++; response.end(); });
  const modelsPath = path.join(f.stateDir, "models-fixture.json");
  await fs.writeFile(modelsPath, JSON.stringify({ providers: { [selection.provider]: {
    api: "openai-completions", baseUrl: endpoint + "/v1", apiKey: "offline-fixture", models: [
      { id: selection.modelId, name: "Offline configured reviewer", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 1024 },
    ],
  } } }));
  const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(f.stateDir, "auth-fixture.json"),
    modelsStorePath: path.join(f.stateDir, "models-cache-fixture.json"), allowModelNetwork: false, refreshOnCreate: false });
  const service = new GitMessageService({ commit: f.service, getModelRuntime: () => runtime });
  const original = (await f.run(["rev-parse", "HEAD"])).text();
  const proposal = await service.preview(f.scope, { selection });
  assert.equal(proposal.status, "preview");
  assert.equal(proposal.head, original);
  assert.deepEqual(proposal.selection, selection);
  assert.deepEqual(proposal.changes, [{ status: "M", path: "selected.txt" }]);
  assert(proposal.evidenceBytes > proposal.diffBytes && proposal.diffBytes > 0);
  assert.equal(proposal.truncated, false);
  assert.equal(proposal.receipt, undefined);
  assert(!JSON.stringify(proposal).includes(endpoint));
  const unstarted = await service.preview(f.scope, { selection });
  assert.equal((await service.cancel(f.scope, unstarted)).status, "cancelled");
  assert.equal((await service.confirm(f.scope, unstarted)).status, "cancelled");
  assert((await f.service.history(f.scope)).some(({ id, status }) => id === unstarted.id && status === "cancelled"));
  const scratch = path.join(f.stateDir, "reviewer-inspection");
  await fs.mkdir(scratch);
  const session = await openNativeMessageReviewer({ directory: scratch, modelRuntime: runtime,
    model: runtime.getModel(selection.provider, selection.modelId), selection, signal: new AbortController().signal });
  try {
    assert.equal(session.model.id, selection.modelId);
    assert.equal(session.thinkingLevel, selection.thinkingLevel);
    assert.deepEqual(session.getActiveToolNames(), []);
    assert.deepEqual(session.messages, []);
    assert.match(session.systemPrompt, /staged Git changes/);
  } finally { session.dispose(); }
  await assert.rejects(service.confirm(f.scope, { id: proposal.id, fingerprint: "0".repeat(64) }), /git_publish_approval_invalid/);
  await fs.writeFile(f.p("selected.txt"), "new staged content\n");
  await f.run(["add", "--", "selected.txt"]);
  await assert.rejects(service.confirm(f.scope, proposal), /git_publish_index_or_checkout_changed/);
  assert.equal((await f.run(["rev-parse", "HEAD"])).text(), original);
  assert.equal(traffic, 0);
});
