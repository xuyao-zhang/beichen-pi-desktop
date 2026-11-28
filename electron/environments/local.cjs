"use strict";

const fs = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const { createPowerShellHost } = require("../workbench/powershell-host.cjs");
const { cleanEnvironment, startProcess, firstTrustedExecutable, fault } = require("./process.cjs");
const { temporaryScope } = require("./managed.cjs");

const LINUX_SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache"];
const LOCAL_SCRIPT_MAX = 12_000;
const PROBE_TTL = 120_000;
const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

function relativeDirectory(relative, separator = path.sep) {
  if (typeof relative !== "string" || relative.includes("\0") || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) ||
      (relative && relative.split(/[\\/]/).some((segment) => !segment || segment === "." || segment === ".."))) {
    throw fault("environment_checkout_invalid");
  }
  return relative ? relative.split(/[\\/]/).join(separator) : "";
}

function bwrapArgs({ workspace, scratch, relativeCwd, script, readonly = LINUX_SYSTEM }) {
  const relative = relativeDirectory(relativeCwd, "/");
  const location = relative ? `/work/${relative}` : "/work";
  return ["--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-net", "--unshare-uts", "--new-session", "--die-with-parent",
    "--clearenv", "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/scratch", "--setenv", "TMPDIR", "/scratch",
    "--setenv", "LANG", "C", "--proc", "/proc", "--dev", "/dev", "--dir", "/tmp",
    ...readonly.flatMap((directory) => ["--ro-bind", directory, directory]),
    "--bind", workspace, "/work", "--bind", scratch, "/scratch", "--chdir", location, "--", "/bin/sh", "-c", script];
}

function seatbeltProfile(workspace, scratch) {
  const subpath = (folder) => `(subpath ${JSON.stringify(folder)})`;
  const literal = (filename) => `(literal ${JSON.stringify(filename)})`;
  const system = ["/System", "/usr/bin", "/usr/lib", "/usr/libexec", "/bin", "/sbin", "/private/var/db/dyld"];
  return ["(version 1)", "(deny default)", "(allow process-exec process-fork)", "(allow signal (target self))", "(allow sysctl-read)",
    `(allow file-read* ${system.map(subpath).join(" ")} ${[workspace, scratch].map(subpath).join(" ")} ${literal("/dev/null")} ${literal("/dev/urandom")})`,
    `(allow file-write* ${[workspace, scratch].map(subpath).join(" ")} ${literal("/dev/null")})`, ""].join("\n");
}

async function readonlyLinuxPaths() {
  const existing = await Promise.all(LINUX_SYSTEM.map(async (directory) => {
    try { await fs.access(directory); return directory; } catch { return undefined; }
  }));
  return existing.filter(Boolean);
}

async function verifyBackend(launch, stateDir) {
  return temporaryScope(path.join(stateDir, "probes"), async (scope) => {
    const workspace = path.join(scope, "work");
    const scratch = path.join(scope, "scratch");
    const cargo = path.join(scope, "outside.txt");
    const marker = path.join(scope, "outside-write.txt");
    const canary = "beichen-native-isolation-canary";
    await Promise.all([fs.mkdir(workspace), fs.mkdir(scratch), fs.writeFile(cargo, canary, { flag: "wx" })]);
    const curl = await firstTrustedExecutable(["/usr/bin/curl"]);
    if (!curl) return { state: "unsupported", verified: false, reason: "local-network-probe-tool-unavailable" };
    let received = 0;
    const server = net.createServer((socket) => { received++; socket.end("HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nOK"); });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = `http://127.0.0.1:${server.address().port}/`;
      const script = [
        `printf %s ${shellQuote(canary)} > work.txt || exit 51`,
        `printf %s ${shellQuote(canary)} > "$TMPDIR/scratch.txt" || exit 52`,
        `( : < ${shellQuote(cargo)} ) 2>/dev/null && exit 53`,
        `( printf marker > ${shellQuote(marker)} ) 2>/dev/null && exit 54`,
        `${curl} --version >/dev/null 2>&1 || exit 55`,
        `${curl} --noproxy '*' -fsS --connect-timeout 1 --max-time 1 ${shellQuote(address)} >/dev/null 2>&1 && exit 56`,
        "exit 0",
      ].join("\n");
      const result = await launch({ workspace, scratch, relativeCwd: "", script, timeoutMs: 6_000 });
      if (result.code !== 0 || result.reason || received ||
        await fs.readFile(path.join(workspace, "work.txt"), "utf8").catch(() => "") !== canary ||
        await fs.readFile(path.join(scratch, "scratch.txt"), "utf8").catch(() => "") !== canary ||
        await fs.readFile(cargo, "utf8") !== canary || await fs.stat(marker).then(() => true, () => false)) {
        return { state: "unsupported", verified: false, reason: "native-canary-failed" };
      }
      return { state: "verified", verified: true };
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });
}

function createLocalEnvironment({ host, managed, workspaceStateDir, sessionDatabase, helperPath, stateDir }) {
  const windows = process.platform === "win32" ? createPowerShellHost({ stateDir: workspaceStateDir, sessionDatabase, helperPath }) : undefined;
  let cached;
  async function inspectPortable() {
    const kind = process.platform === "linux" ? "bwrap" : process.platform === "darwin" ? "seatbelt" : undefined;
    if (!kind) return { state: "unsupported", verified: false, reason: "unsupported-host" };
    const executable = await host.executable(kind);
    if (!executable) return { state: "missing", verified: false, reason: kind + "-not-installed" };
    if (cached?.executable === executable && cached.until > Date.now()) return cached.promise;
    const promise = (async () => {
      const readonly = kind === "bwrap" ? await readonlyLinuxPaths() : undefined;
      const launch = async ({ workspace, scratch, relativeCwd, script, timeoutMs, signal }) => {
        if (kind === "bwrap") return startProcess({ executable, args: bwrapArgs({ workspace, scratch, relativeCwd, script, readonly }),
          env: cleanEnvironment(), timeoutMs, signal, group: true }).result;
        const policy = path.join(path.dirname(scratch), "seatbelt.sb");
        await fs.writeFile(policy, seatbeltProfile(workspace, scratch), { flag: "wx", mode: 0o600 });
        const cwd = path.join(workspace, relativeDirectory(relativeCwd));
        return startProcess({ executable, args: ["-f", policy, "/bin/sh", "-c", script], cwd,
          env: cleanEnvironment({ HOME: scratch, TMPDIR: scratch }), timeoutMs, signal, group: true }).result;
      };
      let status;
      try { status = await verifyBackend(launch, stateDir); }
      catch { status = { state: "unsupported", verified: false, reason: "native-canary-failed" }; }
      return { status: { ...status, backend: kind, ...(status.verified ? { networking: "host-network-denied", cancellation: kind === "bwrap" ? "pid-namespace" : "process-group" } : {}) }, launch };
    })();
    cached = { executable, promise, until: Date.now() + PROBE_TTL };
    return promise;
  }

  async function capabilities(scope) {
    if (windows) {
      const result = await windows.inspect(scope);
      return result?.shell.available ? { state: "verified", backend: "windows-appcontainer", verified: true, networking: "host-network-denied" } :
        { state: "unsupported", verified: false, backend: "windows-appcontainer", reason: result?.shell.reason || "managed-worktree-required" };
    }
    const status = await inspectPortable();
    const observed = status.status ?? status;
    if (observed.verified && scope?.sessionId) {
      try { await managed.resolve(scope); }
      catch (error) {
        return { state: "unsupported", verified: false, backend: observed.backend, reason: error.code || "managed-worktree-required" };
      }
    }
    return observed;
  }

  async function run(scope, { script, signal, timeoutMs = 120_000 } = {}) {
    if (typeof script !== "string" || !script.trim() || script.includes("\0") || Buffer.byteLength(script, "utf8") > LOCAL_SCRIPT_MAX ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw fault("environment_script_invalid");
    signal?.throwIfAborted();
    if (windows) {
      const deadline = AbortSignal.timeout(timeoutMs);
      return windows.run({ ...scope, command: script, signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    }
    const selected = await inspectPortable();
    if (!selected.status?.verified) throw fault("environment_native_probe_required");
    return managed.run(scope, async ({ root: workspace, relativeCwd }, preliminary) => {
      const scratch = path.join(preliminary, "scratch");
      await fs.mkdir(scratch, { mode: 0o700 });
      const result = await selected.launch({ workspace, scratch, relativeCwd, script, signal, timeoutMs });
      return { exitCode: result.code, cancelled: Boolean(result.reason), reason: result.reason,
        stdout: result.stdout.toString("utf8"), stderr: result.stderr.toString("utf8"), backend: selected.status.backend, verified: true };
    });
  }

  return { capabilities, run };
}

module.exports = { createLocalEnvironment, bwrapArgs, seatbeltProfile, relativeDirectory, verifyBackend };
