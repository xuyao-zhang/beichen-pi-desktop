"use strict";

const http = require("node:http");
const https = require("node:https");
const { lookup } = require("node:dns/promises");
const { isIP } = require("node:net");
const { WebIssue, fail, LOOPBACK, REDIRECTABLE, hostname, isPublicAddress, readRedirect } = require("./policy.cjs");

const REDIRECTS = 3;
const HEADER_BYTES = 16 * 1024;

function interrupt(signal) {
  if (signal?.aborted) {
    if (signal.reason instanceof WebIssue) throw signal.reason;
    fail("cancelled");
  }
}

function withAbort(operation, signal) {
  interrupt(signal);
  if (!signal) return Promise.resolve(operation);
  let abort;
  return Promise.race([operation, new Promise((_, reject) => {
    abort = () => reject(signal.reason instanceof WebIssue ? signal.reason : new WebIssue("cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  })]).finally(() => signal.removeEventListener("abort", abort));
}

async function pinnedAddress(url, grant, signal, resolve = lookup) {
  interrupt(signal);
  const host = hostname(url);
  const literal = isIP(host);
  if (literal) {
    const allowed = isPublicAddress(host) || (grant.loopback && LOOPBACK.has(host));
    if (!allowed) fail("address_denied");
    return { address: host, family: literal };
  }
  let records;
  try { records = await withAbort(resolve(host, { all: true, order: "verbatim" }), signal); }
  catch (error) { if (error instanceof WebIssue) throw error; fail("dns_failed"); }
  interrupt(signal);
  if (!Array.isArray(records) || !records.length || records.length > 24) fail("dns_failed");
  if (records.some((record) => !record || ![4, 6].includes(record.family) || record.family !== isIP(record.address) ||
      !isPublicAddress(record.address))) fail("address_denied");
  return { address: records[0].address, family: records[0].family };
}

function get(url, pin, { signal, authorization, accepts, maximum }) {
  interrupt(signal);
  const secure = url.protocol === "https:";
  const network = secure ? https : http;
  const agent = new network.Agent({ keepAlive: false, maxSockets: 1, maxTotalSockets: 1, proxyEnv: {} });
  return new Promise((resolve, reject) => {
    const host = hostname(url);
    const headers = {
      "User-Agent": "Beichen-WebTools/1",
      Accept: accepts.join(", "),
      "Accept-Encoding": "identity",
      ...(authorization ? { Authorization: authorization } : {}),
    };
    const port = url.port ? Number(url.port) : undefined;
    const request = network.request({
      protocol: url.protocol, hostname: host, port, path: url.pathname + url.search,
      family: pin.family, method: "GET", agent, autoSelectFamily: false, maxHeaderSize: HEADER_BYTES, signal,
      ...(secure ? { rejectUnauthorized: true } : {}),
      ...(secure && !isIP(host) ? { servername: host } : {}),
      lookup(asked, options, callback) {
        if (asked !== host || signal?.aborted) {
          callback(new WebIssue(signal?.aborted ? "cancelled" : "address_denied"));
          return;
        }
        if (options?.all) callback(null, [pin]);
        else callback(null, pin.address, pin.family);
      },
      headers,
    }, async (response) => {
      const status = response.statusCode;
      try {
        interrupt(signal);
        if (REDIRECTABLE.has(status)) {
          response.destroy();
          resolve({ status, location: response.headers.location });
          return;
        }
        if (typeof status !== "number" || status < 200 || status >= 300) fail("http_status", status);
        const encoding = response.headers["content-encoding"];
        if (encoding && encoding.toLowerCase().trim() !== "identity") fail("content_encoding");
        const contentType = response.headers["content-type"];
        if (typeof contentType !== "string" || contentType.length > 180) fail("content_type");
        const media = contentType.split(";", 1)[0].toLowerCase().trim();
        if (!accepts.includes(media)) fail("content_type");
        const declared = response.headers["content-length"];
        if (declared && (!/^\d{1,12}$/.test(declared) || Number(declared) > maximum)) fail("content_too_large");
        const pieces = [];
        let bytes = 0;
        for await (const chunk of response) {
          interrupt(signal);
          bytes += chunk.length;
          if (bytes > maximum) fail("content_too_large");
          pieces.push(chunk);
        }
        if (!response.complete) fail("network_failed");
        resolve({ status, media, contentType, body: Buffer.concat(pieces, bytes) });
      } catch (error) {
        response.destroy();
        reject(error instanceof WebIssue ? error : signal?.aborted ? signal.reason : new WebIssue("network_failed"));
      }
    });
    request.once("error", (error) => reject(error instanceof WebIssue ? error :
      signal?.aborted ? signal.reason : new WebIssue("network_failed")));
    request.end();
  }).finally(() => agent.destroy());
}

async function retrieve(url, { grant, authorization, accepts, maximum, allowRedirect, signal, resolve, verify }) {
  let redirects = 0;
  for (;;) {
    interrupt(signal);
    await verify();
    const pin = await pinnedAddress(url, grant, signal, resolve);
    await verify();
    const result = await get(url, pin, { signal, authorization, accepts, maximum });
    interrupt(signal);
    await verify();
    if (!REDIRECTABLE.has(result.status)) return { ...result, url, redirects };
    if (!allowRedirect || authorization || redirects >= REDIRECTS) fail("redirect_denied");
    url = readRedirect(result.location, url, grant);
    redirects++;
  }
}

module.exports = { retrieve, pinnedAddress, withAbort };
