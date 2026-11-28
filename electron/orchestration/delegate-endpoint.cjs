"use strict";

// Private endpoint through which a main-session Pi process asks the trusted
// desktop host to run a delegated sub-task. Each Pi backend gets its own pipe
// and proof (the same pattern as the outside-file broker). Every request is
// bound again to the backend's actual Pi session and folder before it runs,
// and closing the connection (tool abort, Stop or process exit) cancels it.

const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, timingSafeEqual } = require("node:crypto");

const PIPE_ROOT = "\\\\.\\pipe\\beichen-";
const PIPE_PREFIX = PIPE_ROOT + "delegate-";
const PROOF = /^[a-f0-9]{64}$/;
const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_REPLY_BYTES = 64 * 1024;
const HANDSHAKE_MS = 3_000;
const REQUEST_MS = 30 * 60_000;
const MAX_ACTIVE = 3;
const NAMES = /^[a-z][a-z-]{2,30}$/;
const PREFIXES = /^[a-z][a-z_]{2,30}$/;

function readFrame(socket, onFrame, onInvalid) {
  let data = Buffer.alloc(0);
  const listener = (chunk) => {
    if (data.length + chunk.length > MAX_FRAME_BYTES) { socket.off("data", listener); onInvalid(); return; }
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

function encode(value, prefix) {
  const wire = JSON.stringify(value) + "\n";
  return Buffer.byteLength(wire) > MAX_REPLY_BYTES ? JSON.stringify({ v: 1, ok: false, error: prefix + "_result_limit" }) + "\n" : wire;
}

/**
 * authorize({ sessionId, cwd }) returns the trusted actor for the backend's
 * current native scope or throws; run(actor, request, { signal }) performs the
 * delegation and resolves its bounded result.
 */
function startDelegateEndpoint({ authorize, run }) {
  return startToolEndpoint({ name: "delegate", issuePrefix: "delegation", authorize, run });
}

// r3-missions: the same private pipe for any host-run main-session tool
// (delegate_task, browser_check): pipe "beichen-<name>-<hex>", issues "<prefix>_*".
function startToolEndpoint({ name, issuePrefix, authorize, run, maxActive = MAX_ACTIVE, requestMs = REQUEST_MS }) {
  if (typeof authorize !== "function" || typeof run !== "function" || !NAMES.test(name ?? "") || !PREFIXES.test(issuePrefix ?? "") ||
    !Number.isSafeInteger(maxActive) || maxActive < 1 || maxActive > 8) throw new Error("delegation_authority_required");
  const ISSUES = new RegExp("^" + issuePrefix + "_[a-z_]{1,56}$");
  const code = (suffix) => issuePrefix + "_" + suffix;
  const suffix = randomBytes(16).toString("hex");
  const proof = randomBytes(32).toString("hex");
  const secret = Buffer.from(proof, "hex");
  const socketDirectory = process.platform === "win32" ? undefined : mkdtempSync(path.join(os.tmpdir(), "bdg-"));
  const endpoint = socketDirectory ? path.join(socketDirectory, `beichen-${name}-${suffix}.sock`) : PIPE_ROOT + name + "-" + suffix;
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
      if (!settled) controller.abort(Object.assign(new Error(code("cancelled")), { code: code("cancelled") }));
    });
    const reply = (value) => {
      settled = true;
      if (!socket.destroyed) socket.end(encode({ v: 1, ...value }, issuePrefix));
    };
    readFrame(socket, (frame) => {
      const keys = frame && typeof frame === "object" && !Array.isArray(frame) ? Object.keys(frame) : [];
      if (closed || keys.length !== 5 || !["v", "proof", "sessionId", "cwd", "request"].every((key) => keys.includes(key)) || frame.v !== 1 ||
        typeof frame.proof !== "string" || !PROOF.test(frame.proof) || !timingSafeEqual(secret, Buffer.from(frame.proof, "hex")) ||
        typeof frame.sessionId !== "string" || !SESSION.test(frame.sessionId) || typeof frame.cwd !== "string" ||
        !path.isAbsolute(frame.cwd) || frame.cwd.length > 4096) {
        reply({ ok: false, error: code("scope_unavailable") });
        return;
      }
      if (controllers.size >= maxActive) { reply({ ok: false, error: code("limit") }); return; }
      controllers.add(controller);
      socket.setTimeout(requestMs);
      void (async () => {
        const actor = await authorize({ sessionId: frame.sessionId, cwd: frame.cwd });
        controller.signal.throwIfAborted();
        return run(actor, frame.request, { signal: controller.signal });
      })().then((result) => reply({ ok: true, result }), (error) => reply({ ok: false,
        error: ISSUES.test(error?.code ?? "") ? error.code : ISSUES.test(error?.message ?? "") ? error.message
          : controller.signal.aborted ? code("cancelled") : code("unavailable") }));
    }, () => socket.destroy());
  });
  server.maxConnections = maxActive + 2;
  const ready = Promise.withResolvers();
  ready.promise.catch(() => {});

  function cancelAll() {
    for (const controller of controllers) controller.abort(Object.assign(new Error(code("cancelled")), { code: code("cancelled") }));
  }

  function close() {
    if (closed) return;
    closed = true;
    ready.reject(new Error(code("unavailable")));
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
    environment: Object.freeze({ [envName(name) + "_PIPE"]: endpoint, [envName(name) + "_PROOF"]: proof }),
  });
}

const envName = (name) => "BEICHEN_" + name.replaceAll("-", "_").toUpperCase();

module.exports = { startDelegateEndpoint, startToolEndpoint, DELEGATE_PIPE_PREFIX: PIPE_PREFIX, PIPE_ROOT };
