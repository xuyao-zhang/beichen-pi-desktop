import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createEscalationService } from "../electron/escalations/service.cjs";
import { registerEscalationIpc } from "../electron/escalations/ipc.cjs";
import { sha } from "../electron/escalations/scope.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const exec = promisify(execFile);
const windows = process.platform === "win32" && process.arch === "x64";
const ps = windows ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : undefined;
const build = fileURLToPath(new URL("../electron/escalations/build-replace-helper.ps1", import.meta.url));

async function fixture(t, withNative = false) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-outside-approval-"));
  const projectRoot = path.join(root, "original repository");
  const outside = path.join(root, "owner approved fixtures");
  const stateDir = path.join(root, "state");
  const file = path.join(outside, "approved file.txt");
  const otherFile = path.join(outside, "other file.txt");
  await Promise.all([projectRoot, outside].map((folder) => fs.mkdir(folder)));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: windows ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (...args) => exec("git", ["-C", projectRoot, ...args], { windowsHide: true, env });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(projectRoot, "inside.txt"), "original checkout bytes\n");
  await git("add", "inside.txt");
  await git("-c", "user.name=Approval QA", "-c", "user.email=approval@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const worktree = await createWorktreeService({ stateDir: path.join(root, "managed") }).create({ cwd: projectRoot, title: "Approval fixture" });
  await fs.writeFile(file, "private fixture bytes α\r\n");
  await fs.writeFile(otherFile, "unapproved neighbor\n");
  const actor = { scope: { projectRoot, workspaceRoot: worktree.cwd, cwd: worktree.cwd, sessionId: randomUUID(), generation: 0, mode: "auto" } };
  const anotherScope = path.join(root, "different project");
  await fs.mkdir(anotherScope);
  const other = { scope: { ...actor.scope, projectRoot: anotherScope, sessionId: randomUUID() } };
  let helperPath;
  if (withNative) {
    helperPath = path.join(root, "native", "beichen-approved-file.exe");
    await exec(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath], { windowsHide: true });
  }
  const active = [];
  function service(options = {}) {
    const value = createEscalationService({ stateDir, helperPath,
      resolveScope: (record) => [actor, other].includes(record) ? record.scope : null, ...options });
    active.push(value);
    return value;
  }
  t.after(async () => {
    for (const core of active) await core.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  });
  return { root, actor, other, service, file, outside, otherFile, projectRoot, worktree, git, stateDir };
}

const read = (file) => ({ action: "read", file });
const change = (file, before, after) => ({ action: "update", file, expectedSha: sha(before), data: Buffer.from(after).toString("base64") });
const choose = (service, actor, approved, decision) => service.decide(actor, { id: approved.request.id, decision });

test("outside reads stay pending until exact one-use approval and reject other actors, symlinks and protected histories", async (t) => {
  const f = await fixture(t);
  const core = f.service();
  const original = await fs.readFile(f.file);
  const unresolved = await core.propose(f.actor, read(f.file));
  let delivered = false;
  void unresolved.result.then(() => { delivered = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(delivered, false);
  assert.equal(unresolved.request.state, "pending");
  assert.equal((await core.list(f.other)).pending.length, 0);
  await assert.rejects(choose(core, f.other, unresolved, "once"), /escalation_approval_unavailable/);
  await choose(core, f.actor, unresolved, "deny");
  const denied = await unresolved.result;
  assert.equal(denied.state, "denied");
  assert.equal(denied.data, undefined);
  assert.deepEqual(await fs.readFile(f.file), original);

  const allowed = await core.propose(f.actor, read(f.file));
  await choose(core, f.actor, allowed, "once");
  const permitted = await allowed.result;
  assert.equal(permitted.state, "completed");
  assert.equal(permitted.authorization, "once");
  assert.equal(permitted.sha, sha(original));
  assert.deepEqual(Buffer.from(permitted.data, "base64"), original);
  await assert.rejects(choose(core, f.actor, allowed, "once"), /escalation_approval_unavailable/);
  const reload = await core.propose(f.actor, read(f.file));
  assert.equal(reload.request.state, "pending");
  await choose(core, f.actor, reload, "deny");

  const fakeHistory = path.join(f.root, ".codex", "sessions");
  await fs.mkdir(fakeHistory, { recursive: true });
  const protectedFile = path.join(fakeHistory, "placeholder.jsonl");
  await fs.writeFile(protectedFile, "disposable protected fixture");
  const hard = path.join(f.outside, "aliased file.txt");
  await fs.link(f.otherFile, hard);
  const alternate = path.join(f.root, "directory alias");
  await fs.symlink(f.outside, alternate, windows ? "junction" : "dir");
  await assert.rejects(core.propose(f.actor, read(protectedFile)), /escalation_path_protected/);
  await assert.rejects(core.propose(f.actor, read(hard)), /escalation_path_unavailable/);
  await assert.rejects(core.propose(f.actor, read(path.join(alternate, path.basename(f.file)))), /escalation_path_unavailable/);
  await assert.rejects(core.propose(f.actor, read(path.join(f.worktree.cwd, "inside.txt"))), /escalation_path_unavailable/);
  await assert.rejects(core.propose(f.actor, { action: "shell", file: f.file }), /escalation_request_invalid/);
  const audit = await core.list(f.actor);
  assert.ok(audit.audit.some((item) => item.id === allowed.request.id && item.state === "completed"));
  assert.ok(audit.audit.every((item) => item.data === undefined && item.bytes === undefined));
  assert.equal(JSON.stringify(audit).includes("private fixture bytes"), false);
});

test("a file-specific project grant is durable, permission-aware and revoked before the next attempt", async (t) => {
  const f = await fixture(t);
  const first = f.service();
  const initial = await first.propose(f.actor, read(f.file));
  await choose(first, f.actor, initial, "project");
  const receipt = await initial.result;
  assert.equal(receipt.authorization, "project");
  assert.ok(receipt.grantId);
  await first.dispose();

  const afterRestart = f.service();
  const unrelated = await afterRestart.propose(f.other, read(f.file));
  assert.equal(unrelated.request.state, "pending");
  await choose(afterRestart, f.other, unrelated, "deny");
  assert.equal(await afterRestart.revoke(f.other, { id: receipt.grantId }), false);
  const wrongFile = await afterRestart.propose(f.actor, read(f.otherFile));
  assert.equal(wrongFile.request.state, "pending");
  await choose(afterRestart, f.actor, wrongFile, "deny");
  const allowed = await afterRestart.propose(f.actor, read(f.file));
  assert.equal((await allowed.result).authorization, "saved-project");
  f.actor.scope = { ...f.actor.scope, mode: "manual", generation: 1 };
  const manual = await afterRestart.propose(f.actor, read(f.file));
  assert.equal(manual.request.state, "pending");
  await choose(afterRestart, f.actor, manual, "deny");
  f.actor.scope = { ...f.actor.scope, mode: "auto", generation: 2 };
  assert.equal(await afterRestart.revoke(f.actor, { id: receipt.grantId }), true);
  const revoked = await afterRestart.propose(f.actor, read(f.file));
  assert.equal(revoked.request.state, "pending");
  await choose(afterRestart, f.actor, revoked, "deny");
  assert.deepEqual((await afterRestart.list(f.actor)).grants, []);
  assert.ok((await afterRestart.list(f.actor)).audit.some(({ state }) => state === "grant-revoked"));
});

test("scope changes, Stop, timeout and a replaced path deny delayed one-use requests", async (t) => {
  const f = await fixture(t);
  let now = 10;
  const core = f.service({ clock: () => now, expiryMs: 6000 });
  const leaving = await core.propose(f.actor, read(f.file));
  f.actor.scope = { ...f.actor.scope, sessionId: randomUUID(), generation: 1 };
  await assert.rejects(choose(core, f.actor, leaving, "once"), /escalation_scope_changed/);
  core.cancel(f.actor);
  assert.equal((await leaving.result).state, "cancelled");
  const stopped = new AbortController();
  const cancelled = await core.propose(f.actor, read(f.file), { signal: stopped.signal });
  stopped.abort();
  assert.equal((await cancelled.result).state, "cancelled");
  const expired = await core.propose(f.actor, read(f.file));
  now += 6001;
  await core.list(f.actor);
  assert.equal((await expired.result).state, "expired");

  const substitute = await core.propose(f.actor, read(f.file));
  const original = await fs.readFile(f.file);
  await fs.rename(f.file, path.join(f.outside, "original moved safely.txt"));
  await fs.writeFile(f.file, original);
  await choose(core, f.actor, substitute, "once");
  const result = await substitute.result;
  assert.equal(result.state, "failed");
  assert.equal(result.reason, "escalation_file_changed");
  assert.equal(result.data, undefined);
  assert.deepEqual(await fs.readFile(f.file), original);
});

test("Stop fences outside-file approvals at once and settles them only after the abort", async (t) => {
  const f = await fixture(t);
  let slow;
  const core = f.service({ resolveScope: async (record) => {
    if (slow) await slow.promise;
    return [f.actor, f.other].includes(record) ? record.scope : null;
  } });
  const settledAt = (receipt) => { const seen = { at: undefined }; void receipt.then(() => { seen.at = "settled"; }); return seen; };

  // A click after the Stop request authorizes nothing and leaves the card for the settlement.
  const card = await core.propose(f.actor, read(f.file));
  const delivered = settledAt(card.result);
  assert.equal(core.fence(f.actor), true);
  assert.equal(core.fence(f.actor), false);
  assert.equal((await core.list(f.actor)).stopping, true);
  assert.equal((await core.list(f.other)).stopping, false);
  await assert.rejects(choose(core, f.actor, card, "once"), /escalation_stopped/);
  await assert.rejects(choose(core, f.actor, card, "project"), /escalation_stopped/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(delivered.at, undefined, "the card stays unsettled while fenced");
  core.cancel(f.actor);
  assert.equal((await card.result).state, "cancelled");
  // A click that started before Stop and is still verifying its scope is refused too.
  const racing = await core.propose(f.actor, read(f.file));
  const racingDelivered = settledAt(racing.result);
  slow = Promise.withResolvers();
  const click = choose(core, f.actor, racing, "once");
  core.fence(f.actor);
  slow.resolve();
  slow = undefined;
  await assert.rejects(click, /escalation_stopped/);
  // A tool request that arrives during Stop is answered only after the settlement.
  const lateController = new AbortController();
  let lateOutcome;
  const late = core.propose(f.actor, read(f.file), { signal: lateController.signal }).then(() => "proposed", (error) => error.code);
  void late.then((value) => { lateOutcome = value; });
  // The other window is not fenced.
  const elsewhere = await core.propose(f.other, read(f.file));
  assert.equal(elsewhere.request.state, "pending");
  await choose(core, f.other, elsewhere, "deny");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(racingDelivered.at, undefined, "the earlier card stays unsettled while fenced");
  assert.equal(lateOutcome, undefined, "a late request is not answered before the abort");
  assert.equal((await core.list(f.actor)).pending.find(({ id }) => id === racing.request.id).state, "pending");

  // The host settles after Pi applied its abort.
  core.cancel(f.actor);
  assert.equal(await late, "escalation_cancelled");
  const outcome = await racing.result;
  assert.equal(outcome.state, "cancelled");
  assert.equal(outcome.data, undefined);
  assert.equal((await core.list(f.actor)).stopping, false);
  assert.deepEqual(await fs.readFile(f.file), Buffer.from("private fixture bytes α\r\n"));
  const audit = (await core.list(f.actor)).audit;
  assert.ok(!audit.some((entry) => [card.request.id, racing.request.id].includes(entry.id) && entry.state === "approved"));

  // After the settlement the next run asks and works normally.
  const next = await core.propose(f.actor, read(f.file));
  await choose(core, f.actor, next, "once");
  assert.equal((await next.result).state, "completed");
});

test("the UI IPC handles decisions only and keeps approved bytes private to the host requester", async (t) => {
  const f = await fixture(t);
  const core = f.service();
  const handlers = new Map();
  const binding = registerEscalationIpc({ ipcMain: { handle: (name, handler) => handlers.set(name, handler),
    removeHandler: (name) => handlers.delete(name) }, recordForEvent: (event) => event.sender,
    canAccess: (record) => record === f.actor || record === f.other, getService: () => core });
  try {
    assert.deepEqual([...handlers.keys()].sort(), ["cancel", "decide", "recover", "revoke", "view"].map((item) => "outside-approval:" + item));
    const requested = await core.propose(f.actor, read(f.file));
    const owner = { sender: f.actor };
    const decide = handlers.get("outside-approval:decide");
    const view = handlers.get("outside-approval:view");
    await assert.rejects(decide({ sender: f.other }, { id: requested.request.id, decision: "once" }), /escalation_approval_unavailable/);
    await assert.rejects(view(owner, { file: f.file }), /escalation_request_invalid/);
    const receipt = await decide(owner, { id: requested.request.id, decision: "once" });
    assert.equal(receipt.state, "running");
    assert.equal(receipt.data, undefined);
    assert.equal((await requested.result).state, "completed");
    const publicData = JSON.stringify(await view(owner));
    assert.ok(!publicData.includes("private fixture bytes"));
    assert.ok(!publicData.includes('"data"'));
  } finally { await binding.dispose(); }
  assert.equal(handlers.size, 0);
});

function psArg(text) { return "'" + text.replaceAll("'", "''") + "'"; }
async function script(code) {
  return (await exec(ps, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(code, "utf16le").toString("base64")],
    { windowsHide: true })).stdout.trim();
}

test("approved Windows replacements preserve ACL and ADS and carry only their exact project grant", {
  skip: !windows, timeout: 36_000,
}, async (t) => {
  const f = await fixture(t, true);
  const original = await fs.readFile(f.file);
  const first = Buffer.from([239, 187, 191, 65, 13, 10]);
  const second = Buffer.from("second exact revision\r\n");
  const approvedPath = psArg(f.file);
  const readAcl = `[IO.File]::GetAccessControl(${approvedPath}).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)`;
  const before = await script(`$acl=[IO.File]::GetAccessControl(${approvedPath}); $acl.SetAccessRuleProtection($true,$true); [IO.File]::SetAccessControl(${approvedPath},$acl); ${readAcl}`);
  await fs.writeFile(f.file + ":qa-note", "disposable alternate stream");
  const core = f.service();
  const initial = await core.propose(f.actor, change(f.file, original, first));
  assert.deepEqual(await fs.readFile(f.file), original);
  assert.deepEqual(await fs.readdir(f.outside), ["approved file.txt", "other file.txt"]);
  await choose(core, f.actor, initial, "deny");
  assert.equal((await initial.result).state, "denied");
  assert.deepEqual(await fs.readFile(f.file), original);
  const stale = await core.propose(f.actor, change(f.file, Buffer.from("bad preimage"), first));
  await choose(core, f.actor, stale, "once");
  assert.equal((await stale.result).reason, "escalation_preimage_changed");
  assert.deepEqual(await fs.readFile(f.file), original);

  const requested = await core.propose(f.actor, change(f.file, original, first));
  await choose(core, f.actor, requested, "project");
  const receipt = await requested.result;
  assert.equal(receipt.state, "completed", JSON.stringify(receipt));
  assert.ok(receipt.grantId);
  assert.deepEqual(await fs.readFile(f.file), first);
  assert.equal(await script(readAcl), before);
  assert.equal(await fs.readFile(f.file + ":qa-note", "utf8"), "disposable alternate stream");
  const again = await core.propose(f.actor, change(f.file, first, second));
  assert.equal((await again.result).authorization, "saved-project");
  assert.deepEqual(await fs.readFile(f.file), second);
  assert.equal(await core.revoke(f.actor, { id: receipt.grantId }), true);
  const confirmation = await core.propose(f.actor, change(f.file, second, first));
  assert.equal(confirmation.request.state, "pending");
  await choose(core, f.actor, confirmation, "deny");
  f.actor.scope = { ...f.actor.scope, mode: "plan" };
  await assert.rejects(core.propose(f.actor, change(f.file, second, first)), /escalation_plan_read_only/);
  const state = await core.list(f.actor);
  assert.deepEqual(state.recovery, []);
  assert.deepEqual(await fs.readdir(f.outside), ["approved file.txt", "other file.txt"]);
  assert.equal((await f.git("status", "--porcelain=v1", "-z")).stdout, "");
});

test("Stop after actual Windows handoff restores the exact old bytes and clears the scoped receipt", {
  skip: !windows, timeout: 36_000,
}, async (t) => {
  const f = await fixture(t, true);
  const original = await fs.readFile(f.file);
  const applied = Buffer.from("briefly installed owned canary");
  let requestId;
  let observedNativeInstall = false;
  let core;
  core = f.service({ async resolveScope(actor) {
    if (requestId && !observedNativeInstall && (await fs.readFile(f.file)).equals(applied)) {
      observedNativeInstall = true;
      core.cancel(actor, requestId);
    }
    return actor.scope;
  } });
  const requested = await core.propose(f.actor, change(f.file, original, applied));
  requestId = requested.request.id;
  await choose(core, f.actor, requested, "project");
  const receipt = await requested.result;
  assert.equal(observedNativeInstall, true);
  assert.equal(receipt.state, "cancelled", JSON.stringify(receipt));
  assert.deepEqual(await fs.readFile(f.file), original);
  const state = await core.list(f.actor);
  assert.deepEqual(state.grants, []);
  assert.deepEqual(state.recovery, []);
  assert.deepEqual(await fs.readdir(f.outside), ["approved file.txt", "other file.txt"]);
});

test("the view of a protected project root (the home folder) is empty instead of an error", async (t) => {
  const f = await fixture(t);
  const home = { scope: { ...f.actor.scope, projectRoot: os.homedir() } };
  const core = f.service({ resolveScope: (record) => (record === home ? record.scope : null) });
  const view = await core.list(home);
  assert.deepEqual(view, { pending: [], grants: [], audit: [], recovery: [], updateAvailable: false, stopping: false });
  // Anything that would act on a protected root still fails closed.
  await assert.rejects(core.propose(home, read(f.file)), /escalation_path_protected/);
});
