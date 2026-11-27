"use strict";

const { parse, parseFragment } = require("parse5");
const { fail, textEvidence, sourceUrl, referenceUrl, MAX_TEXT_BYTES } = require("./policy.cjs");

const SKIP = new Set(["script", "style", "template", "noscript", "iframe", "frame", "object", "embed",
  "svg", "input", "textarea", "select", "button", "canvas", "audio", "video", "head"]);
const CHROME = new Set(["nav", "footer", "aside"]);
const BLOCKS = /^(?:h[1-6]|p|blockquote|div|address|section|article|main|header|li|ul|ol|pre|table|tr|figure|figcaption|dl|dt|dd|br|hr)$/;
const MAX_SCAN = 16_000;
const MAX_WIRE_BYTES = 28 * 1024;
const CHARSETS = new Set(["utf-8", "utf8", "utf-16le", "utf-16be", "windows-1252", "iso-8859-1", "latin1", "gb18030", "gbk",
  "big5", "shift_jis", "euc-jp", "euc-kr"]);

function field(node, name) { return node.attrs?.find((item) => item.name === name)?.value; }

function skipped(node, includeChrome) {
  return SKIP.has(node.tagName) || (!includeChrome && CHROME.has(node.tagName)) || field(node, "hidden") !== undefined ||
    field(node, "inert") !== undefined || field(node, "data-beichen-private") !== undefined || field(node, "aria-hidden") === "true" ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(field(node, "style") ?? "");
}

function first(root, test, skip) {
  const stack = [root];
  let visited = 0;
  while (stack.length && ++visited < MAX_SCAN) {
    const node = stack.pop();
    if (skip?.(node)) continue;
    if (test(node)) return node;
    const children = node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
}

function collect(root, limit, visitLink, includeChrome = false) {
  const stack = [{ node: root, before: true, pre: false }];
  let scanned = 0;
  let raw = "";
  while (stack.length && ++scanned <= MAX_SCAN && raw.length < limit) {
    const { node, before, pre } = stack.pop();
    const tag = node.tagName ?? "";
    if (node.nodeName === "#text") {
      raw += (pre ? node.value : node.value.replace(/\s+/gu, " ")).slice(0, limit - raw.length);
      continue;
    }
    if (skipped(node, includeChrome)) continue;
    const block = BLOCKS.test(tag);
    if (block) raw += tag === "li" && before ? "\n• " : "\n";
    if (!before) continue;
    if (tag === "a") visitLink?.(node);
    if (block && tag !== "br" && tag !== "hr") stack.push({ node, before: false, pre });
    const children = node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index--) stack.push({
      node: children[index], before: true, pre: pre || tag === "pre",
    });
  }
  return { raw, truncated: stack.length > 0 };
}

function tidy(value) {
  return value.replace(/\r\n?/g, "\n").replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function cap(value, limit, bytes = MAX_TEXT_BYTES) {
  let start = 0;
  let end = Math.min(value.length, limit);
  while (start < end) {
    const middle = Math.ceil((start + end) / 2);
    if (Buffer.byteLength(value.slice(0, middle)) <= bytes) start = middle;
    else end = middle - 1;
  }
  if (start > 0 && /[\ud800-\udbff]/.test(value[start - 1])) start--;
  return { text: value.slice(0, start), truncated: start < value.length };
}

function decode(body, contentType, html) {
  const bom = body[0] === 0xff && body[1] === 0xfe ? "utf-16le" : body[0] === 0xfe && body[1] === 0xff ? "utf-16be" :
    body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8" : undefined;
  const declared = /;\s*charset\s*=\s*["']?([a-z\d_-]+)/i.exec(contentType)?.[1];
  const early = html ? /<meta\b[^>]{0,220}\bcharset\s*=\s*["']?([a-z\d_-]+)/i.exec(body.subarray(0, 1024).toString("latin1"))?.[1] : undefined;
  const charset = (bom ?? declared ?? early ?? "utf-8").toLowerCase();
  if (!CHARSETS.has(charset)) fail("content_encoding");
  try { return new TextDecoder(charset).decode(body); }
  catch { fail("content_encoding"); }
}

function cleanLabel(input, limit, privateHeader) {
  if (typeof input !== "string") return "";
  const value = input.slice(0, 2700);
  const text = value.includes("<") ? collect(parseFragment(value), 2500, undefined, true).raw : value;
  return cap(textEvidence(text, privateHeader).replace(/\s+/gu, " ").trim(), limit, limit * 3).text;
}

function fetchEvidence(response, requested, maxCharacters) {
  const html = response.media === "text/html" || response.media === "application/xhtml+xml";
  const decoded = decode(response.body, response.contentType, html);
  let title;
  let body = { raw: decoded, truncated: false };
  const links = [];
  if (html) {
    const doc = parse(decoded, { scriptingEnabled: false });
    const htmlHead = first(doc, (node) => node.tagName === "head");
    const titleNode = htmlHead && first(htmlHead, (node) => node.tagName === "title");
    if (titleNode) title = cleanLabel(collect(titleNode, 600, undefined, true).raw, 160);
    const page = first(doc, (node) => node.tagName === "body") ?? doc;
    const exclude = (node) => skipped(node, false);
    const main = first(page, (node) => node.tagName === "main" || field(node, "role") === "main", exclude) ??
      first(page, (node) => node.tagName === "article", exclude) ?? page;
    const seen = new Set();
    body = collect(main, maxCharacters * 4, (node) => {
      if (links.length >= 8) return;
      const url = referenceUrl(field(node, "href"), response.url);
      if (!url || url.length > 800 || seen.has(url)) return;
      const label = cleanLabel(collect(node, 340, undefined, true).raw, 110);
      if (!label) return;
      seen.add(url);
      links.push({ url, title: label });
    });
  }
  const text = cap(tidy(textEvidence(body.raw)), maxCharacters);
  const result = { ok: true, kind: "web-fetch-evidence", source: { requestedUrl: sourceUrl(requested),
    finalUrl: sourceUrl(response.url), retrievedAt: new Date().toISOString(), status: response.status,
    contentType: response.media, redirectCount: response.redirects }, ...(title ? { title } : {}),
    text: text.text, links, truncated: text.truncated || body.truncated };
  while (Buffer.byteLength(JSON.stringify(result)) > MAX_WIRE_BYTES && result.text.length) {
    result.text = cap(result.text, Math.floor(result.text.length * 0.8)).text;
    result.truncated = true;
  }
  return result;
}

module.exports = { fetchEvidence, cleanLabel };
