"use strict";

const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const { relativePath } = require("../workspace/workspace-paths.cjs");
const { protectedName } = require("../ecosystem/source-files.cjs");
const { workspaceSource } = require("../documents/scope.cjs");
const { makeCursorCodec, textPage } = require("../documents/text.cjs");
const { issue } = require("./scope.cjs");

const ROOT = /^[a-f0-9]{64}$/;
const PRIVATE = /^(?:\.(?:ssh|agents|chatgpt|gnupg|aws|kube|azure|npmrc|netrc)|thread_history|archived_sessions)$/i;
const MAX_FILE = 1024 * 1024;
const MAX_TEXT = 6144;
const MAX_LINES = 24;
const MAX_REFS = 6;
const REQUEST_FIELDS = ["rootId", "path", "startLine", "lineCount"];
const TOKEN_FIELDS = ["rootId", "path", "startLine", "lineCount", "revision", "quote", "truncated", "receipt"];

function only(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw issue("reference_invalid");
  }
}

function referenceQuery(value) {
  only(value, REQUEST_FIELDS);
  const { rootId, path, startLine = 1, lineCount = 12 } = value;
  if (typeof rootId !== "string" || !ROOT.test(rootId) || typeof path !== "string" || path.length > 540 || !path.isWellFormed() ||
      !Number.isSafeInteger(startLine) || startLine < 1 || startLine > MAX_FILE ||
      !Number.isSafeInteger(lineCount) || lineCount < 1 || lineCount > MAX_LINES) throw issue("reference_invalid");
  let format;
  try { format = relativePath(path); } catch { throw issue("reference_path_invalid"); }
  if (format !== path || path.split("/").some((part) => protectedName(part) || PRIVATE.test(part))) throw issue("reference_path_invalid");
  return { rootId, path, startLine, lineCount };
}

function normalizeReceipt(value) {
  only(value, TOKEN_FIELDS);
  const { rootId, path, startLine, lineCount, revision, quote, truncated, receipt } = value;
  const query = referenceQuery({ rootId, path, startLine, lineCount });
  if (typeof revision !== "string" || !ROOT.test(revision) || typeof truncated !== "boolean" ||
      typeof quote !== "string" || !quote.isWellFormed() || Buffer.byteLength(quote) > MAX_TEXT ||
      typeof receipt !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(receipt)) throw issue("reference_invalid");
  return { data: { ...query, revision, quote, truncated }, receipt };
}

function verifySize(value) {
  const bytes = Buffer.from(value);
  let end = Math.min(MAX_TEXT, bytes.length);
  while (end < bytes.length && bytes[end] >= 128 && bytes[end] < 192) end--;
  return { quote: bytes.subarray(0, end).toString("utf8"), clipped: end < bytes.length };
}

async function readExcerpt(folder, input, signal) {
  try {
    const source = await workspaceSource(folder, input.path, signal);
    try {
      if (source.size > MAX_FILE) throw issue("reference_limit");
      const result = await textPage(source, input, makeCursorCodec(), signal);
      await source.verify();
      if (!result.lines.length) throw issue("reference_range_unavailable");
      const { quote, clipped } = verifySize(result.lines.map(({ number, text }) => number + " " + text).join("\n"));
      return { ...input, revision: result.revision, quote, truncated: clipped || result.lines.some(({ clipped }) => clipped) };
    } finally { await source.close(); }
  } catch (error) {
    if (signal?.aborted || /^project_set_[a-z_]+$/.test(error?.code ?? "")) throw error;
    throw issue("reference_unavailable");
  }
}

function createReferenceAuthority() {
  const key = randomBytes(32);
  const sign = (owner, stamp, value) => createHmac("sha256", key).update(JSON.stringify([owner, stamp, value])).digest();
  return {
    sign(owner, stamp, data) {
      return Object.freeze({ ...data, receipt: sign(owner, stamp, data).toString("base64url") });
    },
    verify(owner, stamp, value) {
      const { data, receipt } = normalizeReceipt(value);
      const raw = Buffer.from(receipt, "base64url");
      if (raw.toString("base64url") !== receipt || !timingSafeEqual(raw, sign(owner, stamp, data))) throw issue("reference_stale");
      return data;
    },
  };
}

module.exports = { ROOT, MAX_REFS, referenceQuery, readExcerpt, createReferenceAuthority };
