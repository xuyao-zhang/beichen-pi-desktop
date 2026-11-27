"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");

let worker;
let started = false;
let stopping = false;
let finished = false;
let stdoutBytes = 0;
let stderrBytes = 0;
let launchError;

function finish(result) {
  if (finished) return;
  finished = true;
  const payload = { type: "finished", result };
  if (process.connected) process.send(payload, () => { if (process.connected) process.disconnect(); });
}

function stop() {
  if (stopping || finished) return;
  stopping = true;
  if (!worker) {
    finish({ state: "cancelled", reason: "never-started" });
    return;
  }
  if (!worker.pid || worker.exitCode !== null || worker.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    const termination = spawn(taskkill, ["/F", "/T", "/PID", String(worker.pid)], { windowsHide: true, stdio: "ignore" });
    const fallback = () => { if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL"); };
    termination.once("error", fallback);
    termination.once("close", (code) => { if (code !== 0) fallback(); });
  } else {
    try {
      process.kill(-worker.pid, "SIGKILL");
    } catch {
      worker.kill("SIGKILL");
    }
  }
}

process.on("disconnect", stop);
process.on("message", (message) => {
  if (!message || finished) return;
  if (message.type === "stop") {
    stop();
    return;
  }
  if (message.type !== "start" || worker || stopping) return;
  worker = spawn(message.executable, message.args, { cwd: message.cwd, shell: false, windowsHide: true,
    detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
  worker.stdout.on("data", (chunk) => { stdoutBytes += chunk.length; });
  worker.stderr.on("data", (chunk) => { stderrBytes += chunk.length; });
  worker.once("spawn", () => {
    started = true;
    if (process.connected) process.send({ type: "started", pid: worker.pid }, () => {});
  });
  worker.once("error", (error) => { launchError = error.code; });
  worker.once("close", (exitCode, signal) => {
    const state = stopping ? "cancelled" : started && exitCode === 0 ? "completed" : "failed";
    finish({ state, exitCode, signal, stdoutBytes, stderrBytes,
      ...(launchError ? { reason: `spawn-${launchError}` } : state === "failed" ? { reason: "process-exit" } : {}) });
  });
});
