import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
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

// The only deadline is the test's own timeout (its signal): a wait has no clock of its own that a loaded machine can beat.
// Anything that announces itself is awaited as an event (waitForOutput); this poll is for kernel state with no event
// (a process id disappearing, a service's own bookkeeping).
async function waitUntil(probe, description, signal) {
  for (;;) {
    signal?.throwIfAborted();
    const value = await probe();
    if (value) return value;
    try { await delay(40, undefined, { signal }); } catch { throw new Error("Timed out waiting for " + description); }
  }
}

// A long line typed into PowerShell is redrawn by PSReadLine after every character (quadratic output through ConPTY),
// which a loaded machine cannot finish in any bounded time. Long scripts go in a file and run from one short line.
async function runScript(svc, scope, directory, name, lines) {
  await fs.writeFile(path.join(directory, name), lines.join("\r\n") + "\r\n");
  await svc.write({ ...scope, data: "Invoke-Expression (Get-Content -Raw -LiteralPath " + literal(name) + ")\r" });
}

// Resolves when the terminal's output holds the text: checked now, then on every output event the service announces.
// Rejects immediately if the terminal exits/fails before emitting the expected text.
function waitForOutput(f, svc, scope, text, description, signal) {
  return new Promise((resolve, reject) => {
    const check = (event) => {
      if (event && event.terminalId !== scope.terminalId) return false;
      if (svc.readOutput(scope).output.includes(text)) { settle(); resolve(true); return true; }
      return false;
    };
    const onExit = (event) => {
      const terminalId = event?.terminalId ?? event?.tab?.terminalId;
      if (terminalId !== scope.terminalId) return;
      if (check()) return;
      settle();
      const state = event?.state ?? event?.tab?.state ?? "exited";
      const exitCode = event?.exitCode ?? event?.tab?.exitCode;
      const reason = event?.error ? `, error=${event.error}` : "";
      const tail = svc.readOutput(scope).output.slice(-400);
      reject(new Error(`Terminal exited before ${description} (state=${state}, exitCode=${exitCode ?? "unknown"}${reason}); output ended with ${JSON.stringify(tail)}`));
    };
    const onAbort = () => {
      settle();
      // A stalled terminal says where it stalled: what was awaited and the last bytes the shell produced.
      process.stderr.write("STALL waiting for " + description + "; terminal output ended with " + JSON.stringify(svc.readOutput(scope).output.slice(-400)) + "\n");
      reject(new Error("Timed out waiting for " + description));
    };
    const settle = () => {
      f.bus.off("output", check);
      f.bus.off("exit", onExit);
      signal?.removeEventListener("abort", onAbort);
    };
    f.bus.on("output", check);
    f.bus.on("exit", onExit);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (check()) return;
    const priorExit = f.exited?.get(scope.terminalId);
    if (priorExit) onExit(priorExit);
  });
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
  const bus = new EventEmitter();
  const exited = new Map();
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
    const service = createTerminalService({ ...options, notify: (event) => {
      if (event.type === "output") bus.emit("output", event);
      else if (event.type === "exit") {
        if (event.terminalId) exited.set(event.terminalId, event);
        bus.emit("exit", event);
      } else if (event.type === "error" && event.tab?.terminalId) {
        const exitEvent = { terminalId: event.tab.terminalId, state: event.tab.state, exitCode: event.tab.exitCode, error: event.error };
        exited.set(event.tab.terminalId, exitEvent);
        bus.emit("exit", exitEvent);
      } else if (event.type === "state" && event.tab?.terminalId && ["closed", "failed", "interrupted"].includes(event.tab.state)) {
        const exitEvent = { terminalId: event.tab.terminalId, state: event.tab.state, exitCode: event.tab.exitCode };
        exited.set(event.tab.terminalId, exitEvent);
        bus.emit("exit", exitEvent);
      } else if (event.type === "state" && event.tab?.terminalId && (event.tab.state === "starting" || event.tab.state === "running")) {
        exited.delete(event.tab.terminalId);
      }
      notify?.(event);
    } });
    services.push(service);
    return service;
  }
  return { root, repo, sessions, options, start, git, cleanup, bus, exited };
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
  skip: !windowsOnly, timeout: 300_000,
}, async (t) => {
  const f = await fixture(t);
  const { signal } = t;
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
  await waitForOutput(f, svc, scope, "PS Beichen:", "PowerShell prompt", signal);
  await write("$kept = 'persistent'; Set-Location -LiteralPath 'Beichen:\\module\\nested'");
  const nested = path.join(first.cwd, "nested");
  await waitUntil(async () => (await svc.list(first)).find((item) => item.cwd === nested), "verified live working directory", signal);
  const resized = await svc.resize({ ...scope, columns: 110, rows: 34 });
  assert.equal(resized.columns, 110);
  assert.equal(resized.rows, 34);
  await write("Set-Content -LiteralPath 'terminal-state.txt' -Value ($kept + ':' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height); " +
    "Write-Output ('TERMINAL_STATE_' + 'WRITTEN')");
  const stateFile = path.join(nested, "terminal-state.txt");
  await waitForOutput(f, svc, scope, "TERMINAL_STATE_WRITTEN", "PowerShell completed the file write", signal);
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
    "Write-Output ('BOUNDARY_' + 'CHECKED')",
  ];
  await runScript(svc, scope, nested, "boundary-check.ps1", check);
  const boundary = path.join(nested, "boundary.txt");
  await waitForOutput(f, svc, scope, "BOUNDARY_CHECKED", "OS filesystem and loopback result", signal);
  assert.equal((await fs.readFile(boundary, "utf8")).trim(), "True:False:False:False");
  assert.equal(await fs.readFile(foreign, "utf8"), "outside canary");
  assert.equal(accepted, 1);

  const child = ["$child = Start-Process -FilePath " + literal(shell) +
    " -WindowStyle Hidden -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand'," +
    literal(encode("Start-Sleep -Seconds 30")) + ")", "Set-Content -LiteralPath 'descendant.pid' -Value $child.Id", "Write-Output ('DESCENDANT_' + 'STARTED')"];
  await runScript(svc, scope, nested, "start-descendant.ps1", child);
  const marker = path.join(nested, "descendant.pid");
  await waitForOutput(f, svc, scope, "DESCENDANT_STARTED", "a native descendant to start", signal);
  const descendant = Number((await fs.readFile(marker, "utf8")).trim());
  assert.ok(descendant > 0 && alive(descendant), "the native descendant is alive");
  const ended = await svc.close(scope);
  assert.equal(ended.state, "closed");
  assert.equal(ended.exitCode, 1223);
  await waitUntil(() => !alive(terminal.childPid) && !alive(descendant), "kernel stopped the terminal process tree", signal);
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
  await waitForOutput(f, reopened, scope, "PS Beichen:", "reopened native prompt", signal);
  await reopened.write({ ...scope, data: "Set-Content -LiteralPath 'reopened.txt' -Value $Host.UI.RawUI.WindowSize.Width; Write-Output ('REOPENED_' + 'WRITTEN')\r" });
  const reopenedFile = path.join(nested, "reopened.txt");
  await waitForOutput(f, reopened, scope, "REOPENED_WRITTEN", "reopened terminal writes in exact restored directory", signal);
  assert.equal((await fs.readFile(reopenedFile, "utf8")).trim(), "110");
  await reopened.close(scope);
  assert.equal(await fs.readFile(path.join(f.repo, "module", "keep.txt"), "utf8"), "original dirty data\n");
  assert.deepEqual(await fs.readdir(path.join(f.options.stateDir, "native-isolation", "sandbox-workspaces")), []);
});

test("abrupt terminal owner exit kills the real Windows job and reopens interrupted metadata", {
  skip: !windowsOnly, timeout: 300_000,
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
  const terminal = await new Promise((resolve, reject) => {
    const ready = () => { if (stdout.includes("\n")) resolve(JSON.parse(stdout.split("\n")[0])); };
    owner.stdout.on("data", ready);
    owner.once("exit", () => reject(new Error(stderr || "Terminal fixture owner exited")));
    t.signal.addEventListener("abort", () => reject(new Error("Timed out waiting for isolated terminal owner ready")), { once: true });
    ready();
  });
  assert.ok(alive(terminal.childPid));
  owner.kill("SIGKILL");
  await exited;
  await waitUntil(() => !alive(terminal.childPid), "native terminal killed when its real owner disappeared", t.signal);
  const next = f.start();
  const restored = (await next.list(scope))[0];
  assert.equal(restored.terminalId, terminal.terminalId);
  assert.equal(restored.state, "interrupted");
  assert.equal(restored.cwd, scope.cwd);
  const capability = await next.getCapabilities(scope);
  assert.equal(capability.available, true, capability.reason);
  assert.deepEqual(await fs.readdir(path.join(f.options.stateDir, "native-isolation", "sandbox-workspaces")), []);
});

async function canaryTree(directory) {
  const result = {};
  for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    result[entry.name] = entry.isFile() ? (await fs.readFile(path.join(directory, entry.name))).toString("base64") : entry.isSymbolicLink() ? "link" : "dir";
  }
  return result;
}

test("terminal commands cannot escape through links, parent traversal or descendant processes", {
  skip: !windowsOnly, timeout: 300_000,
}, async (t) => {
  const f = await fixture(t);
  const { signal } = t;
  const [first] = f.sessions;
  const outside = path.join(f.root, "outside-canary");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "private.txt"), "outside canary\n");
  const before = await canaryTree(outside);
  const svc = f.start();

  // A link already inside the Worktree stops the sandboxed terminal from starting.
  await fs.symlink(outside, path.join(first.cwd, "host-junction"), "junction");
  await assert.rejects(svc.open(first), /independent regular files and directories/);
  assert.equal(svc.usesWorktree(first.workspaceId), false);
  await fs.rm(path.join(first.cwd, "host-junction"));

  const terminal = await svc.open({ ...first, columns: 120, rows: 30 });
  const scope = { ...first, terminalId: terminal.terminalId };
  await waitForOutput(f, svc, scope, "PS Beichen:", "PowerShell prompt", signal);
  const cmd = path.join(windows, "System32", "cmd.exe");
  const nested = encode(`Set-Content -LiteralPath ${literal(path.join(outside, "great-grandchild.txt"))} -Value x -ErrorAction Stop`);
  const probe = (name, action) => `try { ${action} | Out-Null; $r += '${name}=WROTE' } catch { $r += ('${name}=denied:' + $_.CategoryInfo.Reason) }`;
  const lines = [
    "$r = @()",
    probe("traversal", `Set-Content -LiteralPath (Join-Path (Get-Location).ProviderPath ${literal(path.join(path.relative(first.cwd, outside), "traversal.txt"))}) -Value x -ErrorAction Stop`),
    probe("absolute", `Set-Content -LiteralPath ${literal(path.join(outside, "private.txt"))} -Value changed -ErrorAction Stop`),
    probe("agentJunction", `New-Item -ItemType Junction -Path 'agent-junction' -Target ${literal(outside)} -ErrorAction Stop | Out-Null; Set-Content -LiteralPath 'agent-junction\through.txt' -Value x -ErrorAction Stop`),
    `$child = Start-Process -FilePath ${literal(cmd)} -ArgumentList @('/d', '/c', ${literal(`echo x>"${path.join(outside, "grandchild.txt")}"`)}) -Wait -PassThru -WindowStyle Hidden; $r += ('grandchildExit=' + $child.ExitCode)`,
    `$deeper = Start-Process -FilePath ${literal(cmd)} -ArgumentList @('/d', '/c', ${literal(`"${shell}" -NoProfile -NonInteractive -EncodedCommand ${nested}`)}) -Wait -PassThru -WindowStyle Hidden; $r += ('greatGrandchildExit=' + $deeper.ExitCode)`,
    "Set-Content -LiteralPath 'escape-results.txt' -Value $r",
    "Write-Output ('ESCAPE_' + 'PROBES_DONE')",
  ];
  await runScript(svc, scope, first.cwd, "escape-probes.ps1", lines);
  const results = path.join(first.cwd, "escape-results.txt");
  await waitForOutput(f, svc, scope, "ESCAPE_PROBES_DONE", "terminal escape probes", signal);
  const output = (await fs.readFile(results, "utf8")).trim().split(/\r?\n/);
  assert.deepEqual(output.slice(0, 2), ["traversal=denied:UnauthorizedAccessException", "absolute=denied:UnauthorizedAccessException"]);
  assert.match(output[2], /^agentJunction=denied:\w+$/);
  assert.match(output[3], /^grandchildExit=[1-9]\d*$/);
  assert.match(output[4], /^greatGrandchildExit=[1-9]\d*$/);
  assert.deepEqual(await canaryTree(outside), before);
  await svc.close(scope);
  assert.deepEqual(await canaryTree(outside), before);
});
