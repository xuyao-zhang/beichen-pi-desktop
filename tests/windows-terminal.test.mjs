import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { createTerminalService } from "../electron/terminal/terminal-service.cjs";
import { createTerminalProtocol } from "../electron/terminal/terminal-protocol.cjs";
import { registerTerminalIpc } from "../electron/terminal/terminal-ipc.cjs";

const exec = promisify(execFile);
const windows = process.env.SystemRoot || "C:\\Windows";
const shell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const windowsOnly = process.platform === "win32" && process.arch === "x64";
const buildHelper = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const serviceFile = fileURLToPath(new URL("../electron/terminal/terminal-service.cjs", import.meta.url));

function literal(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function encode(value) { return Buffer.from(value, "utf16le").toString("base64"); }

async function waitUntil(probe, description) {
  const until = Date.now() + 9_000;
  do {
    const value = await probe();
    if (value) return value;
    await delay(40);
  } while (Date.now() < until);
  throw new Error("Timed out waiting for " + description);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== "ESRCH") throw error; return false; }
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-terminal-fixture-"));
  const repo = path.join(root, "original repo");
  const stateDir = path.join(root, "app-state", "workspace");
  const sessionDatabase = path.join(root, "app-state", "state.sqlite");
  const helperPath = path.join(root, "beichen-windows-sandbox.exe");
  const services = [];
  const cleanup = [];
  t.after(async () => {
    await Promise.allSettled(cleanup.map((close) => close()));
    await Promise.allSettled(services.map((service) => service.dispose()));
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(repo, "module", "nested"), { recursive: true });
  const git = (...args) => exec("git", ["-C", repo, ...args], { windowsHide: true, env: {
    ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL",
  } });
  await git("init", "-b", "base");
  await fs.writeFile(path.join(repo, "module", "keep.txt"), "original baseline\n");
  await fs.writeFile(path.join(repo, "module", "nested", "keep.txt"), "nested baseline\n");
  await git("add", ".");
  await git("-c", "user.name=Terminal Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  await fs.writeFile(path.join(repo, "module", "keep.txt"), "original dirty data\n");
  const worktrees = createWorktreeService({ stateDir });
  const sessions = [];
  const store = new WorkbenchStore(sessionDatabase);
  try {
    for (const title of ["One", "Two"]) {
      const checkout = await worktrees.create({ cwd: repo, title });
      const sessionId = randomUUID();
      store.addManagedSession(sessionId, { workspaceId: checkout.workspaceId, title });
      sessions.push({ sessionId, cwd: path.join(checkout.cwd, "module"), workspaceId: checkout.workspaceId, root: checkout.cwd });
    }
  } finally { store.close(); }
  await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", buildHelper, "-OutputPath", helperPath],
    { windowsHide: true });
  const options = { stateDir, sessionDatabase, helperPath };
  function start(notify) {
    const service = createTerminalService({ ...options, notify });
    services.push(service);
    return service;
  }
  return { root, repo, sessions, options, start, git, cleanup };
}

test("native terminal control verifies the AppContainer ready frame and exact acknowledgements", async () => {
  const protocol = createTerminalProtocol();
  const frame = (text) => protocol.receive(Buffer.from(text));
  frame('BEICHEN_TERMINAL {"type":"ready","childPid":230,"appContainer":false,"jobAssigned":true,"capabilityCount":0}\n');
  await assert.rejects(protocol.request(() => {}, "resize", "120 36"), /not opened/);
  frame('noise\nBEICHEN_TERMINAL {"type":"ready","childPid":230,"appContainer":true,');
  frame('"jobAssigned":true,"capabilityCount":0}\r\n');
  assert.equal((await protocol.ready).childPid, 230);
  let sent;
  const accepted = protocol.request((line) => { sent = line; }, "resize", "120 36");
  await Promise.resolve();
  assert.equal(sent, "resize 1 120 36");
  frame('BEICHEN_TERMINAL {"type":"ack","id":214,"success":true}\n');
  frame('BEICHEN_TERMINAL {"type":"ack","id":1,"success":true}\n');
  await accepted;
  const closed = protocol.request(() => {}, "write", "YQ==");
  protocol.finish();
  await assert.rejects(closed, /exited/);
});

test("terminal IPC accepts only trusted session scope and rechecks it after lease approval", async () => {
  const channels = new Map();
  const configuredCwd = path.resolve(os.tmpdir(), "terminal-ipc-scope");
  const record = { config: { surface: "codex", routeTier: "full", cwd: configuredCwd } };
  let sessionId = "verified-native-session";
  let changeWhileOpening = false;
  let opens = 0;
  const routes = registerTerminalIpc({
    ipcMain: { handle: (name, fn) => channels.set(name, fn), removeHandler: (name) => channels.delete(name) },
    recordForEvent: () => record,
    getService: () => ({ open(input) { opens++; return input; }, dispose() {} }),
    scopeForRecord: async () => ({ sessionId, cwd: record.config.cwd }),
    withOpen: async (received, auth, operation) => {
      assert.equal(received, record);
      assert.equal(auth.sessionId, "verified-native-session");
      if (changeWhileOpening) sessionId = "other-session";
      return operation();
    },
  });
  const open = (payload) => channels.get("workbench:terminal-open")({}, payload);
  await assert.rejects(open({ cwd: "C:/unscoped", shell: "cmd.exe" }), /Invalid terminal request/);
  assert.deepEqual(await open({ columns: 90, rows: 25 }), { columns: 90, rows: 25, sessionId, cwd: configuredCwd });
  changeWhileOpening = true;
  await assert.rejects(open({ columns: 90, rows: 25 }), /session changed before launch/);
  assert.equal(opens, 1);
  await routes.dispose();
  assert.equal(channels.size, 0);
});

test("real Windows ConPTY retains PowerShell state, enforces boundaries and kills descendants", {
  skip: !windowsOnly, timeout: 38_000,
}, async (t) => {
  const f = await fixture(t);
  const [first, second] = f.sessions;
  const events = [];
  const svc = f.start((event) => events.push(event));
  const capability = await svc.getCapabilities(first);
  assert.equal(capability.available && capability.conpty && capability.jobObjects, true, capability.reason);
  assert.equal(capability.network, "denied");
  assert.equal(capability.onePerWorktree, true);
  assert.equal(capability.wsl.available, false);
  assert.equal((await svc.getCapabilities({ sessionId: randomUUID(), cwd: f.repo })).available, false);

  const acl = (await exec(f.options.helperPath, ["inspect-managed", first.root], { windowsHide: true })).stdout;
  const [terminal, other] = await Promise.all([
    svc.open({ ...first, title: "Native terminal", columns: 90, rows: 24 }),
    svc.open({ ...second, columns: 80, rows: 20 }),
  ]);
  assert.ok(alive(terminal.childPid) && alive(other.childPid));
  assert.equal(svc.usesWorktree(first.workspaceId), true);
  await assert.rejects(svc.open(first), /already uses this Worktree/);
  await assert.rejects(svc.write({ ...second, terminalId: terminal.terminalId, data: "echo denied\r" }), /does not belong/);
  const scope = { ...first, terminalId: terminal.terminalId };
  const otherScope = { ...second, terminalId: other.terminalId };
  const write = (data) => svc.write({ ...scope, data: data + "\r" });
  await waitUntil(() => svc.readOutput(scope).output.includes("PS Beichen:"), "PowerShell prompt");
  await write("$kept = 'persistent'; Set-Location -LiteralPath 'Beichen:\\module\\nested'");
  const nested = path.join(first.cwd, "nested");
  await waitUntil(async () => (await svc.list(first)).find((item) => item.cwd === nested), "verified live working directory");
  const resized = await svc.resize({ ...scope, columns: 110, rows: 34 });
  assert.equal(resized.columns, 110);
  assert.equal(resized.rows, 34);
  await write("Set-Content -LiteralPath 'terminal-state.txt' -Value ($kept + ':' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height); " +
    "Write-Output ('TERMINAL_STATE_' + 'WRITTEN')");
  const stateFile = path.join(nested, "terminal-state.txt");
  await waitUntil(() => svc.readOutput(scope).output.includes("TERMINAL_STATE_WRITTEN"), "PowerShell completed the file write");
  assert.equal((await fs.readFile(stateFile, "utf8")).trim(), "persistent:110x34");

  const foreign = path.join(f.root, "outside-canary.txt");
  await fs.writeFile(foreign, "outside canary");
  let accepted = 0;
  const server = net.createServer((socket) => { accepted++; socket.end(); });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  f.cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  await new Promise((resolve, reject) => {
    const client = net.connect(port, "127.0.0.1");
    client.once("error", reject);
    client.once("end", resolve);
  });
  assert.equal(accepted, 1);
  const cmd = literal(path.join(windows, "System32", "cmd.exe"));
  const curl = literal(path.join(windows, "System32", "curl.exe"));
  const systemProcess = (executable, args) => "Start-Process -FilePath " + executable +
    " -WindowStyle Hidden -Wait -PassThru -ArgumentList @(" + args.map(literal).join(",") + ")";
  const check = [
    "$check = " + systemProcess(cmd, ["/d", "/c", "exit", "23"]) + "; $systemCmd = ($check.ExitCode -eq 23);",
    "$read = " + systemProcess(cmd, ["/d", "/c", 'type "' + foreign + '" >NUL 2>NUL']) + "; $seen = ($read.ExitCode -eq 0);",
    "$write = " + systemProcess(cmd, ["/d", "/c", 'echo altered >"' + foreign + '" 2>NUL']) + "; $wrote = ($write.ExitCode -eq 0);",
    "$curl = " + systemProcess(curl, ["--noproxy", "*", "--max-time", "2", "--silent", "--fail", "http://127.0.0.1:" + port]) + "; $network = ($curl.ExitCode -eq 0);",
    "Set-Content -LiteralPath 'boundary.txt' -Value ($systemCmd.ToString() + ':' + $seen.ToString() + ':' + $wrote.ToString() + ':' + $network.ToString());",
  ].join(" ");
  await write(check);
  const boundary = path.join(nested, "boundary.txt");
  await waitUntil(() => fs.stat(boundary).catch(() => false), "OS filesystem and loopback result");
  assert.equal((await fs.readFile(boundary, "utf8")).trim(), "True:False:False:False");
  assert.equal(await fs.readFile(foreign, "utf8"), "outside canary");
  assert.equal(accepted, 1);

  const child = "$child = Start-Process -FilePath " + literal(shell) +
    " -WindowStyle Hidden -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand'," +
    literal(encode("Start-Sleep -Seconds 30")) + "); Set-Content -LiteralPath 'descendant.pid' -Value $child.Id";
  await write(child);
  const marker = path.join(nested, "descendant.pid");
  const descendant = await waitUntil(async () => {
    const text = await fs.readFile(marker, "utf8").catch(() => "");
    const pid = Number(text.trim());
    return pid > 0 && alive(pid) ? pid : false;
  }, "a live native descendant");
  const ended = await svc.close(scope);
  assert.equal(ended.state, "closed");
  assert.equal(ended.exitCode, 1223);
  await waitUntil(() => !alive(terminal.childPid) && !alive(descendant), "kernel stopped the terminal process tree");
  assert.equal((await exec(f.options.helperPath, ["inspect-managed", first.root], { windowsHide: true })).stdout, acl);
  assert.equal(svc.usesWorktree(first.workspaceId), false);
  assert.ok(alive(other.childPid));
  assert.match(svc.readOutput(scope).output, /PS Beichen:/);
  assert.ok(!svc.readOutput(scope).output.includes("BEICHEN_TERMINAL "));
  assert.ok(events.some((event) => event.type === "output" && event.terminalId === terminal.terminalId));
  await svc.close(otherScope);
  await svc.dispose();

  const reopened = f.start();
  const saved = (await reopened.list(first))[0];
  assert.equal(saved.terminalId, terminal.terminalId);
  assert.equal(saved.cwd, nested);
  assert.equal(saved.state, "closed");
  assert.equal(saved.columns, 110);
  assert.equal(saved.rows, 34);
  assert.equal(reopened.readOutput(scope).output, "");
  const live = await reopened.open(scope);
  assert.equal(live.terminalId, terminal.terminalId);
  assert.equal(live.cwd, nested);
  await waitUntil(() => reopened.readOutput(scope).output.includes("PS Beichen:"), "reopened native prompt");
  await reopened.write({ ...scope, data: "Set-Content -LiteralPath 'reopened.txt' -Value $Host.UI.RawUI.WindowSize.Width\r" });
  const reopenedFile = path.join(nested, "reopened.txt");
  await waitUntil(() => fs.stat(reopenedFile).catch(() => false), "reopened terminal writes in exact restored directory");
  assert.equal((await fs.readFile(reopenedFile, "utf8")).trim(), "110");
  await reopened.close(scope);
  assert.equal(await fs.readFile(path.join(f.repo, "module", "keep.txt"), "utf8"), "original dirty data\n");
  assert.deepEqual(await fs.readdir(path.join(f.options.stateDir, "native-isolation", "sandbox-workspaces")), []);
});

test("abrupt terminal owner exit kills the real Windows job and reopens interrupted metadata", {
  skip: !windowsOnly, timeout: 30_000,
}, async (t) => {
  const f = await fixture(t);
  const [scope] = f.sessions;
  const start = [
    "const { createTerminalService } = require(process.argv[1]);",
    "const [config, scope] = JSON.parse(process.argv[2]);",
    "createTerminalService(config).open(scope).then((tab) => process.stdout.write(JSON.stringify(tab) + '\\n'), (error) => { console.error(error); process.exitCode = 1; });",
  ].join("\n");
  const owner = spawn(process.execPath, ["-e", start, serviceFile, JSON.stringify([f.options, scope])],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(owner, "exit");
  f.cleanup.push(async () => {
    if (owner.exitCode === null && !owner.killed) owner.kill();
    await exited;
  });
  let stdout = "";
  let stderr = "";
  owner.stdout.on("data", (chunk) => { stdout += chunk; });
  owner.stderr.on("data", (chunk) => { stderr += chunk; });
  const terminal = await waitUntil(() => {
    if (owner.exitCode !== null) throw new Error(stderr || "Terminal fixture owner exited");
    return stdout.includes("\n") ? JSON.parse(stdout.split("\n")[0]) : false;
  }, "isolated terminal owner ready");
  assert.ok(alive(terminal.childPid));
  owner.kill("SIGKILL");
  await exited;
  await waitUntil(() => !alive(terminal.childPid), "native terminal killed when its real owner disappeared");
  const next = f.start();
  const restored = (await next.list(scope))[0];
  assert.equal(restored.terminalId, terminal.terminalId);
  assert.equal(restored.state, "interrupted");
  assert.equal(restored.cwd, scope.cwd);
  const capability = await next.getCapabilities(scope);
  assert.equal(capability.available, true, capability.reason);
  assert.deepEqual(await fs.readdir(path.join(f.options.stateDir, "native-isolation", "sandbox-workspaces")), []);
});
