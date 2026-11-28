import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sandboxModule from "../electron/sandbox/windows-sandbox.cjs";
import worktreeModule from "../electron/workspace/worktree-service.cjs";

const { createSandboxRunner, replaceReceipt } = sandboxModule;
const { createWorktreeService } = worktreeModule;
const exec = promisify(execFile);
const isWindows = process.platform === "win32" && process.arch === "x64";
const windows = process.env.SystemRoot || "C:\\Windows";
const powershell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const modulePath = fileURLToPath(new URL("../electron/sandbox/windows-sandbox.cjs", import.meta.url));
const worktreeModulePath = fileURLToPath(new URL("../electron/workspace/worktree-service.cjs", import.meta.url));

function powershellArgs(script) {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

function pathLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

async function waitUntil(condition, label) {
  const until = Date.now() + 10_000;
  do {
    if (await condition()) return;
    await delay(25);
  } while (Date.now() < until);
  throw new Error("Timed out waiting for " + label);
}

function pidIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

async function host(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-kernel-sandbox-"));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const helperPath = path.join(scratch, "native", "beichen-windows-sandbox.exe");
  await exec(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath], {
    windowsHide: true,
  });
  assert.ok((await fs.stat(helperPath)).size > 0);
  const config = { stateDir: path.join(scratch, "app-state"), helperPath };
  const runner = createSandboxRunner(config);
  return { runner, scratch, config };
}

test("Windows kernel allows owned filesystem writes, denies outside canaries and loopback, and cleans profile", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const { runner, scratch } = await host(t);
  assert.deepEqual(await runner.getCapabilities(),
    { available: true, kind: "windows-appcontainer", jobObjects: true, network: "denied" });
  const workspace = await runner.createWorkspace();
  await fs.writeFile(path.join(workspace.cwd, "existing.txt"), "owned input");
  const outside = path.join(scratch, "outside-canary");
  await fs.mkdir(outside);
  const foreignFile = path.join(outside, "contents.txt");
  const prohibitedFile = path.join(outside, "forbidden.txt");
  await fs.writeFile(foreignFile, "unchanged canary");

  let accepted = 0;
  const server = net.createServer((socket) => { accepted++; socket.end(); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => {
    const baseline = net.connect(port, "127.0.0.1");
    baseline.once("error", reject);
    baseline.once("end", resolve);
  });
  assert.equal(accepted, 1);

  const script = [
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
    "[IO.File]::WriteAllText([IO.Path]::Combine([Environment]::CurrentDirectory,'generated.txt'), 'workspace')",
    "[IO.File]::WriteAllText([IO.Path]::Combine($env:BEICHEN_SANDBOX_TEMP,'generated.txt'), 'scratch')",
    "if ([IO.File]::ReadAllText([IO.Path]::Combine($env:BEICHEN_SANDBOX_WORKSPACE,'existing.txt')) -eq 'owned input') { Write-Output 'inside read' }",
    "try { [IO.File]::ReadAllText(" + pathLiteral(foreignFile) + ") | Out-Null; Write-Output 'outside read succeeded' } catch [UnauthorizedAccessException] { Write-Output 'outside read denied' }",
    "try { [IO.File]::WriteAllText(" + pathLiteral(prohibitedFile) + ",'outside'); Write-Output 'outside write succeeded' } catch [UnauthorizedAccessException] { Write-Output 'outside write denied' }",
    "$client = New-Object Net.Sockets.TcpClient",
    "try { $connection = $client.BeginConnect('127.0.0.1'," + port + ",$null,$null); if ($connection.AsyncWaitHandle.WaitOne(1200)) { $client.EndConnect($connection); Write-Output 'loopback succeeded' } else { Write-Output 'loopback timed out' } } catch { Write-Output 'loopback denied' } finally { $client.Dispose() }",
    "if (Test-Path Env:BEICHEN_SANDBOX_TEST_PRIVATE) { Write-Output 'environment was inherited' }",
    "[Console]::Error.WriteLine('sandbox stderr')",
    "exit 7",
  ].join("\n");
  const key = "BEICHEN_SANDBOX_TEST_PRIVATE";
  const previous = process.env[key];
  let native;
  try {
    process.env[key] = "test-only environment canary";
    native = await runner.run({ workspaceId: workspace.workspaceId, executable: powershell, args: powershellArgs(script) }).result;
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  assert.equal(native.exitCode, 7);
  assert.equal(native.cancelled, false);
  assert.equal(native.appContainer, true);
  assert.equal(native.jobAssigned, true);
  assert.equal(native.capabilityCount, 0);
  assert.equal(native.network, "blocked");
  assert.equal(native.networkCapabilitySid, null);
  assert.equal(native.truncated, false);
  assert.match(native.stdout, /inside read/);
  assert.match(native.stdout, /outside read denied/);
  assert.match(native.stdout, /outside write denied/);
  assert.match(native.stdout, /loopback (denied|timed out)/);
  assert.doesNotMatch(native.stdout, /succeeded|environment was inherited/);
  assert.match(native.stderr, /sandbox stderr/);
  assert.equal(accepted, 1);
  assert.equal(await fs.readFile(path.join(workspace.cwd, "generated.txt"), "utf8"), "workspace");
  assert.equal(await fs.readFile(path.join(workspace.temporaryDir, "generated.txt"), "utf8"), "scratch");
  assert.equal(await fs.readFile(foreignFile, "utf8"), "unchanged canary");
  await assert.rejects(fs.lstat(prohibitedFile), { code: "ENOENT" });
  assert.deepEqual((await fs.readdir(path.dirname(workspace.cwd))).sort(), ["temporary", "workspace"]);
});

test("native programs started by the sandboxed PowerShell run, write both streams and set $LASTEXITCODE", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const { runner } = await host(t);
  const workspace = await runner.createWorkspace();
  await fs.writeFile(path.join(workspace.cwd, "input.txt"), "alpha\r\nbeta\r\n");
  // Windows PowerShell 5.1 silently skips native programs when PATHEXT is missing from the environment block.
  const script = [
    "$ProgressPreference='SilentlyContinue'",
    "New-PSDrive -Name Box -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) | Out-Null; Set-Location Box:",
    "Write-Output ('pathext=' + $env:PATHEXT)",
    "& cmd.exe /d /c 'echo native-out & echo native-err 1>&2 & exit 7'",
    "Write-Output ('code=' + $LASTEXITCODE)",
    "$found = & findstr.exe /n beta input.txt",
    "Write-Output ('found=' + $found + ' code=' + $LASTEXITCODE)",
    "& cmd.exe /d /c 'echo made> native-made.txt'",
    "exit $LASTEXITCODE",
  ].join("\n");
  const result = await runner.run({ workspaceId: workspace.workspaceId, executable: powershell, args: powershellArgs(script) }).result;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^pathext=\.COM;\.EXE;\.BAT;\.CMD/m);
  assert.match(result.stdout, /^native-out\s*$/m);
  assert.match(result.stdout, /^code=7\r?$/m);
  assert.match(result.stdout, /^found=2:beta code=0\r?$/m);
  assert.match(result.stderr, /native-err/);
  assert.equal((await fs.readFile(path.join(workspace.cwd, "native-made.txt"), "utf8")).trim(), "made");
  const direct = await runner.run({ workspaceId: workspace.workspaceId, executable: powershell,
    args: powershellArgs([script.split("\n")[1], "& cmd.exe /d /c 'exit 9'; exit $LASTEXITCODE"].join("\n")) }).result;
  assert.equal(direct.exitCode, 9);
});

test("cancel terminates a real Internet-capable Windows AppContainer descendant and scrubs the cleanup receipt", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const { runner } = await host(t);
  const workspace = await runner.createWorkspace();
  const descendant = powershellArgs("Start-Sleep -Seconds 25").join(" ");
  const pidMarker = path.join(workspace.cwd, "descendant.pid");
  const script = [
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
    "$start = New-Object Diagnostics.ProcessStartInfo",
    "$start.FileName = " + pathLiteral(powershell),
    "$start.UseShellExecute = $false",
    "$start.CreateNoWindow = $true",
    "$start.WorkingDirectory = $env:BEICHEN_SANDBOX_WORKSPACE",
    "$start.Arguments = " + pathLiteral(descendant),
    "$process = [Diagnostics.Process]::Start($start)",
    "[IO.File]::WriteAllText(" + pathLiteral(pidMarker) + ", $process.Id.ToString())",
    "Write-Output ('spawned descendant ' + $process.Id)",
    "$process.WaitForExit()",
  ].join("\n");
  const operation = runner.run({ workspaceId: workspace.workspaceId, executable: powershell,
    args: powershellArgs(script), network: "internet-client" });
  t.after(() => {
    operation.cancel();
    return operation.result.catch(() => {});
  });
  let descendantPid;
  await waitUntil(async () => {
    try {
      const value = Number(await fs.readFile(pidMarker, "utf8"));
      if (!Number.isSafeInteger(value) || value <= 0) return false;
      descendantPid = value;
      return pidIsAlive(value);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return false;
    }
  }, "a live descendant PID");
  assert.equal(runner.cancel(operation.runId), true);
  const result = await operation.result;
  assert.equal(result.cancelled, true);
  assert.equal(result.exitCode, 1223);
  assert.equal(result.jobAssigned, true);
  assert.equal(result.network, "internet-client");
  assert.equal(result.networkCapabilitySid, "S-1-15-3-1");
  await waitUntil(() => !pidIsAlive(descendantPid) && !pidIsAlive(result.childPid), "both process exits");
  assert.equal(runner.cancel(operation.runId), false);
  assert.deepEqual((await fs.readdir(path.dirname(workspace.cwd))).sort(), ["temporary", "workspace"]);
});

test("the native runner refuses an arbitrary path, links, and a missing launcher", {
  skip: !isWindows, timeout: 20_000,
}, async (t) => {
  const { runner, scratch } = await host(t);
  assert.throws(() => runner.run({ workspaceId: scratch, executable: powershell }), /workspace ID/);
  const workspace = await runner.createWorkspace();
  const outside = path.join(scratch, "external.txt");
  await fs.writeFile(outside, "protected");
  await fs.link(outside, path.join(workspace.cwd, "shared.txt"));
  await assert.rejects(runner.run({ workspaceId: workspace.workspaceId, executable: powershell }).result, /independent regular/);
  assert.equal(await fs.readFile(outside, "utf8"), "protected");

  const missing = createSandboxRunner({
    stateDir: path.join(scratch, "untouched-state"),
    helperPath: path.join(scratch, "missing.exe"),
  });
  assert.equal((await missing.getCapabilities()).available, false);
  await assert.rejects(fs.lstat(path.join(scratch, "untouched-state")), { code: "ENOENT" });
});

test("abrupt application exit kills the sandbox and a new runner recovers the native profile", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const { runner, config } = await host(t);
  const workspace = await runner.createWorkspace();
  const pidFile = path.join(workspace.cwd, "running.pid");
  const script = [
    "[IO.File]::WriteAllText(" + pathLiteral(pidFile) + ", $PID.ToString())",
    "Start-Sleep -Seconds 25",
  ].join("\n");
  const request = { workspaceId: workspace.workspaceId, executable: powershell, args: powershellArgs(script) };
  const callerCode = [
    "const {createSandboxRunner} = require(process.argv[1]);",
    "const [options, request] = JSON.parse(process.argv[2]);",
    "createSandboxRunner(options).run(request).result.catch((error) => { console.error(error); process.exitCode = 1; });",
  ].join("\n");
  const caller = spawn(process.execPath, ["-e", callerCode, modulePath, JSON.stringify([config, request])],
    { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(caller, "exit");
  let stderr = "";
  caller.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (caller.exitCode === null && !caller.killed) caller.kill("SIGKILL");
    await exited;
  });
  let pid;
  const parent = path.dirname(workspace.cwd);
  let receipt;
  await waitUntil(async () => {
    if (caller.exitCode !== null) throw new Error(stderr || "Application process exited early");
    const text = await fs.readFile(pidFile, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    pid = Number(text);
    if (!Number.isSafeInteger(pid) || pid < 1 || !pidIsAlive(pid)) return false;
    const name = (await fs.readdir(parent)).find((file) => /^run-[a-f0-9]{32}\.json$/.test(file));
    if (name) receipt = JSON.parse(await fs.readFile(path.join(parent, name), "utf8"));
    return receipt?.helperPid;
  }, "running restricted command");
  assert.equal(caller.kill("SIGKILL"), true);
  await exited;
  await waitUntil(() => !pidIsAlive(pid) && !pidIsAlive(receipt.helperPid), "exit of the sandbox and its supervisor");
  assert.ok((await fs.readdir(parent)).includes("run-" + receipt.id + ".json"));
  const fresh = createSandboxRunner(config);
  assert.equal((await fresh.getCapabilities()).available, true);
  assert.deepEqual((await fs.readdir(parent)).sort(), ["temporary", "workspace"]);
  const next = await fresh.run({
    workspaceId: workspace.workspaceId,
    executable: path.join(windows, "System32", "cmd.exe"),
    args: ["/d", "/c", "exit", "0"],
  }).result;
  assert.equal(next.exitCode, 0);
  assert.deepEqual((await fs.readdir(parent)).sort(), ["temporary", "workspace"]);
});

test("Windows atomically replaces a native receipt after a real concurrent Node reader releases it", {
  skip: !isWindows, timeout: 5000,
}, async (t) => {
  const parent = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(parent, "beichen-native-receipt-sharing-"));
  const receipt = path.join(scratch, "run-receipt.json");
  const staged = receipt + ".next";
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(scratch)), parent);
    for (const file of [receipt, staged]) await fs.unlink(file).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await fs.rmdir(scratch);
  });
  const original = { id: "fixture", ownerPid: process.pid };
  const replacement = { ...original, helperPid: process.pid };
  await fs.writeFile(receipt, JSON.stringify(original));
  await fs.writeFile(staged, JSON.stringify(replacement));
  const reader = await fs.open(receipt, "r");
  let publication;
  try {
    await assert.rejects(fs.rename(staged, receipt), (error) => ["EPERM", "EACCES", "EBUSY"].includes(error.code));
    publication = replaceReceipt(staged, receipt);
    await delay(45);
    assert.deepEqual(JSON.parse(await reader.readFile("utf8")), original);
    assert.deepEqual(JSON.parse(await fs.readFile(staged, "utf8")), replacement);
  } finally {
    await reader.close();
    await publication;
  }
  assert.deepEqual(JSON.parse(await fs.readFile(receipt, "utf8")), replacement);
  await assert.rejects(fs.lstat(staged), { code: "ENOENT" });
});

async function managedFixture(t) {
  const { scratch, config } = await host(t);
  const source = path.join(scratch, "original checkout");
  const gitState = path.join(scratch, "worktree store");
  await fs.mkdir(path.join(source, "module"), { recursive: true });
  const git = (...args) => exec("git", ["-C", source, ...args], {
    windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" },
  });
  await git("init", "-b", "main");
  await git("config", "user.name", "Sandbox Fixture");
  await git("config", "user.email", "sandbox-fixture@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await git("config", "core.autocrlf", "false");
  await fs.writeFile(path.join(source, "module", "data.txt"), "committed source\n");
  await git("add", "module/data.txt");
  await git("commit", "-m", "fixture");
  await fs.writeFile(path.join(source, "module", "data.txt"), "original user's dirty data\n");
  const service = createWorktreeService({ stateDir: gitState });
  const worktree = await service.create({ cwd: source, title: "Sandbox branch" });
  const root = path.join(gitState, "git-worktrees");
  const runner = createSandboxRunner({ ...config, managedWorktrees: { root, status: service.status } });
  async function integrity() {
    const { stdout } = await exec(config.helperPath, ["inspect-managed", worktree.cwd], { windowsHide: true });
    return stdout.trim();
  }
  async function dacl() {
    const sourceScript = [
      "$kind = [Security.AccessControl.AccessControlSections]::Access",
      "$state = [IO.Directory]::GetAccessControl(" + pathLiteral(worktree.cwd) + ",$kind).GetSecurityDescriptorSddlForm($kind)",
      "$hash = [Security.Cryptography.SHA256]::Create()",
      "[Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($state)))",
    ].join("\n");
    const { stdout } = await exec(powershell, powershellArgs(sourceScript), { windowsHide: true });
    return stdout.trim();
  }
  return { config, gitState, root, service, worktree, source, runner, integrity, dacl };
}

test("managed execution is physically bound to the registered Git Worktree and restores normal ACLs", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const fixture = await managedFixture(t);
  const { runner, worktree, source } = fixture;
  const labelBefore = await fixture.integrity();
  const daclBefore = await fixture.dacl();
  const script = [
    "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'",
    "$cwd = [Environment]::CurrentDirectory",
    "if (![String]::Equals($cwd, " + pathLiteral(path.join(worktree.cwd, "module")) + ", [StringComparison]::OrdinalIgnoreCase)) { exit 9 }",
    "[IO.File]::WriteAllText([IO.Path]::Combine($cwd,'data.txt'),'isolated app worktree')",
    "try { [IO.File]::WriteAllText(" + pathLiteral(path.join(source, "module", "data.txt")) + ",'outside'); exit 19 } catch [UnauthorizedAccessException] { Write-Output 'original denied' }",
    "exit 0",
  ].join("\n");
  const native = await runner.runManaged({
    workspaceId: worktree.workspaceId, relativeCwd: "module", executable: powershell, args: powershellArgs(script),
  }).result;
  assert.equal(native.exitCode, 0, native.stderr);
  assert.match(native.stdout, /original denied/);
  assert.equal(native.appContainer, true);
  assert.equal(await fixture.integrity(), labelBefore);
  assert.equal(await fixture.dacl(), daclBefore);
  assert.equal(await fs.readFile(path.join(worktree.cwd, "module", "data.txt"), "utf8"), "isolated app worktree");
  assert.equal(await fs.readFile(path.join(source, "module", "data.txt"), "utf8"), "original user's dirty data\n");
  assert.equal((await fixture.service.status({ workspaceId: worktree.workspaceId })).unstaged, 1);
  await assert.rejects(runner.runManaged({ workspaceId: worktree.workspaceId, relativeCwd: "..", executable: powershell }).result, /Unsafe workspace path/);
  await assert.rejects(runner.runManaged({
    workspaceId: "11111111-1111-1111-1111-111111111111", executable: powershell,
  }).result, /Managed worktree was not found/);
});

test("Windows Internet opt-in grants exactly one capability and preserves managed paths and loopback denial", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const fixture = await managedFixture(t);
  const { runner, worktree, source, config } = fixture;
  const labelBefore = await fixture.integrity();
  const daclBefore = await fixture.dacl();
  assert.deepEqual(await runner.getNetworkCapabilities(), { blocked: true, internetClient: true, capabilitySid: "S-1-15-3-1" });

  let accepted = 0;
  const server = net.createServer((socket) => { accepted++; socket.end(); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("error", reject);
    socket.once("end", resolve);
  });

  const outside = path.join(source, "module", "data.txt");
  const script = [
    "$ErrorActionPreference='Stop'",
    "[IO.File]::WriteAllText([IO.Path]::Combine([Environment]::CurrentDirectory,'capability.txt'), 'app owned')",
    "try { [IO.File]::ReadAllText(" + pathLiteral(outside) + ") | Out-Null; exit 19 } catch [UnauthorizedAccessException] { Write-Output 'outside denied' }",
    "try { [IO.File]::WriteAllText(" + pathLiteral(outside) + ",'changed'); exit 20 } catch [UnauthorizedAccessException] { Write-Output 'outside write denied' }",
    "$client = New-Object Net.Sockets.TcpClient",
    "try { $connection = $client.BeginConnect('127.0.0.1'," + port + ",$null,$null); if ($connection.AsyncWaitHandle.WaitOne(1200)) { $client.EndConnect($connection); Write-Output 'loopback reached' } else { Write-Output 'loopback timed out' } } catch { Write-Output 'loopback denied' } finally { $client.Dispose() }",
    "exit 0",
  ].join("\n");
  const request = { workspaceId: worktree.workspaceId, relativeCwd: "module", executable: powershell, args: powershellArgs(script) };
  assert.throws(() => runner.runManaged({ ...request, network: "private-network" }), /Invalid Windows sandbox network policy/);
  assert.throws(() => runner.runManaged({ ...request, network: "internet-client", hookEvent: "{}" }), /requires network blocking/);
  const expected = [["internet-client", 1, "S-1-15-3-1"], ["blocked", 0, null]];
  for (const [network, count, sid] of expected) {
    const native = await runner.runManaged(network === "blocked" ? request : { ...request, network }).result;
    assert.equal(native.exitCode, 0, native.stderr);
    assert.equal(native.appContainer && native.jobAssigned, true);
    assert.equal(native.network, network);
    assert.equal(native.capabilityCount, count);
    assert.equal(native.networkCapabilitySid, sid);
    assert.match(native.stdout, /outside denied/);
    assert.match(native.stdout, /outside write denied/);
    assert.match(native.stdout, /loopback (denied|timed out)/);
    assert.equal(accepted, 1);
    assert.equal(await fixture.integrity(), labelBefore);
    assert.equal(await fixture.dacl(), daclBefore);
  }
  assert.equal(await fs.readFile(outside, "utf8"), "original user's dirty data\n");
  assert.equal(await fs.readFile(path.join(worktree.cwd, "module", "capability.txt"), "utf8"), "app owned");
  assert.deepEqual(await fs.readdir(path.join(config.stateDir, "sandbox-workspaces")), []);
});

test("a granted toolchain folder runs from the sandbox Path through the toolchain capability, and revoking it removes access", {
  skip: !isWindows, timeout: 60_000,
}, async (t) => {
  const { runner, scratch } = await host(t);
  // A user-installed toolchain outside Program Files: AppContainers cannot read it by default.
  const toolchain = path.join(scratch, "toolchains", "node-bin");
  await fs.mkdir(toolchain, { recursive: true });
  await fs.copyFile(process.execPath, path.join(toolchain, "node.exe"));
  await fs.writeFile(path.join(toolchain, "private-notes.txt"), "toolchain folder file");
  const workspace = await runner.createWorkspace();
  const script = [
    "$ProgressPreference='SilentlyContinue'",
    "New-PSDrive -Name Box -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) | Out-Null; Set-Location Box:",
    "Write-Output ('shared=' + $env:SHARED_VALUE)",
    "try { & node.exe -e \"console.log('node ' + process.version); console.error('node stderr'); process.exit(3)\"; Write-Output ('code=' + $LASTEXITCODE) }",
    "catch { Write-Output 'node unavailable' }",
    "try { [IO.File]::WriteAllText(" + pathLiteral(path.join(toolchain, "planted.txt")) + ", 'x'); Write-Output 'toolchain write succeeded' }",
    "catch { Write-Output 'toolchain write denied' }",
  ].join("\n");
  const environment = { variables: { BEICHEN_TEST_SHARED: "x" }, path: [toolchain], toolchainRead: true };
  const launch = (extra) => runner.run({ workspaceId: workspace.workspaceId, executable: powershell, args: powershellArgs(script),
    environment: { ...environment, ...extra } }).result;
  // The helper refuses reserved, internal and credential-looking variables even if a host sent them.
  for (const variables of [{ BEICHEN_TEST_SHARED: "x" }, { GITHUB_TOKEN: "never" }, { Path: "C:\\elsewhere" }, { DB_PASSWORD: "never" }]) {
    await assert.rejects(launch({ variables }), /Refused sandbox environment variable/);
  }
  await assert.rejects(launch({ variables: {}, path: ["C:\\definitely-missing-toolchain"] }), /toolchain folder is unavailable/);
  const shared = { variables: { SHARED_VALUE: "visible" } };
  const before = await launch(shared);
  assert.equal(before.exitCode, 0, before.stderr);
  assert.match(before.stdout, /node unavailable/);
  assert.match(before.stdout, /^shared=visible\r?$/m);
  assert.equal(before.toolchainRead, true);
  assert.equal(before.capabilityCount, 1);
  assert.match(before.toolchainCapabilitySid, /^S-1-15-3-1024(?:-\d+){8}$/);

  const { capabilitySid } = await runner.toolchainCapability();
  assert.equal(capabilitySid, before.toolchainCapabilitySid);
  // Personal folders are never shareable, whatever the host asks.
  for (const personal of [os.homedir(), process.env.LOCALAPPDATA, path.dirname(os.homedir())]) {
    assert.deepEqual(await runner.setToolchainRead(personal, true), { capabilitySid, error: "invalid",
      message: "This folder holds personal data and cannot be shared with the sandbox" });
  }
  assert.equal((await runner.setToolchainRead(toolchain, true)).granted, true);
  assert.deepEqual(await runner.probeRead([toolchain, scratch], { toolchainRead: true }),
    [{ directory: toolchain, readable: true }, { directory: scratch, readable: false }]);
  assert.deepEqual(await runner.probeRead([toolchain], { toolchainRead: false }), [{ directory: toolchain, readable: false }]);
  const granted = await launch(shared);
  assert.match(granted.stdout, new RegExp(`node ${process.version.replaceAll(".", "\\.")}`));
  assert.match(granted.stdout, /^code=3\r?$/m);
  assert.match(granted.stderr, /node stderr/);
  // Read and execute only: the toolchain folder stays unwritable.
  assert.match(granted.stdout, /toolchain write denied/);
  await assert.rejects(fs.stat(path.join(toolchain, "planted.txt")), { code: "ENOENT" });
  // Without the capability in the token the same folder stays closed.
  const withoutCapability = await launch({ ...shared, toolchainRead: false });
  assert.match(withoutCapability.stdout, /node unavailable/);
  assert.equal(withoutCapability.capabilityCount, 0);

  assert.equal((await runner.setToolchainRead(toolchain, false)).granted, false);
  const revoked = await launch(shared);
  assert.match(revoked.stdout, /node unavailable/);
  assert.deepEqual(await runner.probeRead([toolchain], { toolchainRead: true }), [{ directory: toolchain, readable: false }]);
});

test("explicit Windows Internet opt-in can reach the fixed public HTTPS canary when the host can", {
  skip: !isWindows || process.env.BEICHEN_QA_NATIVE_PUBLIC_HEAD !== "1", timeout: 45_000,
}, async (t) => {
  const curl = path.join(windows, "System32", "curl.exe");
  const args = ["--disable", "--noproxy", "*", "--proto", "=https", "--head", "--silent", "--connect-timeout", "5",
    "--max-time", "8", "--output", "NUL", "--write-out", "%{http_code}", "https://example.com/"];
  const parent = await exec(curl, args, { windowsHide: true, timeout: 10_000,
    env: { SystemRoot: windows, WINDIR: windows, Path: path.join(windows, "System32") } })
    .then((result) => ({ code: 0, status: Number(result.stdout) }), (error) => ({ code: error.code, status: Number(error.stdout) || 0 }));
  const { runner, worktree, config } = await managedFixture(t);
  const request = { workspaceId: worktree.workspaceId, executable: curl, args };
  const blocked = await runner.runManaged(request).result;
  const allowed = await runner.runManaged({ ...request, network: "internet-client" }).result;
  const observed = (result) => ({ status: Number(result.stdout), code: result.exitCode, network: result.network,
    count: result.capabilityCount, sid: result.networkCapabilitySid });
  t.diagnostic(JSON.stringify({ parent, blocked: observed(blocked), allowed: observed(allowed) }));
  assert.equal(blocked.network, "blocked");
  assert.equal(blocked.capabilityCount, 0);
  assert.equal(allowed.network, "internet-client");
  assert.equal(allowed.capabilityCount, 1);
  assert.equal(allowed.networkCapabilitySid, "S-1-15-3-1");
  assert.ok(blocked.appContainer && blocked.jobAssigned && allowed.appContainer && allowed.jobAssigned);
  assert.equal(Number(blocked.stdout), 0);
  assert.notEqual(blocked.exitCode, 0);
  assert.deepEqual(await fs.readdir(path.join(config.stateDir, "sandbox-workspaces")), []);
  if (parent.code !== 0 || parent.status < 100 || parent.status > 599) {
    t.skip("The Windows host has no direct HTTPS path to the public canary");
    return;
  }
  assert.equal(allowed.exitCode, 0);
  assert.ok(Number(allowed.stdout) >= 100 && Number(allowed.stdout) <= 599);
});

test("a crashed managed command leaves a scoped journal that restores the registered root", {
  skip: !isWindows, timeout: 30_000,
}, async (t) => {
  const fixture = await managedFixture(t);
  const { config, root, gitState, runner, worktree } = fixture;
  const labelBefore = await fixture.integrity();
  const daclBefore = await fixture.dacl();
  const marker = path.join(worktree.cwd, "running.pid");
  const request = {
    workspaceId: worktree.workspaceId, executable: powershell,
    args: powershellArgs("[IO.File]::WriteAllText(" + pathLiteral(marker) + ", $PID.ToString()); Start-Sleep -Seconds 25"),
  };
  const callerCode = [
    "const {createSandboxRunner} = require(process.argv[1]);",
    "const {createWorktreeService} = require(process.argv[2]);",
    "const [config, root, stateDir, request] = JSON.parse(process.argv[3]);",
    "const status = createWorktreeService({stateDir}).status;",
    "createSandboxRunner({...config, managedWorktrees:{root, status}}).runManaged(request).result.catch((error) => { console.error(error); process.exitCode = 1; });",
  ].join("\n");
  const caller = spawn(process.execPath, [
    "-e", callerCode, modulePath, worktreeModulePath, JSON.stringify([config, root, gitState, request]),
  ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(caller, "exit");
  let stderr = "";
  caller.stderr.on("data", (chunk) => { stderr += chunk; });
  try {
    let receipt;
    let pid;
    const owned = path.join(config.stateDir, "sandbox-workspaces");
    await waitUntil(async () => {
      if (caller.exitCode !== null) throw new Error(stderr || "Managed command exited early");
      const text = await fs.readFile(marker, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      pid = Number(text);
      if (!Number.isSafeInteger(pid) || pid <= 0 || !pidIsAlive(pid)) return false;
      const capsules = await fs.readdir(owned);
      for (const capsuleName of capsules) {
        const capsule = path.join(owned, capsuleName);
        const name = (await fs.readdir(capsule)).find((file) => /^run-[a-f0-9]{32}\.json$/.test(file));
        if (!name) continue;
        const parsed = JSON.parse(await fs.readFile(path.join(capsule, name), "utf8"));
        if (parsed.worktreeId === worktree.workspaceId && parsed.helperPid) receipt = parsed;
      }
      return Boolean(receipt);
    }, "a real managed AppContainer");
    assert.match(await fixture.integrity(), /;;;LW\)$/);
    assert.notEqual(await fixture.dacl(), daclBefore);
    await assert.rejects(runner.runManaged({
      workspaceId: worktree.workspaceId, executable: powershell, args: powershellArgs("exit 0"),
    }).result, /already has a running sandbox command/);
    caller.kill("SIGKILL");
    await exited;
    await waitUntil(() => !pidIsAlive(pid) && !pidIsAlive(receipt.helperPid), "managed job and helper exits");
    assert.equal((await runner.getCapabilities()).available, true);
    assert.equal(await fixture.integrity(), labelBefore);
    assert.equal(await fixture.dacl(), daclBefore);
    assert.deepEqual(await fs.readdir(owned), []);
  } finally {
    if (caller.exitCode === null && !caller.killed) caller.kill("SIGKILL");
    await exited;
    const recovery = createSandboxRunner({ ...config, managedWorktrees: { root, status: fixture.service.status } });
    await recovery.getCapabilities();
  }
});
