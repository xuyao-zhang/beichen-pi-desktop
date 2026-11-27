"use strict";

const { fail, referenceUrl, textEvidence } = require("./policy.cjs");
const { cleanLabel } = require("./evidence.cjs");

function searxRequest(configuration, input) {
  const url = new URL(configuration.endpoint);
  url.searchParams.set("q", input.query);
  url.searchParams.set("format", "json");
  if (input.language) url.searchParams.set("language", input.language);
  return url;
}

function searchEvidence(body, limit, privateHeader) {
  let document;
  try { document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
  catch { fail("invalid_response"); }
  if (!document || !Array.isArray(document.results)) fail("invalid_response");
  const seen = new Set();
  const sources = [];
  for (const row of document.results.slice(0, 250)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const url = referenceUrl(row.url, undefined, privateHeader);
    if (!url || url.length > 900 || seen.has(url)) continue;
    const title = cleanLabel(row.title, 160, privateHeader);
    if (!title) continue;
    seen.add(url);
    const configured = Array.isArray(row.engines) ? row.engines.slice(0, 12) : [row.engine];
    const engines = [...new Set(configured.filter((name) => typeof name === "string" &&
      /^[\w .-]{1,40}$/.test(name) && textEvidence(name, privateHeader) === name))].slice(0, 6);
    sources.push({ url, title, snippet: cleanLabel(row.content, 420, privateHeader), engines });
    if (sources.length > limit) break;
  }
  return { ok: true, kind: "web-search-evidence", provider: "searxng", searchedAt: new Date().toISOString(),
    sources: sources.slice(0, limit), truncated: sources.length > limit || document.results.length > 250 };
}

module.exports = { searxRequest, searchEvidence };
