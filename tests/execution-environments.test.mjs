import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createExecutionEnvironmentService } from "../electron/environments/environment-service.cjs";
import { createEnvironmentHost, wslDistributions } from "../electron/environments/host.cjs";
import { createLocalEnvironment, bwrapArgs, seatbeltProfile } from "../electron/environments/local.cjs";
import { createSshEnvironment, localForward } from "../electron/environments/ssh.cjs";
import { createWslEnvironment, guestArgs } from "../electron/environments/wsl.cjs";
import { createContainerEnvironment, approvedContainer, dockerCreateArgs } from "../electron/environments/container.cjs";
import { startProcess, windowsOutput } from "../electron/environments/process.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const win = process.platform === "win32";
const exec = promisify(execFile);
const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-environments-fixture-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  return root;
}

test("WSL inventory decodes the stock launcher, distinguishes version 1 from 2 and avoids engine claims from file presence", async () => {
  const body = "  NAME                   STATE           VERSION\r\n* Ubuntu 24.04           Stopped         2\r\n  Debian                 Running         1\r\n  -bad                   Stopped         2\r\n";
  const text = windowsOutput(Buffer.from(body, "utf16le"));
  assert.equal(text, body);
  assert.deepEqual(wslDistributions(text), [{ name: "Ubuntu 24.04", version: 2, default: true }, { name: "Debian", version: 1, default: false }]);
  const host = await createEnvironmentHost().inspect();
  assert.equal(host.host.platform, process.platform);
  assert.equal(host.wsl.verified, false);
  assert.equal(host.container.verified, false);
  assert.equal(host.ssh.verified, false);
  if (host.wsl.state === "detected") assert.ok(host.wsl.distributions.length > 0);
  if (host.container.state === "detected") assert.ok(host.container.clients.length > 0);
});

test("portable command assembly narrows mounts, keeps loopback-only forwarding and rejects path escapes", () => {
  const args = bwrapArgs({ workspace: "/managed/project", scratch: "/managed/run", relativeCwd: "packages\\local", script: "pwd",
    readonly: ["/usr", "/bin"] });
  assert.deepEqual(args.slice(-12), ["--bind", "/managed/project", "/work", "--bind", "/managed/run", "/scratch",
    "--chdir", "/work/packages/local", "--", "/bin/sh", "-c", "pwd"]);
  assert.ok(args.includes("--unshare-net") && args.includes("--unshare-pid") && args.includes("--die-with-parent"));
  assert.throws(() => bwrapArgs({ relativeCwd: "../../host", script: "pwd" }), /environment_checkout_invalid/);
  const policy = seatbeltProfile('/managed/project"quoted', "/managed/user scratch");
  assert.match(policy, /\(deny default\)/);
  assert.match(policy, /project\\"quoted/);
  assert.doesNotMatch(policy, /allow network|allow process\*/);
  assert.equal(localForward({ localPort: 40100, remotePort: 3170 }), "127.0.0.1:40100:127.0.0.1:3170");
  assert.throws(() => localForward({ localPort: "0.0.0.0:3170", remotePort: 3170 }), /environment_ssh_forward_invalid/);
});

test("WSL and Docker deny unavailable runtimes and reserve only pinned, confined command layouts", async (t) => {
  const root = await fixture(t);
  const host = createEnvironmentHost();
  const detected = await host.inspect();
  assert.deepEqual(guestArgs("Qualified distro", ["/bin/sh", "-c", "pwd"]), ["--distribution", "Qualified distro", "--exec", "/bin/sh", "-c", "pwd"]);
  assert.throws(() => guestArgs("--exec", ["/bin/sh"]), /environment_wsl_distribution_invalid/);
  assert.throws(() => guestArgs("A distro", ["bash"]), /environment_wsl_distribution_invalid/);
  const wsl = createWslEnvironment({ host, stateDir: root });
  await assert.rejects(wsl.verify({ distribution: "Impossible fixture distro that is unregistered" }), /environment_wsl2_distribution_unavailable/);
  if (detected.container.state === "missing") {
    const container = createContainerEnvironment({ host, stateDir: root });
    await assert.rejects(container.verify({ profileId: "not-installed" }), /environment_container_client_unavailable/);
  }
  const workspace = path.join(root, "work spaces");
  const scratch = path.join(root, "scratch");
  const runId = "e".repeat(32);
  const imageId = "sha256:" + "a".repeat(64);
  const profile = { imageId, uid: 1000, gid: 1000 };
  const args = dockerCreateArgs({ runId, profile, workspace, scratch, relativeCwd: "nested\\component", script: "pwd" });
  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.equal(args[args.indexOf("--pull") + 1], "never");
  assert.equal(args[args.indexOf("--workdir") + 1], "/work/nested/component");
  assert.ok(args.includes(imageId) && args.includes("--read-only") && args.includes("--cap-drop"));
  assert.throws(() => dockerCreateArgs({ runId, profile: { imageId: "latest" }, workspace, scratch, relativeCwd: "", script: "pwd" }), /invalid/);
  assert.throws(() => dockerCreateArgs({ runId, profile: { ...profile, uid: 0 }, workspace, scratch, relativeCwd: "", script: "pwd" }), /invalid/);
  const trusted = { runId, imageId, workspace, scratch, uid: 1000, gid: 1000 };
  const observation = { Name: `/beichen-env-${runId}`, Image: imageId, State: { Running: false }, Config: { User: "1000:1000", Labels: { "com.beichen.environment.run": runId } },
    HostConfig: { ReadonlyRootfs: true, NetworkMode: "none", Privileged: false, RestartPolicy: { Name: "no" }, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges=true"] },
    Mounts: [{ Destination: "/work", Source: workspace, Type: "bind", RW: true }, { Destination: "/scratch", Source: scratch, Type: "bind", RW: true }] };
  assert.equal(approvedContainer(observation, trusted), true);
  assert.equal(approvedContainer({ ...observation, HostConfig: { ...observation.HostConfig, NetworkMode: "host" } }, trusted), false);
  assert.equal(approvedContainer({ ...observation, Mounts: [...observation.Mounts, { Destination: "/foreign" }] }, trusted), false);
});

test("an actual stock OpenSSH client verifies a private strict config without connection or identity changes", async (t) => {
  const host = createEnvironmentHost();
  if (!await host.executable("ssh")) { t.skip("No stock OpenSSH client is installed"); return; }
  const root = await fixture(t);
  const identityFile = path.join(root, "approved fixture identity");
  const identity = "A disposable path-only test marker. No real private key is needed here.\n";
  await fs.writeFile(identityFile, identity);
  const marker = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const name = Buffer.from("ssh-ed25519");
  const len = (value) => { const result = Buffer.alloc(4); result.writeUInt32BE(value); return result; };
  const hostKey = `ssh-ed25519 ${Buffer.concat([len(name.length), name, len(marker.length), marker]).toString("base64")}`;
  const service = createSshEnvironment({ host, stateDir: root });
  const status = await service.verifyLocalConfig({ host: "example.invalid", user: "fixture", port: 2222, identityFile, hostKey });
  assert.deepEqual(status, { state: "configured", verified: false, localConfigVerified: true, liveConnection: false,
    strictHostKeyChecking: true, forwarding: "loopback-only" });
  await assert.rejects(service.run({ profileId: "unchecked-host", scope: {}, script: "exit 0" }), /environment_ssh_authorization_required/);
  await assert.rejects(service.forward({ profileId: "unchecked-host", scope: {}, localPort: 3001, remotePort: 4001 }), /environment_ssh_authorization_required/);
  await assert.rejects(service.verifyLocalConfig({ host: "bad\nProxyCommand command", user: "fixture", identityFile, hostKey }), /environment_ssh_profile_invalid/);
  assert.equal(await fs.readFile(identityFile, "utf8"), identity);
  assert.deepEqual(await fs.readdir(path.join(root, "ssh")), []);
});

test("bounded process wrapper exits a real disposable child on explicit cancel or output overflow", async () => {
  const controller = new AbortController();
  const task = startProcess({ executable: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], signal: controller.signal, group: true });
  assert.ok(task.pid > 0);
  controller.abort();
  assert.equal((await task.result).reason, "cancelled");
  const output = await startProcess({ executable: process.execPath, args: ["-e", "process.stdout.write('x'.repeat(20000))"], limit: 4_096 }).result;
  assert.equal(output.reason, "output-limit");
  assert.ok(output.stdout.length <= 4_096);
});

test("on Windows Local capability and execution use a real AppContainer bound to the active app-managed Git Worktree", {
  skip: !win || process.arch !== "x64", timeout: 30_000,
}, async (t) => {
  const root = await fixture(t);
  const source = path.join(root, "source");
  const stateDir = path.join(root, "app", "environments");
  const workspaceStateDir = path.join(root, "app", "workspace");
  const sessionDatabase = path.join(root, "app", "state.sqlite");
  const helperPath = path.join(root, "native-helper.exe");
  const outside = path.join(root, "outside.txt");
  await fs.mkdir(path.join(source, "nested"), { recursive: true });
  await fs.writeFile(path.join(source, "nested", "base.txt"), "temporary original source");
  await fs.writeFile(outside, "unmodified outside canary");
  const git = (...args) => exec("git", ["-C", source, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
  await git("init", "-b", "main");
  await git("add", "--all");
  await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const registry = createWorktreeService({ stateDir: workspaceStateDir });
  const workspace = await registry.create({ cwd: source, title: "Environment native fixture" });
  const scope = { sessionId: randomUUID(), cwd: path.join(workspace.cwd, "nested") };
  const sessions = new WorkbenchStore(sessionDatabase);
  try { sessions.addManagedSession(scope.sessionId, { workspaceId: workspace.workspaceId, title: "Environment" }); }
  finally { sessions.close(); }
  await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath], { windowsHide: true });
  const service = createExecutionEnvironmentService({ workspaceStateDir, sessionDatabase, stateDir, helperPath });
  const capability = await service.capabilities(scope);
  assert.equal(capability.local.backend, "windows-appcontainer");
  assert.equal(capability.local.verified, true);
  assert.equal((await service.local.capabilities({ ...scope, cwd: source })).verified, false);
  const external = `'${outside.replaceAll("'", "''")}'`;
  const result = await service.local.run(scope, { script: [
    "Set-Content -LiteralPath 'owned.txt' -Value 'verified' -Encoding ASCII",
    `$readDenied = $false; try { Get-Content -LiteralPath ${external} -ErrorAction Stop | Out-Null } catch { $readDenied = $true }`,
    `$writeDenied = $false; try { Set-Content -LiteralPath ${external} -Value 'forbidden' -ErrorAction Stop } catch { $writeDenied = $true }`,
    "if (!$readDenied -or !$writeDenied) { exit 13 }",
  ].join("\n") });
  assert.equal(result.exitCode, 0);
  assert.equal(result.appContainer && result.jobAssigned, true);
  assert.match(await fs.readFile(path.join(scope.cwd, "owned.txt"), "utf8"), /verified/);
  assert.equal(await fs.readFile(outside, "utf8"), "unmodified outside canary");
  await assert.rejects(service.local.run({ ...scope, cwd: source }, { script: "exit 0" }));
});

test("portable native Local status is verified only after the on-host filesystem and loopback canaries", {
  skip: process.platform !== "linux" && process.platform !== "darwin", timeout: 20_000,
}, async (t) => {
  const root = await fixture(t);
  const service = createLocalEnvironment({ host: createEnvironmentHost(), stateDir: root });
  const status = await service.capabilities({});
  if (!status.verified) { t.skip(`Native adapter unavailable (${status.reason})`); return; }
  assert.equal(status.state, "verified");
  assert.equal(status.networking, "host-network-denied");
  assert.equal(status.backend, process.platform === "linux" ? "bwrap" : "seatbelt");
});
