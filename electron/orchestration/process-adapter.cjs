"use strict";

const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");

// Host-approved process jobs only. UI commands and free-form user shell text
// should use an explicitly authorized sandbox adapter instead.
function createProcessTaskAdapter({ executables, execPath = process.execPath, supervisorPath = path.join(__dirname, "process-supervisor.cjs"), env = process.env }) {
  const approved = Promise.all(executables.map((file) => fs.realpath(file)));
  // Do not retain caller-owned mutable environment objects between runs.
  const workerEnv = { ...env };
  if (process.versions.electron && pathsEqual(execPath, process.execPath)) workerEnv.ELECTRON_RUN_AS_NODE = "1";

  async function validate(payload) {
    if (typeof payload?.executable !== "string" || !path.isAbsolute(payload.executable) || !Array.isArray(payload.args)
      || payload.args.length > 64 || payload.args.some((arg) => typeof arg !== "string" || arg.includes("\0") || arg.length > 12_000)) {
      throw new Error("Invalid approved process request");
    }
    const executable = await fs.realpath(payload.executable);
    if (!(await approved).some((file) => pathsEqual(file, executable))) throw new Error("Process executable is not authorized by this host");
    return { executable, args: [...payload.args] };
  }

  async function prepare(task, { signal }) {
    const request = await validate(task.payload);
    signal.throwIfAborted();
    const supervisor = fork(supervisorPath, [], { execPath, execArgv: [], env: workerEnv, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let summary;
    let report;
    let started = false;
    let settled = false;
    let stopped = false;
    let protocolError;
    const completion = new Promise((resolve, reject) => {
      supervisor.once("close", () => {
        settled = true;
        if (protocolError) reject(protocolError);
        else if (summary) resolve(summary);
        else if (stopped && !started) resolve({ state: "cancelled", reason: "never-started" });
        else reject(new Error("Process supervisor exited without a worker result"));
      });
    });
    completion.catch(() => undefined);
    function send(message) {
      if (supervisor.connected) supervisor.send(message, (error) => {
        if (error && !stopped) protocolError = error;
      });
    }
    async function stop() {
      if (!stopped && !settled) {
        stopped = true;
        send({ type: "stop" });
      }
      await completion;
    }
    supervisor.on("message", (message) => {
      if (message?.type === "finished") summary = message.result;
      if (message?.type === "started") {
        started = true;
        try { report?.({ kind: "started", workerPid: message.pid }); } catch (error) {
          protocolError = error;
          void stop().catch(() => undefined);
        }
      }
    });
    await once(supervisor, "spawn");
    return {
      pid: supervisor.pid,
      async run({ signal, report: observe }) {
        report = observe;
        const abort = () => { void stop().catch(() => undefined); };
        signal.addEventListener("abort", abort, { once: true });
        try {
          if (signal.aborted) await stop();
          else send({ type: "start", cwd: task.cwd, ...request });
          return await completion;
        } finally {
          signal.removeEventListener("abort", abort);
        }
      },
      stop,
    };
  }

  return { validate, prepare };
}

module.exports = { createProcessTaskAdapter };
