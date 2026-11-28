"use strict";

const { createHash } = require("node:crypto");

const HASH = /^[a-f0-9]{64}$/;
const KEY = /^[a-z\d][a-z\d._-]{0,127}$/i;

function issue(code) { return new Error("code_review_" + code); }
function digest(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }

function findLine(file, input) {
  if (!file || !input || file.revision !== input.revision || typeof input.hunkId !== "string" || !HASH.test(input.hunkId) ||
      !["old", "new"].includes(input.side) || !Number.isSafeInteger(input.line) || input.line < 1) throw issue("anchor_invalid");
  const line = file.hunks.find(({ id }) => id === input.hunkId)?.lines.find((entry) =>
    (input.side === "old" ? entry.oldLine : entry.newLine) === input.line);
  if (!line || line.text !== input.quote) throw issue("anchor_invalid");
  return line;
}

function finding(candidate, file) {
  findLine(file, candidate);
  if (!["critical", "high", "medium", "low"].includes(candidate.severity) ||
      typeof candidate.title !== "string" || !candidate.title.trim() || candidate.title.length > 120 || /[\x00-\x1f\x7f]/.test(candidate.title) ||
      typeof candidate.body !== "string" || !candidate.body.trim() || Buffer.byteLength(candidate.body) > 3000 || candidate.body.includes("\0")) {
    throw issue("finding_invalid");
  }
  return { fileId: file.id, path: file.path, staged: file.staged, revision: file.revision, hunkId: candidate.hunkId,
    side: candidate.side, line: candidate.line, quote: candidate.quote, severity: candidate.severity,
    title: candidate.title.trim(), body: candidate.body.trim() };
}

module.exports = { digest, findLine, finding, HASH, issue, KEY };
