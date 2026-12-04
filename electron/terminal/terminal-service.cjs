"use strict";

const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { StringDecoder } = require("node:string_decoder");
const { promisify } = require("node:util");
const { createSandboxRunner } = require("../sandbox/windows-sandbox.cjs");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { createTerminalProtocol } = require("./terminal-protocol.cjs");
const { TerminalStore, LIVE } = require("./terminal-store.cjs");

const exec = promisify(execFile);
const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const TAB_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const LOCATION_FILE = "beichen-terminal-location.txt";
const MAX_OUTPUT = 256 * 1024;
const MAX_INPUT = 64 * 1024;
const MAX_TERMINALS = 8;
const MAX_LOCATION = 32_768;

function dimensions(input) {
  const { columns, rows } = input;
  if (!Number.isInteger(columns) || columns < 20 || columns > 240 || !Number.isInteger(rows) || rows < 4 || rows > 120) {
    throw new Error("An integer terminal size of 20–240 columns by 4–120 rows is required");
  }
  return { columns, rows };
}

function titleFor(input, fallback) {
  if (input === undefined) return fallback ?? "Windows PowerShell";
  const title = typeof input === "string" && input.length <= 512 ? input.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > 120) throw new Error("Terminal title must have 1–120 characters");
  return title;
}

function sameRoot(root, at) { return pathKey(root) === pathKey(at) || isInside(root, at); }

function terminalError(message, reasonCode) {
  return Object.assign(new Error(message), reasonCode ? { reasonCode } : {});
}

async function sessionBinding(registry, sessionDatabase, { sessionId, cwd } = {}) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId) || typeof cwd !== "string" || !path.isAbsolute(cwd)) {
    throw terminalError("The terminal needs a verified Pi session and current checkout", "worktree_required");
  }
  const info = await statIfPresent(sessionDatabase);
  if (!info?.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
    throw terminalError("The Pi session is not bound to a managed Worktree", "worktree_required");
  }
  const database = new DatabaseSync(sessionDatabase, { readOnly: true });
  let workspaceId;
  try {
    database.exec("PRAGMA busy_timeout=3000");
    workspaceId = database.prepare("SELECT workspace_id FROM session_metadata WHERE id=?").get(sessionId)?.workspace_id;
  } finally { database.close(); }
  if (!workspaceId) throw terminalError("The Pi session is not bound to a managed Worktree", "worktree_required");
  const checkout = await registry.status({ workspaceId });
  if (!checkout.exists || !checkout.registered || !checkout.branchMatches || checkout.phase !== "active" || checkout.locked || checkout.frozen) {
    throw terminalError(checkout.frozen ? "The session Worktree is frozen" : "The session Worktree is unavailable or locked", "worktree_required");
  }
  const [root, sessionCwd] = await Promise.all([realDirectory(checkout.cwd), realDirectory(cwd)]);
  if (!sameRoot(root, sessionCwd)) throw terminalError("The terminal directory is outside the session Worktree", "worktree_required");
  return { sessionId, workspaceId, sessionCwd, root };
}

function bootstrap() {
  const lines = [
    "$ProgressPreference = 'SilentlyContinue'",
    "$global:BeichenTerminalRoot = $env:BEICHEN_SANDBOX_WORKSPACE",
    "$initial = [Environment]::CurrentDirectory.Substring($global:BeichenTerminalRoot.Length).TrimStart([IO.Path]::DirectorySeparatorChar)",
    "New-PSDrive -Name Beichen -PSProvider FileSystem -Root $global:BeichenTerminalRoot -Scope Global | Out-Null",
    "New-PSDrive -Name BeichenScratch -PSProvider FileSystem -Root $env:BEICHEN_SANDBOX_TEMP -Scope Global | Out-Null",
    "Set-Location ('Beichen:\\' + $initial)",
    "function global:prompt {",
    "  try { Set-Content -LiteralPath 'BeichenScratch:\\" + LOCATION_FILE + "' -Value $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath -Encoding UTF8 -NoNewline -ErrorAction Stop } catch {}",
    "  'PS ' + $PWD + '> '",
    "}",
  ];
  return ["-NoLogo", "-NoProfile", "-NoExit", "-EncodedCommand", Buffer.from(lines.join("\n"), "utf16le").toString("base64")];
}

async function observeLocation(scratch, root) {
  if (!scratch) return undefined;
  try {
    const entry = await inspectWorkspacePath(scratch, LOCATION_FILE);
    if (!entry.info || entry.info.nlink !== 1 || !entry.info.size || entry.info.size > MAX_LOCATION) return undefined;
    const handle = await fs.open(entry.absolute, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== entry.info.dev || stat.ino !== entry.info.ino || stat.size !== entry.info.size) return undefined;
      const body = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(body, 0, body.length, 0);
      const current = await handle.stat();
      if (bytesRead !== body.length || stat.mtimeMs !== current.mtimeMs || stat.size !== current.size) return undefined;
      const value = new TextDecoder("utf-8", { fatal: true }).decode(body);
      if (!path.isAbsolute(value) || /[\0\r\n]/.test(value) || !sameRoot(root, path.resolve(value))) return undefined;
      const canonical = await realDirectory(value);
      return sameRoot(root, canonical) ? canonical : undefined;
    } finally { await handle.close(); }
  } catch { return undefined; }
}

function withDeadline(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
    timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createTerminalService({ stateDir, sessionDatabase, helperPath, notify = () => {}, onReleased = () => {} }) {
  if (![stateDir, sessionDatabase, helperPath].every((value) => typeof value === "string" && path.isAbsolute(value))) {
    throw new Error("Terminal requires absolute app-owned runtime and state locations");
  }
  const registry = createWorktreeService({ stateDir });
  const runner = createSandboxRunner({ stateDir: path.join(stateDir, "native-isolation"), helperPath,
    managedWorktrees: { root: path.join(stateDir, "git-worktrees"), status: registry.status } });
  const windows = process.env.SystemRoot || "C:\\Windows";
  const shell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const active = new Map();
  const completed = new Map();
  let store;
  let disposing;
  let wslState;
  let nativeState;
  const state = () => store ??= new TerminalStore(stateDir);
  const resolve = (scope) => sessionBinding(registry, sessionDatabase, scope);
  const emit = (event) => { try { notify(event); } catch { /* A renderer may have closed. */ } };

  function update(entry, patch) {
    entry.tab = state().put({ ...entry.tab, ...patch });
    emit({ type: "state", tab: entry.tab });
    return entry.tab;
  }

  function scheduleLocation(entry) {
    if (entry.locationTimer || !entry.scratch || entry.tab.state !== "running") return;
    entry.locationTimer = setTimeout(async () => {
      entry.locationTimer = null;
      const cwd = await observeLocation(entry.scratch, entry.root);
      if (cwd && active.get(entry.tab.terminalId) === entry && entry.tab.state === "running" && pathKey(cwd) !== pathKey(entry.tab.cwd)) {
        try { update(entry, { cwd }); } catch { /* App shutdown can overlap a prompt. */ }
      }
    }, 25);
    entry.locationTimer.unref();
  }

  function output(entry, chunk) {
    const text = entry.decoder.write(chunk);
    if (!text) return;
    entry.sequence++;
    const joined = entry.output + text;
    entry.truncated ||= joined.length > MAX_OUTPUT;
    entry.output = joined.slice(-MAX_OUTPUT);
    if (/^[\uDC00-\uDFFF]/.test(entry.output)) entry.output = entry.output.slice(1);
    emit({
      type: "output", terminalId: entry.tab.terminalId, sessionId: entry.tab.sessionId,
      sessionCwd: entry.tab.sessionCwd, sequence: entry.sequence, chunk: text,
    });
    scheduleLocation(entry);
  }

  function getNativeCapability() {
    nativeState ||= runner.getTerminalCapabilities().then(async (status) => {
      if (!status.available) {
        nativeState = undefined;
        return { ...status, reasonCode: process.platform !== "win32" ? "unsupported" : "sandbox_unavailable" };
      }
      const installed = await statIfPresent(shell);
      if (!installed?.isFile() || installed.isSymbolicLink()) {
        nativeState = undefined;
        return { available: false, reason: "Windows PowerShell is unavailable", reasonCode: "unsupported" };
      }
      const build = Number(os.release().split(".").at(-1));
      return { ...status, ...(Number.isSafeInteger(build) && build > 0 ? { windowsBuild: build } : {}) };
    });
    return nativeState;
  }

  function wslCapability() {
    wslState ??= (async () => {
      if (process.platform !== "win32") return { available: false, detected: false, reason: "WSL is a Windows host feature" };
      try {
        await exec(path.join(windows, "System32", "wsl.exe"), ["--list", "--quiet"], { windowsHide: true, timeout: 3_000 });
        return { available: false, detected: true, reason: "A verified WSL terminal isolation adapter is unavailable" };
      } catch {
        return { available: false, detected: false, reason: "The WSL runtime did not report an available local installation" };
      }
    })();
    return wslState;
  }

  async function getCapabilities(scope) {
    const [native, wsl] = await Promise.all([getNativeCapability(), wslCapability()]);
    if (!native.available) {
      const reasonCode = native.reasonCode ?? (process.platform !== "win32" ? "unsupported" : "sandbox_unavailable");
      return { ...native, reasonCode, wsl, onePerWorktree: true };
    }
    try {
      const binding = await resolve(scope);
      return { ...native, wsl, onePerWorktree: true, workspaceId: binding.workspaceId };
    } catch (error) {
      const reasonCode = error?.reasonCode ?? "worktree_required";
      return { ...native, available: false, reason: error.message, reasonCode, wsl, onePerWorktree: true };
    }
  }

  async function list(scope) {
    const binding = await resolve(scope);
    return state().list(binding).filter((item) => pathKey(item.sessionCwd) === pathKey(binding.sessionCwd));
  }

  function stored(input) {
    if (typeof input?.terminalId !== "string" || !TAB_ID.test(input.terminalId)) throw new Error("Invalid terminal ID");
    const tab = state().get(input.terminalId);
    if (!tab || input.sessionId !== tab.sessionId || typeof input.cwd !== "string" || pathKey(path.resolve(input.cwd)) !== pathKey(tab.sessionCwd)) {
      throw new Error("This terminal does not belong to the selected Pi session");
    }
    return tab;
  }

  async function open(input) {
    if (disposing) throw new Error("Terminal service is closing");
    const binding = await resolve(input);
    const capabilities = await getNativeCapability();
    if (!capabilities.available) throw new Error(capabilities.reason || "Native Windows terminal isolation is unavailable");
    const prior = input.terminalId === undefined ? undefined : stored(input);
    if (prior && (prior.workspaceId !== binding.workspaceId || LIVE.has(prior.state))) throw new Error("This terminal already has a live worker or has changed checkout");
    const size = dimensions({ columns: input.columns ?? prior?.columns ?? 90, rows: input.rows ?? prior?.rows ?? 25 });
    const cwd = prior ? await realDirectory(prior.cwd) : binding.sessionCwd;
    if (!sameRoot(binding.root, cwd)) throw new Error("The saved terminal directory is outside its managed Worktree");
    if (disposing) throw new Error("Terminal service is closing");
    if (active.size >= MAX_TERMINALS || [...active.values()].some((entry) => entry.tab.workspaceId === binding.workspaceId)) {
      throw new Error("A terminal already uses this Worktree or the open terminal limit has been reached");
    }
    const tab = {
      terminalId: prior?.terminalId ?? randomUUID(), sessionId: binding.sessionId, workspaceId: binding.workspaceId,
      sessionCwd: binding.sessionCwd, cwd, title: titleFor(input.title, prior?.title), ...size, state: "starting",
    };
    const entry = {
      tab, root: binding.root, output: "", sequence: 0, truncated: false, decoder: new StringDecoder("utf8"),
      protocol: createTerminalProtocol(), scratch: undefined, locationTimer: null, stop: null,
    };
    completed.delete(tab.terminalId);
    active.set(tab.terminalId, entry);
    try {
      update(entry, {});
      entry.native = runner.openManagedTerminal({
        workspaceId: binding.workspaceId, relativeCwd: path.relative(binding.root, cwd), executable: shell, args: bootstrap(),
      }, { ...size, onOutput: (chunk) => output(entry, chunk), onControl: entry.protocol.receive, onScratch: (location) => { entry.scratch = location; } });
      entry.done = entry.native.result.then(
        (report) => { entry.protocol.finish(); return update(entry, { state: "closed", childPid: undefined, exitCode: report.exitCode }); },
        (error) => {
          entry.protocol.finish(error);
          const terminal = update(entry, { state: "failed", childPid: undefined });
          emit({ type: "error", tab: terminal, error: error.message });
          return terminal;
        },
      ).finally(() => {
        clearTimeout(entry.locationTimer);
        active.delete(tab.terminalId);
        completed.set(tab.terminalId, { terminalId: tab.terminalId, sequence: entry.sequence, output: entry.output, truncated: entry.truncated });
        if (completed.size > MAX_TERMINALS) completed.delete(completed.keys().next().value);
        try { onReleased(tab.workspaceId); } catch { /* Terminal closure remains final. */ }
      });
      entry.done.catch(() => undefined);
      const ready = await withDeadline(entry.protocol.ready, 12_000, "The isolated Windows terminal did not start");
      if (entry.tab.state !== "starting") throw new Error("The isolated Windows terminal closed while starting");
      update(entry, { state: "running", childPid: ready.childPid });
      scheduleLocation(entry);
      return entry.tab;
    } catch (error) {
      if (entry.native) await stop(entry);
      else {
        active.delete(tab.terminalId);
        if (state().get(tab.terminalId)) update(entry, { state: "failed" });
      }
      throw error;
    }
  }

  function running(input) {
    const tab = stored(input);
    const entry = active.get(tab.terminalId);
    if (!entry || tab.state !== "running") throw new Error("The selected terminal is closed");
    return entry;
  }

  async function write(input) {
    const entry = running(input);
    if (typeof input.data !== "string" || !input.data.length || Buffer.byteLength(input.data, "utf8") > MAX_INPUT) {
      throw new Error("Terminal input must contain up to 64 KiB of UTF-8 data");
    }
    await entry.protocol.request(entry.native.sendControl, "write", Buffer.from(input.data, "utf8").toString("base64"));
    return true;
  }

  async function resize(input) {
    const entry = running(input);
    const size = dimensions(input);
    if (size.columns !== entry.tab.columns || size.rows !== entry.tab.rows) {
      await entry.protocol.request(entry.native.sendControl, "resize", size.columns + " " + size.rows);
      if (entry.tab.state !== "running") throw new Error("The native terminal closed before resizing");
      update(entry, size);
    }
    return entry.tab;
  }

  function stop(entry) {
    if (entry.stop) return entry.stop;
    if (active.get(entry.tab.terminalId) !== entry) return Promise.resolve(entry.tab);
    entry.native?.cancel();
    try { update(entry, { state: "closing" }); } catch (error) { emit({ type: "error", tab: entry.tab, error: error.message }); }
    if (!entry.native) return Promise.resolve(entry.tab);
    const force = setTimeout(() => entry.native.stopSupervisor(), 4_000);
    force.unref();
    entry.stop = entry.done.finally(() => clearTimeout(force));
    return entry.stop;
  }

  async function close(input) {
    const tab = stored(input);
    const entry = active.get(tab.terminalId);
    if (entry) return stop(entry);
    if (LIVE.has(tab.state)) throw new Error("Another application instance owns this active terminal");
    return tab;
  }

  function readOutput(input) {
    const tab = stored(input);
    const entry = active.get(tab.terminalId);
    return entry ? { terminalId: tab.terminalId, sequence: entry.sequence, output: entry.output, truncated: entry.truncated } :
      completed.get(tab.terminalId) ?? { terminalId: tab.terminalId, sequence: 0, output: "", truncated: false };
  }

  function dispose() {
    return disposing ??= (async () => {
      await Promise.allSettled([...active.values()].map(stop));
      completed.clear();
      store?.close();
    })();
  }

  function usesWorktree(workspaceId) {
    return [...active.values()].some(({ tab }) => tab.workspaceId === workspaceId);
  }

  return { getCapabilities, list, open, write, resize, close, readOutput, usesWorktree, dispose };
}

module.exports = { createTerminalService };
