import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { CodeReviewStore } from "../electron/code-review/store.cjs";
import { CodeReviewService, commandIntent } from "../electron/code-review/service.cjs";
import { WorkspaceReviewComments } from "../electron/workspace/review-service.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const execute = promisify(execFile);

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-code-review-"));
  const cwd = path.join(root, "source");
  const stateDirectory = path.join(root, "app");
  const scope = { cwd, sessionId: "review-owner" };
  await Promise.all([cwd, stateDirectory].map((folder) => fs.mkdir(folder)));
  const database = path.join(stateDirectory, "review.sqlite");
  const reviews = new WorkspaceReviewComments(path.join(stateDirectory, "line-comments.sqlite"));
  let store = new CodeReviewStore(database);
  const service = () => new CodeReviewService({ store, comments: reviews, stateDirectory });
  const git = async (...args) => (await execute("git", args, { cwd, windowsHide: true, env: {
    ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
  } })).stdout;
  await git("init", "--initial-branch=main");
  await git("config", "core.autocrlf", "false");
  const source = path.join(cwd, "math.txt");
  await fs.writeFile(source, "original value\ncommon line\n");
  await git("add", "math.txt");
  await git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Baseline");
  await fs.writeFile(source, "staged change\ncommon line\n");
  await git("add", "math.txt");
  await fs.writeFile(source, "live change\ncommon line\n");
  t.after(async () => {
    reviews.close();
    store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, source, stateDirectory, scope, database, reviews, git, service, get store() { return store; },
    reopen() { store.close(); store = new CodeReviewStore(database); return service(); } };
}

async function previewWorker(f, reviewed) {
  const approved = await f.service().prepareStart(f.scope, { id: reviewed.id, fingerprint: reviewed.fingerprint });
  const checkout = await createWorktreeService({ stateDir: f.stateDirectory }).create({ cwd: f.cwd, title: "Reviewer test checkout", sessionId: approved.missionId });
  const prebound = { reviewId: approved.id, taskId: "review-task", missionId: approved.missionId, cwd: checkout.cwd };
  const token = f.store.bindWorker(prebound);
  const worker = { ...prebound, token, sessionId: "reviewer-native" };
  f.store.activate(worker);
  return worker;
}

function anchor(file, text, side) {
  const hunk = file.hunks.find(({ lines }) => lines.some((entry) => entry.text === text));
  const line = hunk.lines.find((entry) => entry.text === text);
  return { fileId: file.id, revision: file.revision, hunkId: hunk.id, side,
    line: side === "old" ? line.oldLine : line.newLine, quote: line.text,
    severity: "medium", title: "Validate the new value", body: "The changed value needs a matching assertion." };
}

test("Code Review freezes actual staged and unstaged hunks without touching the source or starting a worker", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.cwd, ".ssh"));
  await fs.writeFile(path.join(f.cwd, ".ssh", "private.txt"), "protected fixture value");
  await fs.writeFile(path.join(f.cwd, "attachment.bin"), Buffer.from([0, 1, 2, 3]));
  const before = await f.git("status", "--porcelain=v1", "-z");
  const app = f.service();
  const draft = await app.create(f.scope, { mode: "all" });
  assert.equal(draft.state, "draft");
  assert.equal(draft.missionId, undefined);
  assert.deepEqual(draft.files.map(({ path, staged }) => [path, staged]), [["math.txt", true], ["math.txt", false]]);
  assert(draft.skipped.some(({ reason }) => reason === "binary"));
  assert(draft.skipped.some(({ reason }) => reason === "protected"));
  assert(!JSON.stringify(f.store.snapshot(f.store.scoped(f.scope, draft.id))).includes("protected fixture value"));
  assert.equal(await f.git("status", "--porcelain=v1", "-z"), before);
  assert.deepEqual((await f.reopen().list(f.scope)).map(({ id }) => id), [draft.id]);
  await assert.rejects(f.service().details({ ...f.scope, sessionId: "another-session" }, draft.id), /code_review_not_found/);
  await assert.rejects(f.service().create(f.scope, { paths: [".ssh/private.txt"] }), /code_review_path_unavailable/);
  assert.deepEqual(commandIntent("/code-review --staged check Unicode"), { mode: "staged", instruction: "check Unicode" });
  assert.equal(commandIntent("/code-reviewer"), undefined);
});

test("structured findings require exact worker, revision, hunk, line and quote and attach a real comment once", async (t) => {
  const f = await fixture(t);
  const app = f.service();
  const draft = await app.create(f.scope, { mode: "unstaged", paths: ["math.txt"] });
  const worker = await previewWorker(f, draft);
  const file = f.store.workerSnapshot(worker).files[0];
  const input = anchor(file, "live change", "new");
  assert.throws(() => f.store.publish({ ...worker, sessionId: "incorrect" }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish({ ...worker, cwd: f.cwd }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish({ ...worker, token: "a".repeat(43) }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish(worker, { ...input, quote: "inaccurate quote" }), /code_review_anchor_invalid/);
  assert.throws(() => f.store.publish(worker, { ...input, side: "old" }), /code_review_anchor_invalid/);
  assert.throws(() => f.store.publish(worker, { ...input, revision: "0".repeat(64) }), /code_review_anchor_invalid/);
  const finding = f.store.publish(worker, input);
  assert.deepEqual(f.store.publish(worker, input), finding);
  assert.equal(finding.line, 1);
  assert.deepEqual(await f.reviews.list(f.cwd, { path: "math.txt" }), []);
  const request = { id: draft.id, findingId: finding.id, fingerprint: finding.fingerprint };
  const lease = f.store.claimComment(f.scope, request.id, request.findingId, request.fingerprint);
  const observer = new CodeReviewStore(f.database);
  try { assert.throws(() => observer.claimComment(f.scope, request.id, request.findingId, request.fingerprint), /code_review_follow_up_busy/); }
  finally { observer.close(); f.store.releaseComment(finding.id, lease.claim); }
  const attachment = await app.attachComment(f.scope, request);
  const [comment] = await f.reviews.list(f.cwd, { path: "math.txt" });
  assert.equal(attachment.commentId, comment.id);
  assert.equal(comment.lineText, "live change");
  assert.match(comment.body, /Validate the new value/);
  assert.deepEqual(await f.reopen().attachComment(f.scope, request), attachment);
  assert.equal((await f.reviews.list(f.cwd, { path: "math.txt" })).length, 1);
  f.store.settle(draft.id, worker.missionId, "cancelled");
  assert.throws(() => f.store.workerSnapshot(worker), /code_review_worker_scope_unavailable/);
});

test("source changes fence both start and follow-up while retaining the immutable native finding", async (t) => {
  const f = await fixture(t);
  const app = f.service();
  const stale = await app.create(f.scope, { mode: "unstaged" });
  await fs.writeFile(f.source, "changed before approval\ncommon line\n");
  await assert.rejects(app.prepareStart(f.scope, { id: stale.id, fingerprint: stale.fingerprint }), /code_review_source_changed/);
  assert.equal((await app.details(f.scope, stale.id)).review.state, "draft");
  const current = await app.create(f.scope, { mode: "unstaged" });
  const worker = await previewWorker(f, current);
  const finding = f.store.publish(worker, anchor(f.store.workerSnapshot(worker).files[0], "changed before approval", "new"));
  await fs.writeFile(f.source, "independent external edit\ncommon line\n");
  await assert.rejects(app.attachComment(f.scope, { id: current.id, findingId: finding.id, fingerprint: finding.fingerprint }), /code_review_source_changed/);
  assert.deepEqual(await f.reviews.list(f.cwd, { path: "math.txt" }), []);
  assert.deepEqual((await app.details(f.scope, current.id)).findings, [finding]);
  assert.match(await fs.readFile(f.source, "utf8"), /independent external edit/);
});
