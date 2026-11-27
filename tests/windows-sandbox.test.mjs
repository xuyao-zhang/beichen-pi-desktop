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

const { createSandboxRunner } = sandboxModule;
const exec = promisify(execFile);
const isWindows = process.platform === "win32" && process.arch === "x64";
const windows = process.env.SystemRoot || "C:\\Windows";
const powershell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const modulePath = fileURLToPath(new URL("../electron/sandbox/windows-sandbox.cjs", import.meta.url));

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

test("cancel terminates a real Windows AppContainer descendant and scrubs the cleanup receipt", {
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
  const operation = runner.run({ workspaceId: workspace.workspaceId, executable: powershell, args: powershellArgs(script) });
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
    const name = (await fs.readdir(parent)).find((file) => /^run-[a-f0-9]{32}\.json$/.test(file));
    if (name) receipt = JSON.parse(await fs.readFile(path.join(parent, name), "utf8"));
    return Number.isSafeInteger(pid) && pid > 0 && pidIsAlive(pid) && receipt?.helperPid;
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
