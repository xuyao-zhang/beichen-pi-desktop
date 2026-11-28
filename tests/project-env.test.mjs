import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import networkModule from "../electron/sandbox/network-policy.cjs";
import auditModule from "../electron/sandbox/execution-audit.cjs";
import brokerModule from "../electron/escalations/broker.cjs";
import permissions from "../electron/workbench/permissions.cjs";
import storeModule from "../electron/workbench/store.cjs";
import worktreeModule from "../electron/workspace/worktree-service.cjs";
import hostModule from "../electron/workbench/powershell-host.cjs";
import escalationModule from "../electron/escalations/service.cjs";
import escalationScope from "../electron/escalations/scope.cjs";
import desktopModule from "../electron/project-env/desktop.cjs";

const exec = promisify(execFile);
const { createNetworkPolicyStore } = networkModule;
const { createExecutionAudit, commandPreview } = auditModule;
const { startOutsideFileEndpoint } = brokerModule;
const { permissionFor, prepareTool, OUTSIDE_FILE_TOOL } = permissions;
const { WorkbenchStore } = storeModule;
const { createWorktreeService } = worktreeModule;
const { createPowerShellHost } = hostModule;
const { createEscalationService } = escalationModule;
const { installProjectEnvironmentDesktop, NETWORK_CONSENT } = desktopModule;
const repository = fileURLToPath(new URL("..", import.meta.url));
const windowsX64 = process.platform === "win32" && process.arch === "x64";
const windows = process.env.SystemRoot || "C:\\Windows";
const powershell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" };

async function scratch(t, prefix) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, `beichen-project-env-${prefix}-`));
  t.after(async () => {
    // Only ever remove the directory this test created directly under TEMP.
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  });
  return root;
}

async function gitProject(root, name = "project") {
  const source = path.join(root, name);
  await fs.mkdir(path.join(source, "module"), { recursive: true });
  const git = (...args) => exec("git", ["-C", source, ...args], { windowsHide: true, env: gitEnv });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(source, "module", "code.txt"), "original text\n");
  await git("add", ".");
  await git("-c", "user.name=Env QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  return source;
}

async function until(read, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("Timed out waiting for " + label + " " + JSON.stringify(value));
}

test("network grants are explicit, exact to session, Worktree and folder, and revocable with history", async (t) => {
  const root = await scratch(t, "policy");
  let now = 1_000;
  const store = createNetworkPolicyStore(path.join(root, "state"), { clock: () => now });
  const scope = { sessionId: "session-a", workspaceId: randomUUID(), root: path.join(root, "worktree") };
  assert.deepEqual(store.effective(scope), { policy: "blocked" });
  assert.deepEqual(store.events(scope), []);
  assert.throws(() => store.set(scope, "private-network"), /network_policy_invalid/);
  assert.throws(() => store.effective({ ...scope, sessionId: "../escape" }), /network_policy_scope_invalid/);
  assert.throws(() => store.effective({ ...scope, root: "relative" }), /network_policy_scope_invalid/);

  const granted = store.set(scope, "internet-client");
  assert.equal(granted.changed, true);
  assert.equal(store.set(scope, "internet-client").changed, false);
  assert.deepEqual(store.effective(scope), { policy: "internet-client", grantId: granted.grantId, grantedAt: 1_000 });
  // Case-only differences name the same Windows folder; any other scope stays blocked.
  if (process.platform === "win32") assert.equal(store.effective({ ...scope, root: scope.root.toUpperCase() }).policy, "internet-client");
  assert.deepEqual(store.effective({ ...scope, sessionId: "session-b" }), { policy: "blocked" });
  assert.deepEqual(store.effective({ ...scope, workspaceId: randomUUID() }), { policy: "blocked" });
  assert.deepEqual(store.effective({ ...scope, root: path.join(root, "other") }), { policy: "blocked" });

  now = 2_000;
  assert.deepEqual(store.set(scope, "blocked"), { policy: "blocked", changed: true });
  assert.deepEqual(store.set(scope, "blocked"), { policy: "blocked", changed: false });
  assert.deepEqual(store.effective(scope), { policy: "blocked" });
  const history = store.events(scope);
  assert.deepEqual(history.map(({ kind, policy, at }) => [kind, policy, at]), [["revoked", "blocked", 2_000], ["granted", "internet-client", 1_000]]);
  assert.equal(history[0].grantId, granted.grantId);
  // A re-grant produces a fresh identity, so an older approval cannot be confused with it.
  assert.notEqual(store.set(scope, "internet-client").grantId, granted.grantId);
});

test("network policy fails closed when its storage is unreadable", async (t) => {
  const root = await scratch(t, "policy-corrupt");
  const state = path.join(root, "state");
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, "network-policy.sqlite"), "not a database");
  const store = createNetworkPolicyStore(state);
  const scope = { sessionId: "session-a", workspaceId: randomUUID(), root };
  assert.deepEqual(store.effective(scope), { policy: "blocked", reason: "network_policy_unreadable" });
  assert.deepEqual(store.events(scope), []);
  assert.throws(() => store.set(scope, "internet-client"));
  assert.equal(store.effective(scope).policy, "blocked");
});

test("execution audit keeps bounded metadata, the effective policy and interrupted launches", async (t) => {
  const root = await scratch(t, "audit");
  const state = path.join(root, "state");
  let now = 10;
  const audit = createExecutionAudit(state, { clock: () => now });
  const workspaceId = randomUUID();
  const secret = "Write-Output 'token-value'\u202e\r\n" + "x".repeat(400);
  assert.throws(() => audit.begin({ sessionId: "s1", workspaceId, command: "dir", permissionMode: "auto",
    network: { requested: "internet-client", granted: "blocked", effective: "open" } }), /execution_audit_entry_invalid/);
  const id = audit.begin({ sessionId: "s1", workspaceId, command: secret, permissionMode: "bypass",
    network: { requested: "internet-client", granted: "internet-client", effective: "internet-client", grantId: randomUUID() } });
  now = 25;
  assert.equal(audit.finish(id, { outcome: "completed", exitCode: 0, stdoutBytes: 12, stderrBytes: 0,
    token: { appContainer: true, jobAssigned: true, network: "internet-client", capabilityCount: 1, networkCapabilitySid: "S-1-15-3-1" } }), true);
  assert.equal(audit.finish(id, { outcome: "failed" }), false, "a finished entry is immutable");
  const [entry] = audit.list({ sessionId: "s1", workspaceId });
  assert.equal(entry.outcome, "completed");
  assert.equal(entry.durationMs, 15);
  assert.equal(entry.permissionMode, "bypass");
  assert.deepEqual(entry.network.effective, "internet-client");
  assert.deepEqual(entry.token, { appContainer: true, jobAssigned: true, network: "internet-client", capabilityCount: 1, networkCapabilitySid: "S-1-15-3-1" });
  assert.equal(entry.command.preview.length, 160);
  assert.doesNotMatch(entry.command.preview, /[\u0000-\u001f\u202e]/u);
  assert.equal(commandPreview("a\u0007b\u2066c"), "a b c");
  assert.deepEqual(audit.list({ sessionId: "other" }), []);

  // A host that dies between launch and completion leaves an interrupted row.
  const child = `const { createExecutionAudit } = require(${JSON.stringify(path.join(repository, "electron", "sandbox", "execution-audit.cjs"))});
    createExecutionAudit(${JSON.stringify(state)}).begin({ sessionId: "s1", workspaceId: ${JSON.stringify(workspaceId)}, command: "Start-Sleep 60",
      permissionMode: "auto", network: { requested: "blocked", granted: "blocked", effective: "blocked" } }); process.exit(0);`;
  await exec(process.execPath, ["-e", child], { windowsHide: true });
  const latest = audit.list({ sessionId: "s1", workspaceId });
  assert.equal(latest.length, 2);
  assert.equal(latest.find((row) => row.command.preview === "Start-Sleep 60").outcome, "interrupted");
});

test("outside-file broker requires its proof and current scope, and disconnect or Stop cancels the request", async (t) => {
  const actor = { name: "window" };
  let current = { sessionId: "session-a", cwd: path.resolve(os.tmpdir()) };
  const seen = [];
  const endpoint = startOutsideFileEndpoint({
    async authorize(scope) {
      if (scope.sessionId !== current.sessionId || scope.cwd !== current.cwd) throw Object.assign(new Error("x"), { code: "escalation_scope_unavailable" });
      return actor;
    },
    async propose(who, request, { signal }) {
      const entry = { who, request, signal, settle: Promise.withResolvers() };
      seen.push(entry);
      signal.addEventListener("abort", () => entry.settle.resolve({ state: "cancelled" }), { once: true });
      return { request: { id: "a".repeat(32), action: request.action, file: request.file }, result: entry.settle.promise };
    },
  });
  t.after(() => endpoint.close());
  await endpoint.ready;
  const { BEICHEN_OUTSIDE_FILE_PIPE: address, BEICHEN_OUTSIDE_FILE_PROOF: proof } = endpoint.environment;
  assert.equal(brokerModule.allowedOutsideEndpoint(address), true);
  function call(frame, { keepOpen = false } = {}) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(address);
      let data = "";
      socket.on("data", (chunk) => { data += chunk; });
      socket.on("error", reject);
      socket.on("close", () => resolve({ reply: data ? JSON.parse(data) : undefined, socket }));
      socket.on("connect", () => {
        socket.write(JSON.stringify(frame) + "\n");
        if (keepOpen) resolve({ socket });
      });
    });
  }
  const file = path.join(os.tmpdir(), "outside.txt");
  const valid = { v: 1, proof, sessionId: current.sessionId, cwd: current.cwd, request: { action: "read", file } };
  assert.deepEqual((await call({ ...valid, proof: "0".repeat(64) })).reply, { v: 1, ok: false, error: "escalation_scope_unavailable" });
  assert.deepEqual((await call({ ...valid, extra: true })).reply, { v: 1, ok: false, error: "escalation_scope_unavailable" });
  assert.deepEqual((await call({ ...valid, sessionId: "session-b" })).reply, { v: 1, ok: false, error: "escalation_scope_unavailable" });
  assert.equal(seen.length, 0, "rejected frames never reach the approval service");

  const pending = call(valid);
  await until(() => seen.length === 1, "first proposal");
  assert.equal(seen[0].who, actor);
  seen[0].settle.resolve({ state: "completed", sha: "f".repeat(64), data: "aGk=", authorization: "once" });
  const done = await pending;
  assert.deepEqual(done.reply.result, { id: "a".repeat(32), action: "read", file, state: "completed", sha: "f".repeat(64), authorization: "once", data: "aGk=" });

  // Closing the client connection (tool abort or process exit) aborts the pending request.
  const { socket } = await call(valid, { keepOpen: true });
  await until(() => seen.length === 2, "second proposal");
  socket.destroy();
  await until(() => seen[1].signal.aborted, "abort after disconnect");

  // Stop cancels every in-flight request for the backend.
  const stopped = call(valid);
  await until(() => seen.length === 3, "third proposal");
  endpoint.cancelCurrent();
  assert.equal(seen[2].signal.aborted, true);
  assert.equal((await stopped).reply.result.state, "cancelled");
  current = { ...current, sessionId: "session-b" };
  assert.equal((await call(valid)).reply.error, "escalation_scope_unavailable", "a switched session cannot reuse the old scope");
});

test("permission policy keeps outside-file reads in Plan, defers decisions to the broker card and validates requests", async () => {
  for (const mode of ["manual", "accept-edits", "auto", "bypass"]) {
    assert.equal(permissionFor(mode, OUTSIDE_FILE_TOOL, { action: "update", path: "C:\\x.txt" }), "allow");
  }
  assert.equal(permissionFor("plan", OUTSIDE_FILE_TOOL, { action: "read", path: "C:\\x.txt" }), "allow");
  assert.equal(permissionFor("plan", OUTSIDE_FILE_TOOL, { action: "update", path: "C:\\x.txt" }), "deny");
  assert.equal(permissionFor("plan", OUTSIDE_FILE_TOOL, undefined), "allow", "Plan keeps the tool listed for reads");
  assert.equal(await prepareTool(OUTSIDE_FILE_TOOL, { action: "read", path: "C:\\x.txt" }, os.tmpdir()), "读取 C:\\x.txt");
  await assert.rejects(prepareTool(OUTSIDE_FILE_TOOL, { action: "delete", path: "C:\\x.txt" }, os.tmpdir()), /工作树外文件请求无效/);
  await assert.rejects(prepareTool(OUTSIDE_FILE_TOOL, { action: "read", path: "C:\\x\0.txt" }, os.tmpdir()), /工作树外文件请求无效/);
});

async function buildSandbox(root) {
  const helperPath = path.join(root, "beichen-windows-sandbox.exe");
  await exec(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    path.join(repository, "tools", "build-windows-sandbox.ps1"), "-OutputPath", helperPath], { windowsHide: true });
  return helperPath;
}

test("managed PowerShell re-reads the explicit Internet grant before each launch and audits the verified token", {
  skip: !windowsX64, timeout: 120_000,
}, async (t) => {
  const root = await scratch(t, "host");
  const source = await gitProject(root);
  const stateDir = path.join(root, "app", "workspace");
  const database = path.join(root, "app", "state.sqlite");
  const helperPath = await buildSandbox(root);
  const branch = await createWorktreeService({ stateDir }).create({ cwd: source, title: "Network fixture" });
  const sessionId = randomUUID();
  const store = new WorkbenchStore(database);
  store.addFork(sessionId, { parentSessionId: randomUUID(), forkEntryId: "network-fixture", workspaceId: branch.workspaceId });
  store.close();
  const host = createPowerShellHost({ stateDir, sessionDatabase: database, helperPath });
  const cwd = path.join(branch.cwd, "module");

  let accepted = 0;
  const server = http.createServer((_request, response) => { accepted++; response.end("fixture\n"); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const curl = path.join(windows, "System32", "curl.exe");
  const probe = ["--disable", "--noproxy", "*", "--silent", "--connect-timeout", "2", "--max-time", "3", "--output", "NUL",
    "--write-out", "%{http_code}", `http://127.0.0.1:${port}/`];
  const parent = await exec(curl, probe, { windowsHide: true });
  assert.equal(parent.stdout, "200");
  assert.equal(accepted, 1, "the host itself reaches the loopback test service");
  // Managed PowerShell runs in Constrained Language mode, so the probe uses the system curl client.
  const command = [
    // Start-Process keeps the native client launch working under the managed PowerShell drive mapping.
    `$probe = Start-Process -FilePath '${curl}' -WindowStyle Hidden -Wait -PassThru -ArgumentList @(${probe.filter((value) => !['--write-out', '%{http_code}'].includes(value)).map((value) => "'" + value + "'").join(',')})`,
    "'loopback exit ' + $probe.ExitCode",
    "Set-Content -LiteralPath 'network-probe.txt' -Value 'inside' -NoNewline",
  ].join("\n");
  const run = (network) => host.run({ sessionId, cwd, command, network, permissionMode: "bypass" });

  assert.deepEqual(await host.networkPolicy({ sessionId, cwd }), { policy: "blocked", granted: "blocked", workspaceId: branch.workspaceId });
  // Asking for Internet access without a grant still launches with the blocked token.
  const ungranted = await run("internet-client");
  assert.equal(ungranted.exitCode, 0, ungranted.stderr);
  assert.match(ungranted.stdout, /loopback exit (7|28)/);
  assert.equal(ungranted.network, "blocked");
  assert.equal(ungranted.capabilityCount, 0);
  assert.equal(ungranted.networkCapabilitySid, null);
  assert.equal(ungranted.networkGranted, "blocked");

  const scope = { sessionId, workspaceId: branch.workspaceId, root: await fs.realpath(branch.cwd) };
  const grant = host.setNetworkPolicy(scope, "internet-client");
  const policy = await host.networkPolicy({ sessionId, cwd });
  assert.equal(policy.policy, "internet-client");
  assert.equal(policy.capabilitySid, "S-1-15-3-1");
  const allowed = await run("internet-client");
  assert.equal(allowed.exitCode, 0, allowed.stderr);
  assert.equal(allowed.appContainer && allowed.jobAssigned, true);
  assert.equal(allowed.network, "internet-client");
  assert.equal(allowed.capabilityCount, 1);
  assert.equal(allowed.networkCapabilitySid, "S-1-15-3-1");
  // AppContainer loopback isolation applies to both policies; no exemption is installed.
  assert.match(allowed.stdout, /loopback exit (7|28)/);
  // A call admitted as blocked stays blocked even while a grant exists.
  const admittedBlocked = await run("blocked");
  assert.equal(admittedBlocked.network, "blocked");
  assert.equal(admittedBlocked.capabilityCount, 0);

  // Revocation applies to the very next launch, even for a call admitted with Internet access.
  host.setNetworkPolicy(scope, "blocked");
  const revoked = await run("internet-client");
  assert.equal(revoked.network, "blocked");
  assert.equal(revoked.capabilityCount, 0);
  assert.match(revoked.stdout, /loopback exit (7|28)/);
  assert.equal(accepted, 1, "no restricted child reached the loopback service");
  assert.equal(await fs.readFile(path.join(cwd, "network-probe.txt"), "utf8"), "inside");

  const rows = host.executionAudit({ sessionId, workspaceId: branch.workspaceId }, 10);
  assert.deepEqual(rows.map((row) => [row.network.requested, row.network.granted, row.network.effective, row.token?.network,
    row.token?.capabilityCount, row.outcome]), [
    ["internet-client", "blocked", "blocked", "blocked", 0, "completed"],
    ["blocked", "blocked", "blocked", "blocked", 0, "completed"],
    ["internet-client", "internet-client", "internet-client", "internet-client", 1, "completed"],
    ["internet-client", "blocked", "blocked", "blocked", 0, "completed"],
  ]);
  assert.equal(rows[2].network.grantId, grant.grantId);
  assert.equal(rows[2].token.networkCapabilitySid, "S-1-15-3-1");
  assert.ok(rows.every((row) => row.permissionMode === "bypass" && row.environment === "local" && row.backend === "windows-appcontainer"));
  assert.deepEqual(host.networkEvents(scope, 5).map(({ kind }) => kind), ["revoked", "granted"]);
  assert.deepEqual(host.executionAudit({ sessionId: "other-session", workspaceId: branch.workspaceId }, 10), []);
});

async function nativeOutsideTool(cwd, sessionId, environment) {
  const prior = { ...process.env };
  Object.assign(process.env, environment);
  try {
    const pi = await import("@earendil-works/pi-coding-agent");
    const agentDir = path.join(cwd, "..", "agent-" + sessionId.slice(0, 8));
    await fs.mkdir(agentDir, { recursive: true });
    const modelRuntime = await pi.ModelRuntime.create({ agentDir, allowModelNetwork: false });
    const settingsManager = pi.SettingsManager.inMemory();
    const loader = new pi.DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noContextFiles: true,
      noPromptTemplates: true, additionalExtensionPaths: [path.join(repository, "resources", "pi-extensions", "outside-files.ts")] });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await pi.createAgentSession({ cwd, agentDir, settingsManager, modelRuntime, resourceLoader: loader,
      sessionManager: pi.SessionManager.inMemory(cwd, { id: sessionId }), tools: [OUTSIDE_FILE_TOOL] });
    await session.bindExtensions({ mode: "rpc" });
    assert.deepEqual(session.getActiveToolNames(), [OUTSIDE_FILE_TOOL]);
    const runner = session.extensionRunner;
    let calls = 0;
    return {
      session,
      execute: (params, signal) => runner.getToolDefinition(OUTSIDE_FILE_TOOL).execute(`call-${++calls}`, params, signal, undefined, runner.createContext()),
    };
  } finally {
    for (const key of Object.keys(environment)) {
      if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
    }
  }
}

test("the real Pi outside-file tool goes through the broker: deny is inert, once is single-use, project grants are exact and revocable", {
  skip: !windowsX64, timeout: 120_000,
}, async (t) => {
  const root = await scratch(t, "outside");
  const projectA = await gitProject(root, "project-a");
  const projectB = await gitProject(root, "project-b");
  const outsideDir = path.join(root, "outside");
  await fs.mkdir(outsideDir);
  const target = path.join(outsideDir, "notes.txt");
  const other = path.join(outsideDir, "other.txt");
  const original = Buffer.from("outside fixture\r\n");
  await fs.writeFile(target, original);
  await fs.writeFile(other, "other fixture\n");
  const helperPath = path.join(root, "beichen-approved-file.exe");
  await exec(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    path.join(repository, "electron", "escalations", "build-replace-helper.ps1"), "-OutputPath", helperPath], { windowsHide: true });

  const actor = { window: "A" };
  const sessionId = randomUUID();
  let scope = { projectRoot: projectA, workspaceRoot: projectA, cwd: projectA, sessionId, generation: 1, mode: "auto" };
  const service = createEscalationService({ stateDir: path.join(root, "approvals"), helperPath, protectedRoots: [path.join(root, "app")],
    resolveScope: async (who) => who === actor ? scope : null });
  t.after(() => service.dispose());
  const endpoint = startOutsideFileEndpoint({
    async authorize(request) {
      if (request.sessionId !== scope.sessionId || path.resolve(request.cwd) !== path.resolve(scope.cwd)) {
        throw Object.assign(new Error("x"), { code: "escalation_scope_unavailable" });
      }
      return actor;
    },
    propose: (who, request, options) => service.propose(who, request, options),
  });
  t.after(() => endpoint.close());
  await endpoint.ready;
  const tool = await nativeOutsideTool(projectA, sessionId, endpoint.environment);
  t.after(() => tool.session.dispose());
  const pending = async () => (await service.list(actor)).pending.filter((item) => item.state === "pending");
  const decideNext = async (decision) => {
    const [item] = await until(async () => { const items = await pending(); return items.length ? items : undefined; }, "approval card");
    await service.decide(actor, { id: item.id, decision });
    return item;
  };

  // Deny: the tool fails, nothing is read and the file is untouched.
  const denied = tool.execute({ action: "read", path: target });
  const card = await decideNext("deny");
  assert.equal(card.action, "read");
  assert.equal(card.file, target);
  await assert.rejects(denied, /denied this outside-Worktree file request\. Nothing was read or changed/);
  assert.deepEqual(await fs.readFile(target), original);

  // Once: exactly this request runs; the next identical request asks again.
  const once = tool.execute({ action: "read", path: target });
  await decideNext("once");
  const read = await once;
  assert.equal(read.details.authorization, "once");
  assert.equal(read.details.sha256, escalationScope.sha(original));
  assert.match(read.content[0].text, /outside fixture/);
  const again = tool.execute({ action: "read", path: target });
  await decideNext("deny");
  await assert.rejects(again, /denied/);

  // A denied update has no side effect.
  const next = "approved replacement\r\n";
  const deniedUpdate = tool.execute({ action: "update", path: target, content: next, expected_sha256: escalationScope.sha(original) });
  const updateCard = await decideNext("deny");
  assert.equal(updateCard.proposedSha, escalationScope.sha(Buffer.from(next)));
  await assert.rejects(deniedUpdate, /denied/);
  assert.deepEqual(await fs.readFile(target), original);

  // Project grant: only the same project, file and action pass without a card.
  const granted = tool.execute({ action: "read", path: target });
  await decideNext("project");
  assert.equal((await granted).details.authorization, "project");
  const saved = await tool.execute({ action: "read", path: target });
  assert.equal(saved.details.authorization, "saved-project");
  assert.deepEqual(await pending(), []);
  const otherFile = tool.execute({ action: "read", path: other });
  assert.equal((await decideNext("deny")).file, other);
  await assert.rejects(otherFile, /denied/);
  const updateNeedsCard = tool.execute({ action: "update", path: target, content: next, expected_sha256: escalationScope.sha(original) });
  assert.equal((await decideNext("deny")).action, "update", "a read grant does not authorize an update");
  await assert.rejects(updateNeedsCard, /denied/);

  // Manual mode asks for each operation even with a saved grant.
  scope = { ...scope, mode: "manual", generation: 2 };
  const manual = tool.execute({ action: "read", path: target });
  await decideNext("deny");
  await assert.rejects(manual, /denied/);
  scope = { ...scope, mode: "auto", generation: 3 };
  assert.equal((await tool.execute({ action: "read", path: target })).details.authorization, "saved-project");

  // A different project does not inherit the grant.
  scope = { projectRoot: projectB, workspaceRoot: projectB, cwd: projectB, sessionId, generation: 4, mode: "auto" };
  const toolB = await nativeOutsideTool(projectB, sessionId, endpoint.environment);
  t.after(() => toolB.session.dispose());
  const crossProject = toolB.execute({ action: "read", path: target });
  await decideNext("deny");
  await assert.rejects(crossProject, /denied/);

  // Back in project A, revocation takes effect on the next request.
  scope = { projectRoot: projectA, workspaceRoot: projectA, cwd: projectA, sessionId, generation: 5, mode: "auto" };
  const [grantRow] = (await service.list(actor)).grants;
  assert.equal(grantRow.file, target);
  assert.equal(await service.revoke(actor, { id: grantRow.id }), true);
  const afterRevoke = tool.execute({ action: "read", path: target });
  await decideNext("deny");
  await assert.rejects(afterRevoke, /denied/);

  // Stop (abort) settles a pending card as cancelled.
  const controller = new AbortController();
  const stopped = tool.execute({ action: "read", path: target }, controller.signal);
  await until(async () => (await pending()).length === 1, "pending before Stop");
  controller.abort();
  await assert.rejects(stopped, /escalation_cancelled|cancelled/);
  await until(async () => (await pending()).length === 0, "pending cleared after Stop");
  const audit = (await service.list(actor)).audit;
  assert.ok(audit.some((entry) => entry.state === "grant-revoked"));
  assert.ok(audit.some((entry) => entry.state === "cancelled"));
  assert.deepEqual(await fs.readFile(target), original);
});

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(name, fn) { assert.ok(!handlers.has(name), name); handlers.set(name, fn); },
    removeHandler(name) { handlers.delete(name); },
    invoke(record, name, input) { return handlers.get(name)({ record }, input); },
  };
}

test("desktop binding gates network consent, refuses Plan and unmanaged sessions and re-verifies scope after every await", {
  timeout: 60_000,
}, async (t) => {
  const root = await scratch(t, "desktop");
  const source = await gitProject(root);
  const workspaceStateDir = path.join(root, "app", "workspace");
  const branch = await createWorktreeService({ stateDir: workspaceStateDir }).create({ cwd: source, title: "Desktop fixture" });
  const managedRoot = await fs.realpath(branch.cwd);
  const ipcMain = fakeIpc();
  const sent = [];
  const record = { closed: false, generation: 0, stopping: false, gate: undefined,
    window: { isDestroyed: () => false, webContents: { id: 7, send: (channel) => sent.push(channel) } },
    config: { surface: "codex", routeTier: "full", cwd: managedRoot, permissionMode: "auto" }, backend: { id: "backend-1" },
    sessionId: "session-a" };
  const sessions = { "session-a": { workspaceId: branch.workspaceId }, "session-b": { workspaceId: branch.workspaceId }, "plain": {} };
  const grants = [];
  const host = {
    async inspect() { return { managedWorktree: true, shell: { available: true } }; },
    async networkPolicy() { return grants.at(-1) === "internet-client" ? { policy: "internet-client", granted: "internet-client", capabilitySid: "S-1-15-3-1" } :
      { policy: "blocked", granted: "blocked" }; },
    async getNetworkCapabilities() { return { blocked: true, internetClient: true, capabilitySid: "S-1-15-3-1" }; },
    setNetworkPolicy(scope, policy) {
      assert.deepEqual(Object.keys(scope).sort(), ["root", "sessionId", "workspaceId"]);
      assert.equal(scope.workspaceId, branch.workspaceId);
      grants.push(policy);
      return { policy, changed: true, grantedAt: 1 };
    },
    executionAudit: () => [], networkEvents: () => [],
  };
  const desktop = installProjectEnvironmentDesktop({
    ipcMain, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, safeStorage: {},
    recordForEvent: (event) => event.record, canAccess: (value) => !value.closed,
    scopeForRecord: async (value) => ({ root: value.config.cwd, sessionId: value.sessionId }),
    scopeGeneration: (value) => value.generation, sessionMetadata: (id) => sessions[id],
    permissionMode: (value) => value.config.permissionMode, getPowerShellHost: () => host,
    life: (value) => ({ stop: value.stopping }), nativePolicyVerified: () => true,
    async readRunState(value) {
      if (value.gate) await value.gate;
      return { model: { provider: "fixture", id: "fixture-model", name: "Fixture" }, thinkingLevel: "high", profile: "CODEX" };
    },
    paths: { appStateDir: path.join(root, "app", "workbench"), workspaceStateDir, sessionDatabase: path.join(root, "app", "state.sqlite"),
      sandboxHelper: path.join(root, "missing-helper.exe") },
    protectedRoots: [path.join(root, "app")],
  });
  t.after(() => desktop.dispose());
  for (const channel of ["workbench-run:context", "workbench-run:set-network", "workbench-run:audit", "project-set:view", "environments:view",
    "outside-approval:view", "outside-approval:decide"]) assert.ok(ipcMain.handlers.has(channel), channel);

  const context = await ipcMain.invoke(record, "workbench-run:context");
  assert.equal(context.scope.sessionId, "session-a");
  assert.equal(context.environment.kind, "local");
  assert.equal(context.worktree.id, branch.workspaceId);
  assert.equal(context.permission.mode, "auto");
  assert.equal(context.permission.shell, true);
  assert.equal(context.network.policy, "blocked");
  assert.deepEqual(context.model, { provider: "fixture", id: "fixture-model", name: "Fixture" });
  assert.equal(context.thinking, "high");
  assert.deepEqual(context.role, { id: "executor", profile: "CODEX" });
  assert.equal(context.project.folders, 1);
  await assert.rejects(ipcMain.invoke(record, "workbench-run:context", { sessionId: "forged" }), /project_environment_request_invalid/);

  // Consent must be the exact phrase; renderer input never names a scope.
  for (const input of [{ policy: "internet-client", consent: true }, { policy: "internet-client" },
    { policy: "internet-client", consent: NETWORK_CONSENT, sessionId: "session-b" }, { policy: "blocked", consent: NETWORK_CONSENT }]) {
    await assert.rejects(ipcMain.invoke(record, "workbench-run:set-network", input), /project_environment_request_invalid/);
  }
  assert.deepEqual(grants, []);
  const enabled = await ipcMain.invoke(record, "workbench-run:set-network", { policy: "internet-client", consent: NETWORK_CONSENT });
  assert.equal(enabled.policy, "internet-client");
  assert.ok(sent.includes("workbench-run:changed"));
  assert.equal((await ipcMain.invoke(record, "workbench-run:context")).network.policy, "internet-client");

  record.config.permissionMode = "plan";
  await assert.rejects(ipcMain.invoke(record, "workbench-run:set-network", { policy: "internet-client", consent: NETWORK_CONSENT }),
    /network_policy_plan_read_only/);
  const planned = await ipcMain.invoke(record, "workbench-run:context");
  assert.deepEqual(planned.role, { id: "planner", profile: "CODEX" });
  assert.equal(planned.permission.shell, false);
  assert.equal(planned.permission.reason, "project_environment_plan_read_only");
  assert.equal(planned.network.reason, "network_policy_plan_read_only");
  // Blocking stays possible in every mode.
  assert.equal((await ipcMain.invoke(record, "workbench-run:set-network", { policy: "blocked", consent: null })).policy, "blocked");
  record.config.permissionMode = "auto";

  record.stopping = true;
  await assert.rejects(ipcMain.invoke(record, "workbench-run:set-network", { policy: "internet-client", consent: NETWORK_CONSENT }),
    /project_environment_scope_changed/);
  record.stopping = false;

  record.sessionId = "plain";
  await assert.rejects(ipcMain.invoke(record, "workbench-run:set-network", { policy: "internet-client", consent: NETWORK_CONSENT }),
    /network_policy_managed_worktree_required/);
  const unmanaged = await ipcMain.invoke(record, "workbench-run:context");
  assert.equal(unmanaged.worktree, null);
  assert.equal(unmanaged.network.reason, "network_policy_managed_worktree_required");

  // A session switch while the context is being read discards the stale answer.
  record.sessionId = "session-a";
  const gate = Promise.withResolvers();
  record.gate = gate.promise;
  const racing = ipcMain.invoke(record, "workbench-run:context");
  await new Promise((resolve) => setTimeout(resolve, 50));
  record.sessionId = "session-b";
  record.generation++;
  record.gate = undefined;
  gate.resolve();
  await assert.rejects(racing, /project_environment_scope_(changed|unavailable)/);
  assert.equal((await ipcMain.invoke(record, "workbench-run:context")).scope.sessionId, "session-b");

  record.closed = true;
  await assert.rejects(ipcMain.invoke(record, "workbench-run:context"), /project_environment_scope_unavailable/);
  assert.deepEqual(grants, ["internet-client", "blocked"]);
});
