"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathsEqual } = require("../runtime-utils.cjs");

function fault(code) { return Object.assign(new Error(code), { code }); }

function cleanEnvironment(extra = {}) {
  const env = { LANG: "C", LC_ALL: "C", HOME: os.tmpdir(), PATH: "/usr/bin:/bin" };
  if (process.platform === "win32") {
    const system = process.env.SystemRoot || "C:\\Windows";
    Object.assign(env, { SystemRoot: system, WINDIR: system, PATH: path.join(system, "System32"), TEMP: os.tmpdir(), TMP: os.tmpdir(),
      ProgramData: process.env.ProgramData || "C:\\ProgramData" });
  }
  return { ...env, ...extra };
}

async function firstTrustedExecutable(candidates) {
  for (const file of candidates.filter(Boolean)) {
    if (!path.isAbsolute(file)) continue;
    try {
      const actual = await fs.realpath(file);
      const info = await fs.lstat(file);
      if (pathsEqual(actual, file) && info.isFile() && !info.isSymbolicLink() &&
        (process.platform === "win32" || (info.mode & 0o022) === 0)) return actual;
    } catch { /* A missing or redirected installation is not a live adapter. */ }
  }
  return undefined;
}

function windowsOutput(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
  const sample = buffer.subarray(0, 48);
  if (sample.length >= 8 && sample.length % 2 === 0 && sample.filter((byte, index) => index % 2 && byte === 0).length > sample.length / 3) {
    return buffer.toString("utf16le");
  }
  return buffer.toString("utf8");
}

function startProcess({ executable, args = [], cwd, env = cleanEnvironment(), input, signal, group = false, gracefulPipe = false,
  timeoutMs = 5_000, limit = 256 * 1024 }) {
  if (!path.isAbsolute(executable ?? "") || !Array.isArray(args) || args.some((value) => typeof value !== "string" || value.includes("\0")) ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30 * 60_000) throw fault("environment_process_invalid");
  signal?.throwIfAborted();
  const ownGroup = group && process.platform !== "win32";
  const child = spawn(executable, args, { cwd, env, windowsHide: true, detached: ownGroup, stdio: ["pipe", "pipe", "pipe"] });
  const streams = { stdout: [], stderr: [] };
  let length = 0;
  let reason;
  let finished = false;
  let launchError = false;
  let deadline;
  let escalate;

  function kill(kind) {
    if (!child.pid || finished) return;
    if (ownGroup) {
      try { process.kill(-child.pid, kind); return; } catch (error) { if (error.code === "ESRCH") return; }
    }
    child.kill(kind);
  }

  function stop(cause = "cancelled") {
    if (finished || reason) return;
    reason = cause;
    if (gracefulPipe) child.stdin.end("cancel\n");
    else kill("SIGTERM");
    escalate = setTimeout(() => kill("SIGKILL"), gracefulPipe ? 1_500 : 300);
    escalate.unref();
  }

  const abort = () => stop();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) stop();
  deadline = setTimeout(() => stop("timeout"), timeoutMs);
  deadline.unref();
  for (const [name, chunks] of Object.entries(streams)) {
    child[name].on("data", (buffer) => {
      if (length + buffer.length > limit) { stop("output-limit"); return; }
      chunks.push(buffer);
      length += buffer.length;
    });
  }
  child.on("error", () => { launchError = true; });
  child.stdin.on("error", () => undefined);
  if (!gracefulPipe) child.stdin.end(input);
  else if (input !== undefined) child.stdin.write(input);
  const result = new Promise((resolve) => child.once("close", (code) => {
    finished = true;
    clearTimeout(escalate);
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
    resolve({ code, reason: launchError ? "launch-failed" : reason, stdout: Buffer.concat(streams.stdout), stderr: Buffer.concat(streams.stderr) });
  }));
  return Object.freeze({ pid: child.pid, stop, result });
}

module.exports = { fault, cleanEnvironment, firstTrustedExecutable, windowsOutput, startProcess };
