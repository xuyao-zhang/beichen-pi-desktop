"use strict";

const http = require("node:http");
const crypto = require("node:crypto");

const MAX_BODY = 65_536;
const MAX_REQUESTS = 8;
const ROUTE = /^\/v1\/automations\/([a-f0-9-]{36})$/;
const AUTHORIZATION = /^Bearer ([A-Za-z0-9_-]{43})$/;
const EVENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const ERROR_STATUS = new Map([
  ["webhook_unauthorized", 401], ["invalid_automation_id", 404], ["invalid_webhook_event", 400],
  ["webhook_event_conflict", 409], ["automation_queue_full", 429], ["webhook_body_limit", 413], ["webhook_timeout", 408],
]);

function send(res, status, value) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", Connection: "close",
  });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const digest = crypto.createHash("sha256");
    let bytes = 0;
    const timeout = setTimeout(() => fail("webhook_timeout"), 4000);
    function cleanup() {
      clearTimeout(timeout);
      req.removeListener("data", data);
      req.removeListener("end", finished);
      req.removeListener("aborted", gone);
      req.removeListener("error", gone);
    }
    function fail(issue) {
      req.pause();
      cleanup();
      reject(new Error(issue));
    }
    function gone() { fail("webhook_timeout"); }
    function data(chunk) {
      bytes += chunk.length;
      if (bytes > MAX_BODY) return fail("webhook_body_limit");
      digest.update(chunk);
    }
    function finished() {
      cleanup();
      resolve({ digest: digest.digest("hex"), bytes });
    }
    req.on("data", data);
    req.once("end", finished);
    req.once("aborted", gone);
    req.once("error", gone);
  });
}

async function startAutomationWebhook({ store, onReceipt = () => {}, clock = Date.now, port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("invalid_webhook_port");
  let inFlight = 0;
  const server = http.createServer({
    maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 6000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    req.on("error", () => {});
    // The receiver is a loopback API for local integrations, with no browser
    // CORS surface. An arbitrary DNS name mapped to loopback cannot use it.
    const host = req.headers.host;
    const listenerPort = server.address()?.port;
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.origin !== undefined ||
      (host !== "127.0.0.1:" + listenerPort && host !== "localhost:" + listenerPort)) {
      return send(res, 403, { issue: "webhook_origin_forbidden" });
    }
    const id = ROUTE.exec(req.url)?.[1];
    if (req.method !== "POST" || !id) return send(res, 404, { issue: "webhook_not_found" });
    const token = AUTHORIZATION.exec(req.headers.authorization)?.[1];
    const eventId = req.headers["idempotency-key"];
    if (!token) return send(res, 401, { issue: "webhook_unauthorized" });
    if (typeof eventId !== "string" || !EVENT_ID.test(eventId)) return send(res, 400, { issue: "invalid_webhook_event" });
    if (inFlight >= MAX_REQUESTS) return send(res, 429, { issue: "webhook_busy" });
    const advertised = req.headers["content-length"];
    if (advertised !== undefined && Number(advertised) > MAX_BODY) return send(res, 413, { issue: "webhook_body_limit" });
    inFlight++;
    try {
      store.authenticateWebhook(id, token);
      const payload = await readBody(req);
      const result = store.acceptWebhook({ id, token, eventId, ...payload }, clock());
      send(res, result.duplicate ? 200 : 202, { receiptId: result.receipt.id, duplicate: result.duplicate });
      if (!result.duplicate) onReceipt(result.receipt);
    } catch (error) {
      const status = ERROR_STATUS.get(error?.message);
      send(res, status ?? 500, { issue: status ? error.message : "webhook_unavailable" });
    } finally {
      inFlight--;
    }
  });
  server.maxRequestsPerSocket = 1;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  server.unref();
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    origin,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

module.exports = { startAutomationWebhook };
