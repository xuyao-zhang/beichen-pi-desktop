"use strict";

const { issue, HASH } = require("./protocol.cjs");

const MAX_PAGE_BYTES = 64 * 1024;
const MAX_PAGE_ROWS = 72;

function boundedPage(base, rows, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length) throw issue("page_invalid");
  let bytes = Buffer.byteLength(JSON.stringify(base)) + 80;
  const items = [];
  let index = offset;
  for (; index < rows.length && items.length < MAX_PAGE_ROWS; index++) {
    const item = rows[index];
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes + size > MAX_PAGE_BYTES) {
      if (!items.length) throw issue("snapshot_limit");
      break;
    }
    items.push(item);
    bytes += size;
  }
  return { ...base, items, ...(index < rows.length ? { nextOffset: index } : {}) };
}

function readReviewDiff(store, authority, input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((name) => !["fileId", "hunkId", "offset"].includes(name)) ||
      (input.hunkId !== undefined && input.fileId === undefined) || [input.fileId, input.hunkId].some((id) => id !== undefined &&
        (typeof id !== "string" || !HASH.test(id)))) throw issue("page_invalid");
  const { offset = 0, fileId, hunkId } = input;
  const snapshot = store.workerSnapshot(authority);
  const root = { fingerprint: snapshot.fingerprint, branch: snapshot.branch };
  if (!fileId) {
    return boundedPage({ ...root, kind: "files", skippedCount: snapshot.skipped.length },
      snapshot.files.map(({ hunks, ...file }) => ({ ...file, hunkCount: hunks.length })), offset);
  }
  const file = snapshot.files.find(({ id }) => id === fileId);
  if (!file) throw issue("path_unavailable");
  const target = { ...root, fileId, path: file.path, staged: file.staged, revision: file.revision };
  if (!hunkId) {
    return boundedPage({ ...target, kind: "hunks" }, file.hunks.map(({ id, header, lines }) => ({ id, header, lineCount: lines.length })), offset);
  }
  const hunk = file.hunks.find(({ id }) => id === hunkId);
  if (!hunk) throw issue("anchor_invalid");
  return boundedPage({ ...target, kind: "lines", hunkId }, hunk.lines, offset);
}

module.exports = { readReviewDiff };
