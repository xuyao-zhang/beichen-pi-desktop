"use strict";

const net = require("node:net");
const path = require("node:path");
const { problem, normalizedScope, REQ_LIMIT, RES_LIMIT, TOKEN } = require("./contract.cjs");

function isEndpoint(value) {
  if (typeof value !== "string" || value.length > 256 || value.includes("\0")) return false;
  if (process.platform === "win32") return /^\\\\\.\\pipe\\beichen-operator-[a-f0-9]{32}$/.test(value);
  return path.isAbsolute(value) && /^beichen-operator-[a-f0-9]{32}\.sock$/.test(path.basename(value));
}

function createOperatorClient({ endpoint, auth }) {
  if (!isEndpoint(endpoint) || typeof auth !== "string" || !TOKEN.test(auth)) throw problem("operator_unavailable");

  function request(action, scope, input, signal, timeoutMs = 8_000) {
    const { sessionId, cwd } = normalizedScope(scope);
    const encoded = JSON.stringify({ auth, action, scope: { sessionId, cwd }, input }) + "\n";
    if (Buffer.byteLength(encoded) > REQ_LIMIT) return Promise.reject(problem("operator_request_limit"));
    if (signal?.aborted) return Promise.reject(problem("operator_request_aborted"));
    return new Promise((resolve, reject) => {
      const connection = net.createConnection(endpoint);
      const buffer = Buffer.allocUnsafe(RES_LIMIT + 1);
      let length = 0;
      let done = false;
      const abort = () => complete(problem("operator_request_aborted"));
      const timer = setTimeout(() => complete(problem("operator_transport_timeout")), Math.min(610_000, timeoutMs));
      timer.unref();
      function complete(error, data) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        connection.destroy();
        if (error) reject(error); else resolve(data);
      }
      signal?.addEventListener("abort", abort, { once: true });
      connection.once("connect", () => { if (!done) connection.write(encoded); });
      connection.once("error", () => complete(problem("operator_unavailable")));
      connection.once("close", () => complete(problem("operator_request_closed")));
      connection.on("data", (chunk) => {
        if (length + chunk.length > RES_LIMIT) return complete(problem("operator_response_limit"));
        chunk.copy(buffer, length);
        length += chunk.length;
        const end = chunk.indexOf(10);
        if (end < 0) return;
        if (end !== chunk.length - 1) return complete(problem("operator_response_invalid"));
        try {
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length - 1)));
          if (value?.ok === true && value.data && typeof value.data === "object") complete(null, value.data);
          else complete(problem(/^operator_[a-z_]{1,45}$/.test(value?.code ?? "") ? value.code : "operator_response_invalid"));
        } catch { complete(problem("operator_response_invalid")); }
      });
    });
  }
  return Object.freeze({ request });
}

module.exports = { createOperatorClient };
