"use strict";

// Host endpoint that lets the Pi tool process ask the trusted desktop broker
// for one outside-Worktree file action. Each Pi backend receives a private
// pipe and proof. Every request is bound again to the current native session
// and directory before it reaches the approval service, and closing the
// connection (Stop, tool abort or process exit) cancels the pending request.

const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, timingSafeEqual } = require("node:crypto");

const PIPE_PREFIX = "\\\\.\\pipe\\beichen-outside-";
const SUFFIX = /^[a-f0-9]{32}$/;
const PROOF = /^[a-f0-9]{64}$/;
const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
// 256 KiB of file bytes in base64 plus request metadata.
const MAX_FRAME_BYTES = 400 * 1024;
const HANDSHAKE_MS = 3_000;
// The approval card expires after two minutes. Keep the connection a little longer.
const REQUEST_MS = 150_000;
const MAX_ACTIVE = 4;
const ISSUES = /^escalation_[a-z_]{1,56}$/;

function allowedEndpoint(value) {
  if (typeof value !== "string" || value.length > 160 || value.includes("\0")) return false;
  if (process.platform === "win32") return value.startsWith(PIPE_PREFIX) && SUFFIX.test(value.slice(PIPE_PREFIX.length));
  return path.isAbsolute(value) && /^beichen-outside-[a-f0-9]{32}\.sock$/.test(path.basename(value));
}

function readFrame(socket, limit, onFrame, onInvalid) {
  let data = Buffer.alloc(0);
  const listener = (chunk) => {
    if (data.length + chunk.length > limit) { socket.off("data", listener); onInvalid(); return; }
    data = Buffer.concat([data, chunk]);
    const end = data.indexOf(10);
    if (end === -1) return;
    socket.off("data", listener);
    if (end !== data.length - 1) { onInvalid(); return; }
    let value;
    try { value = JSON.parse(data.subarray(0, end).toString("utf8")); } catch { onInvalid(); return; }
    onFrame(value);
  };
  socket.on("data", listener);
}

function encode(value) {
  const wire = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(wire) > MAX_FRAME_BYTES) return JSON.stringify({ v: 1, ok: false, error: "escalation_result_limit" }) + "\n";
  return wire;
}

function exact(value, keys) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}

/**
 * Starts one private endpoint for a Pi backend.
 *
 * `authorize({ sessionId, cwd })` must return the current trusted actor for the
 * native scope or throw. `propose(actor, request, { signal })` is the approval
 * service entry point and resolves `{ result }` with the private receipt promise.
 */
function startOutsideFileEndpoint({ authorize, propose }) {
  if (typeof authorize !== "function" || typeof propose !== "function") throw new Error("escalation_authority_required");
  const suffix = randomBytes(16).toString("hex");
  const proof = randomBytes(32).toString("hex");
  const secret = Buffer.from(proof, "hex");
  const socketDirectory = process.platform === "win32" ? undefined : mkdtempSync(path.join(os.tmpdir(), "bof-"));
  const endpoint = socketDirectory ? path.join(socketDirectory, `beichen-outside-${suffix}.sock`) : PIPE_PREFIX + suffix;
  const sockets = new Set();
  const controllers = new Set();
  let closed = false;

  const server = net.createServer({ allowHalfOpen: false }, (socket) => {
    sockets.add(socket);
    const controller = new AbortController();
    let settled = false;
    socket.on("error", () => {});
    socket.setTimeout(HANDSHAKE_MS);
    socket.once("timeout", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      controllers.delete(controller);
      if (!settled) controller.abort(Object.assign(new Error("escalation_cancelled"), { code: "escalation_cancelled" }));
    });
    const reply = (value) => {
      settled = true;
      if (!socket.destroyed) socket.end(encode({ v: 1, ...value }));
    };
    readFrame(socket, MAX_FRAME_BYTES, (frame) => {
      if (closed || !exact(frame, ["v", "proof", "sessionId", "cwd", "request"]) || frame.v !== 1 ||
        typeof frame.proof !== "string" || !PROOF.test(frame.proof) || !timingSafeEqual(secret, Buffer.from(frame.proof, "hex")) ||
        typeof frame.sessionId !== "string" || !SESSION.test(frame.sessionId) || typeof frame.cwd !== "string" ||
        !path.isAbsolute(frame.cwd) || frame.cwd.length > 4096) {
        reply({ ok: false, error: "escalation_scope_unavailable" });
        return;
      }
      if (controllers.size >= MAX_ACTIVE) { reply({ ok: false, error: "escalation_queue_full" }); return; }
      controllers.add(controller);
      socket.setTimeout(REQUEST_MS);
      void (async () => {
        const actor = await authorize({ sessionId: frame.sessionId, cwd: frame.cwd }, { signal: controller.signal });
        controller.signal.throwIfAborted();
        const { request, result } = await propose(actor, frame.request, { signal: controller.signal });
        const outcome = await result;
        return { request: { id: request.id, action: request.action, file: request.file }, outcome };
      })().then(({ request, outcome }) => {
        const { state, sha, reason, authorization, data } = outcome ?? {};
        reply({ ok: true, result: { id: request.id, action: request.action, file: request.file, state,
          ...(typeof sha === "string" ? { sha } : {}), ...(typeof reason === "string" ? { reason } : {}),
          ...(typeof authorization === "string" ? { authorization } : {}), ...(typeof data === "string" ? { data } : {}) } });
      }, (error) => reply({ ok: false, error: ISSUES.test(error?.code ?? "") ? error.code :
        ISSUES.test(error?.message ?? "") ? error.message : controller.signal.aborted ? "escalation_cancelled" : "escalation_unavailable" }));
    }, () => socket.destroy());
  });
  server.maxConnections = MAX_ACTIVE + 2;
  const ready = Promise.withResolvers();
  ready.promise.catch(() => {});

  function cancelAll() {
    for (const controller of controllers) controller.abort(Object.assign(new Error("escalation_cancelled"), { code: "escalation_cancelled" }));
  }

  function close() {
    if (closed) return;
    closed = true;
    ready.reject(new Error("escalation_unavailable"));
    cancelAll();
    for (const socket of sockets) socket.destroy();
    server.close(() => { if (socketDirectory) void fs.rm(socketDirectory, { recursive: true, force: true }).catch(() => {}); });
  }

  server.on("error", (error) => { ready.reject(error); close(); });
  try {
    server.listen(endpoint, () => {
      void (async () => {
        if (socketDirectory) await fs.chmod(endpoint, 0o600);
        if (closed) return;
        server.unref();
        ready.resolve();
      })().catch((error) => { ready.reject(error); close(); });
    });
  } catch (error) { ready.reject(error); close(); }

  return Object.freeze({
    ready: ready.promise,
    cancelCurrent: cancelAll,
    close,
    environment: Object.freeze({ BEICHEN_OUTSIDE_FILE_PIPE: endpoint, BEICHEN_OUTSIDE_FILE_PROOF: proof }),
  });
}

module.exports = { startOutsideFileEndpoint, allowedOutsideEndpoint: allowedEndpoint, OUTSIDE_FILE_FRAME_BYTES: MAX_FRAME_BYTES };
