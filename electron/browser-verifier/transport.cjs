"use strict";

const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, timingSafeEqual } = require("node:crypto");

const PIPE_PREFIX = "\\\\.\\pipe\\beichen-bvr-";
const MAX_FRAME_BYTES = 32 * 1024;
const IDLE_MS = 1800;
const REQUEST_MS = 14_000;
const PROOF = /^[a-f0-9]{64}$/;
const SUFFIX = /^[a-f0-9]{32}$/;
const WORKER_SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const ERRORS = new Set([
  "invalid_action", "invalid_condition", "invalid_path", "invalid_target", "invalid_key", "invalid_viewport",
  "invalid_wait", "invalid_artifact", "unsafe_input", "action_limit", "verification_unavailable",
]);

function allowedEndpoint(value) {
  if (typeof value !== "string" || value.length > 120 || value.includes("\0")) return false;
  if (process.platform === "win32") return value.startsWith(PIPE_PREFIX) && SUFFIX.test(value.slice(PIPE_PREFIX.length));
  return path.isAbsolute(value) && /^beichen-bvr-[a-f0-9]{32}\.sock$/.test(path.basename(value));
}

function workerSession(value) { return typeof value === "string" && WORKER_SESSION.test(value); }

function oneFrame(socket, read, reject) {
  let data = Buffer.alloc(0);
  const listener = (chunk) => {
    if (data.length + chunk.length > MAX_FRAME_BYTES) {
      socket.off("data", listener);
      reject();
      return;
    }
    data = Buffer.concat([data, chunk]);
    const end = data.indexOf(10);
    if (end === -1) return;
    socket.off("data", listener);
    if (end !== data.length - 1) { reject(); return; }
    let decoded;
    try { decoded = JSON.parse(data.subarray(0, end).toString("utf8")); }
    catch { reject(); return; }
    read(decoded);
  };
  socket.on("data", listener);
}

function encode(value) {
  const wire = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(wire) > MAX_FRAME_BYTES) throw new Error("verification_unavailable");
  return wire;
}

function startWorkerEndpoint({ sessionId, cwd, invoke, onInterrupted }) {
  if (!workerSession(sessionId) || !path.isAbsolute(cwd) || typeof invoke !== "function" || typeof onInterrupted !== "function") {
    throw new Error("verification_worker_unavailable");
  }
  const suffix = randomBytes(16).toString("hex");
  const proof = randomBytes(32).toString("hex");
  const secret = Buffer.from(proof, "hex");
  const socketDirectory = process.platform === "win32" ? undefined : mkdtempSync(path.join(os.tmpdir(), "bvr-"));
  const endpoint = socketDirectory ? path.join(socketDirectory, "beichen-bvr-" + suffix + ".sock") : PIPE_PREFIX + suffix;
  if (!allowedEndpoint(endpoint)) {
    if (socketDirectory) void fs.rmdir(socketDirectory).catch(() => {});
    throw new Error("verification_worker_unavailable");
  }
  const sockets = new Set();
  let active;
  let closed = false;
  const server = net.createServer({ allowHalfOpen: false }, (socket) => {
    sockets.add(socket);
    let responded = false;
    socket.on("error", () => {});
    socket.once("timeout", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      if (active === socket) {
        active = undefined;
        if (!closed && !responded) onInterrupted();
      }
    });
    socket.setTimeout(IDLE_MS);
    oneFrame(socket, (frame) => {
      const fields = frame && typeof frame === "object" && !Array.isArray(frame) ? Object.keys(frame) : [];
      if (closed || active || fields.length !== 4 || fields.some((field) => !["v", "proof", "sessionId", "action"].includes(field)) ||
        frame.v !== 1 || frame.sessionId !== sessionId || typeof frame.proof !== "string" || !PROOF.test(frame.proof) ||
        !timingSafeEqual(secret, Buffer.from(frame.proof, "hex"))) {
        socket.end(encode({ v: 1, ok: false, error: "verification_unavailable" }));
        return;
      }
      active = socket;
      socket.setTimeout(REQUEST_MS);
      void Promise.resolve().then(() => invoke(frame.action)).then(
        (result) => ({ v: 1, ok: true, result }),
        (error) => ({ v: 1, ok: false, error: ERRORS.has(error?.message) ? error.message : "verification_unavailable" }),
      ).then((reply) => {
        if (socket.destroyed) return;
        let wire;
        try { wire = encode(reply); } catch { wire = encode({ v: 1, ok: false, error: "verification_unavailable" }); }
        responded = true;
        active = undefined;
        socket.end(wire);
      });
    }, () => socket.destroy());
  });
  server.maxConnections = 6;
  const ready = Promise.withResolvers();
  ready.promise.catch(() => {});
  function close() {
    if (closed) return;
    closed = true;
    ready.reject(new Error("verification_worker_unavailable"));
    for (const socket of sockets) socket.destroy();
    server.close(() => { if (socketDirectory) void fs.rmdir(socketDirectory).catch(() => {}); });
  }
  const fail = (error) => { ready.reject(error); close(); };
  server.on("error", fail);
  try {
    server.listen(endpoint, () => {
      void (async () => {
        if (socketDirectory) await fs.chmod(endpoint, 0o600);
        if (closed) return;
        server.unref();
        ready.resolve();
      })().catch(fail);
    });
  } catch (error) { fail(error); }
  return { close, ready: ready.promise, environment: Object.freeze({
    BEICHEN_BROWSER_VERIFIER_PIPE: endpoint, BEICHEN_BROWSER_VERIFIER_PROOF: proof,
    BEICHEN_BROWSER_VERIFIER_SESSION: sessionId, BEICHEN_BROWSER_VERIFIER_CWD: cwd,
  }) };
}

async function openWorkerEndpoint(options) {
  const endpoint = startWorkerEndpoint(options);
  await endpoint.ready;
  return endpoint;
}

function connectVerifier(environment) {
  const { BEICHEN_BROWSER_VERIFIER_PIPE: endpoint, BEICHEN_BROWSER_VERIFIER_PROOF: proof,
    BEICHEN_BROWSER_VERIFIER_SESSION: sessionId, BEICHEN_BROWSER_VERIFIER_CWD: cwd } = environment;
  if (!allowedEndpoint(endpoint) || typeof proof !== "string" || !PROOF.test(proof) || !workerSession(sessionId) ||
    typeof cwd !== "string" || !path.isAbsolute(cwd)) return undefined;

  return { sessionId, cwd, invoke(action, signal) {
    signal?.throwIfAborted();
    const wire = encode({ v: 1, proof, sessionId, action });
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: endpoint });
      const finish = (error, result) => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", cancel);
        socket.destroy();
        if (error) reject(error); else resolve(result);
      };
      const unavailable = () => finish(new Error("verification_unavailable"));
      const cancel = () => finish(signal.reason ?? new Error("verification_cancelled"));
      let done = false;
      socket.once("error", unavailable);
      socket.once("close", unavailable);
      socket.once("timeout", unavailable);
      socket.setTimeout(REQUEST_MS + 1000);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      socket.once("connect", () => socket.write(wire));
      oneFrame(socket, (reply) => {
        if (reply?.v !== 1 || typeof reply.ok !== "boolean") { unavailable(); return; }
        if (reply.ok) finish(undefined, reply.result);
        else finish(new Error(ERRORS.has(reply.error) ? reply.error : "verification_unavailable"));
      }, unavailable);
    });
  } };
}

module.exports = { startWorkerEndpoint, openWorkerEndpoint, connectVerifier };
