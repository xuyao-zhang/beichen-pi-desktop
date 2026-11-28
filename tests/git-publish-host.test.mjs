import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createGit, resolveGitExecutable } from "../electron/git-publish/git.cjs";
import { GitCommitService } from "../electron/git-publish/commit.cjs";
import { GitMessageService } from "../electron/git-publish/message.cjs";
import { createGitPublishHost } from "../electron/git-publish/desktop-host.cjs";

async function repository(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-git-publish-host-"));
  const cwd = path.join(root, "source");
  await fs.mkdir(cwd);
  const git = createGit({ executable: await resolveGitExecutable(), configNoSystem: true, configGlobal: path.join(root, "missing-git-config") });
  const run = (args, options) => git(cwd, args, options);
  await run(["init", "--initial-branch=main"]);
  await run(["config", "user.name", "Host Fixture"]);
  await run(["config", "user.email", "host-fixture@invalid"]);
  await run(["config", "core.autocrlf", "false"]);
  await fs.writeFile(path.join(cwd, "tracked.txt"), "baseline\n");
  await run(["add", "--", "tracked.txt"]);
  await run(["commit", "-qm", "Baseline"]);
  await fs.writeFile(path.join(cwd, "tracked.txt"), "staged change\n");
  await run(["add", "--", "tracked.txt"]);
  const disposals = [];
  t.after(async () => {
    for (const release of disposals.reverse()) await release();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, git, run, onClose: (release) => disposals.push(release) };
}

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) { assert(!handlers.has(channel), channel); handlers.set(channel, handler); },
    removeHandler(channel) { handlers.delete(channel); },
    invoke(channel, sender, input) {
      const handler = handlers.get(channel);
      if (!handler) return Promise.reject(new Error("No handler registered for " + channel));
      return handler({ sender }, input);
    },
  };
}

const lockedVault = { isEncryptionAvailable: () => false };

test("Leaving a Code session retires only its own unapproved previews", async (t) => {
  const f = await repository(t);
  const service = new GitCommitService({ git: f.git, stateDir: path.join(f.root, "state"), workspaceStateDir: path.join(f.root, "workspace") });
  f.onClose(() => service.store.close());
  const first = { cwd: f.cwd, sessionId: "session-a" };
  const second = { cwd: f.cwd, sessionId: "session-b" };
  const stale = await service.preview(first, { message: "Stale preview" });
  const other = await service.preview(second, { message: "Other session" });
  const applied = await service.confirm(first, await service.preview(first, { message: "Applied before switching" }));
  assert.equal(applied.status, "applied");
  assert.equal(service.store.expirePreviews({ cwd: f.cwd, sessionId: "session-a" }), 1);
  assert.equal(service.store.expirePreviews({ sessionId: "session-a" }), 0);
  assert.deepEqual((await service.history(first)).map(({ id }) => id), [applied.id]);
  assert.deepEqual((await service.history(second)).map(({ id }) => id), [other.id]);
  await assert.rejects(service.confirm(first, stale), /git_publish_(?:no_staged_changes|index_or_checkout_changed|approval_expired)/);
  await fs.writeFile(path.join(f.cwd, "tracked.txt"), "another staged change\n");
  await f.run(["add", "--", "tracked.txt"]);
  const fresh = await service.preview(first, { message: "Fresh after return" });
  service.store.expirePreviews({ sessionId: "session-a" });
  await assert.rejects(service.confirm(first, fresh), /git_publish_approval_expired/);
  assert.equal((await f.run(["rev-parse", "HEAD"])).text(), applied.receipt.oid);
});

test("Stop cancels only the commit message reviewer of that exact Code session", { timeout: 20_000 }, async (t) => {
  const f = await repository(t);
  const stateDir = path.join(f.root, "state");
  const commit = new GitCommitService({ git: f.git, stateDir, workspaceStateDir: path.join(f.root, "workspace") });
  f.onClose(() => commit.store.close());
  let requests = 0;
  let arrived;
  const seen = new Promise((resolve) => { arrived = resolve; });
  const held = new Set();
  const server = http.createServer((request, response) => { requests++; held.add(response); request.resume(); arrived(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  f.onClose(() => { for (const response of held) response.destroy(); return new Promise((resolve) => server.close(resolve)); });
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const selection = { provider: "host-fixture", modelId: "held-reviewer", thinkingLevel: "off" };
  const modelsPath = path.join(f.root, "models.json");
  await fs.writeFile(modelsPath, JSON.stringify({ providers: { [selection.provider]: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "offline-fixture",
    models: [{ id: selection.modelId, name: "Held reviewer", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512 }],
  } } }));
  const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(f.root, "auth.json"),
    modelsStorePath: path.join(f.root, "models-cache.json"), allowModelNetwork: false, refreshOnCreate: false });
  const message = new GitMessageService({ commit, getModelRuntime: () => runtime });
  const scope = { cwd: f.cwd, sessionId: "reviewed-session" };
  const preview = await message.preview(scope, { selection });
  assert.equal(requests, 0);
  const running = message.confirm(scope, preview);
  await seen;
  assert.equal(message.stopScope({ cwd: f.cwd, sessionId: "another-session" }), 0);
  assert.equal(message.stopScope({ cwd: path.join(f.root, "elsewhere"), sessionId: scope.sessionId }), 0);
  assert.equal(message.stopScope({ cwd: f.cwd, sessionId: scope.sessionId }), 1);
  const result = await running;
  assert.equal(result.status, "cancelled");
  assert.equal(result.issue, "git_publish_reviewer_cancelled");
  assert.equal(requests, 1);
  assert.equal(message.owners.size, 0);
  assert.equal((await fs.readdir(stateDir)).some((name) => name.startsWith("message-reviewer-")), false);
});

test("Desktop host opens app-owned state lazily, fences IPC by window scope, maps leases and disposes once", async (t) => {
  const f = await repository(t);
  const stateDir = path.join(f.root, "user", "workbench", "git-publish");
  const workspaceStateDir = path.join(f.root, "user", "workbench", "workspace");
  const owned = path.join(f.root, "user");
  const local = path.join(f.root, "remote.git");
  const hidden = path.join(owned, "hidden.git");
  await f.git(f.root, ["init", "--bare", local]);
  await fs.mkdir(owned, { recursive: true });
  await f.git(f.root, ["init", "--bare", hidden]);
  await f.run(["remote", "add", "local", local]);
  await f.run(["remote", "add", "owned", hidden]);
  const ipc = fakeIpc();
  const sender = { id: 7 };
  const record = { window: { isDestroyed: () => false }, config: { surface: "codex", routeTier: "full", cwd: f.cwd } };
  let current = true;
  let busy = false;
  const notices = [];
  const host = createGitPublishHost({
    ipcMain: ipc, stateDir, workspaceStateDir, safeStorage: lockedVault, getModelRuntime: async () => undefined,
    getWorkflows: () => { throw new Error("unused"); }, protectedRoots: [owned],
    resolveGit: resolveGitExecutable,
    recordForEvent: (event) => event.sender === sender ? record : undefined,
    scopeForRecord: async () => ({ cwd: f.cwd, sessionId: "host-session", assertCurrent() { if (!current) throw new Error("git_publish_stopped"); } }),
    withMutation: async (_record, operation) => { if (busy) throw new Error("The managed Worktree already has a running sandbox command"); return operation(); },
    notify: (cwd, sessionId) => notices.push([cwd, sessionId]),
  });
  f.onClose(() => host.dispose());
  assert(ipc.handlers.has("git-publish:confirm-commit") && ipc.handlers.has("git-publish:start-ci-workflow"));
  assert.equal(existsSync(path.join(stateDir, "git-publication.sqlite")), false);
  await assert.rejects(ipc.invoke("git-publish:history", { id: 8 }), /git_publish_scope_unavailable/);
  assert.equal(existsSync(path.join(stateDir, "git-publication.sqlite")), false);
  assert.deepEqual(await ipc.invoke("git-publish:history", sender), []);
  assert(existsSync(path.join(stateDir, "git-publication.sqlite")));
  const remotes = await ipc.invoke("git-publish:remotes", sender);
  assert.deepEqual(remotes.find(({ name }) => name === "local"), { name: "local", protocol: "file", destination: await fs.realpath(local) });
  assert.equal(remotes.find(({ name }) => name === "owned").issue, "git_publish_remote_unavailable");
  await assert.rejects(ipc.invoke("git-publish:preview-pr", sender, { remote: "local", baseRef: "refs/heads/main", title: "x" }),
    /git_publish_github_operation_not_configured/);
  await assert.rejects(host.verifyCiEvidence({ root: f.cwd, sessionId: "host-session" }, {}), /git_publish_ci_evidence_unavailable/);

  const before = (await f.run(["rev-parse", "HEAD"])).text();
  const preview = await ipc.invoke("git-publish:preview-commit", sender, { message: "Host reviewed commit" });
  busy = true;
  await assert.rejects(ipc.invoke("git-publish:confirm-commit", sender, preview), /git_publish_workspace_busy/);
  busy = false;
  current = false;
  await assert.rejects(ipc.invoke("git-publish:confirm-commit", sender, preview), /git_publish_stopped/);
  current = true;
  assert.equal((await f.run(["rev-parse", "HEAD"])).text(), before);
  assert.deepEqual(notices, []);
  const done = await ipc.invoke("git-publish:confirm-commit", sender, preview);
  assert.equal(done.status, "applied");
  assert.deepEqual(notices, [[f.cwd, "host-session"]]);
  const stale = await ipc.invoke("git-publish:preview-push", sender, { remote: "local" });
  host.leaveScope({ cwd: f.cwd, sessionId: "host-session" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await ipc.invoke("git-publish:history", sender)).some(({ id }) => id === stale.id), false);
  await assert.rejects(ipc.invoke("git-publish:confirm-push", sender, stale), /git_publish_approval_expired/);
  assert.equal((await f.git(local, ["show-ref"], { allowed: [0, 1] })).code, 1);

  await host.dispose();
  assert.equal(ipc.handlers.size, 0);
  await host.dispose();
  await assert.rejects(host.verifyCiEvidence({ root: f.cwd, sessionId: "host-session" }, {}), /git_publish_scope_unavailable/);
});
