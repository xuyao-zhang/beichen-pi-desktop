"use strict";

// Shared helpers for the workbench Read/Write/Edit tools.

const { createHash } = require("node:crypto");
const { TextDecoder } = require("node:util");

const READ_MAX_BYTES = 50 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function lineEnding(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const cr = (text.match(/\r(?!\n)/g) ?? []).length;
  const kinds = [crlf && "crlf", lf && "lf", cr && "cr"].filter(Boolean);
  return kinds.length > 1 ? "mixed" : kinds[0] || "none";
}

function encodingOf(data) {
  const bom = data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf;
  let utf8Valid = true;
  try { utf8.decode(data); } catch { utf8Valid = false; }
  return { bom, utf8: utf8Valid && !data.includes(0) };
}

// Describes the exact line window that Pi's read returned. Lines are the
// LF-separated segments Pi pages over, so concatenating every page with LF
// reproduces the decoded file text.
function readRange({ data, path, offset, limit, truncation }) {
  const text = data.toString("utf8");
  const lines = text.split("\n");
  const totalLines = lines.length;
  const startLine = Number.isFinite(offset) && offset > 0 ? Math.min(Math.trunc(offset), totalLines) : 1;
  let endLine;
  if (truncation?.firstLineExceedsLimit) endLine = startLine;
  else if (truncation?.truncated) endLine = startLine + truncation.outputLines - 1;
  else if (Number.isFinite(limit) && limit > 0) endLine = Math.min(startLine + Math.trunc(limit) - 1, totalLines);
  else endLine = totalLines;
  const encoding = encodingOf(data);
  return {
    path, startLine, endLine, totalLines, nextOffset: endLine < totalLines ? endLine + 1 : null,
    complete: startLine === 1 && endLine === totalLines && !truncation?.firstLineExceedsLimit,
    bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"),
    bom: encoding.bom, utf8: encoding.utf8, lineEnding: lineEnding(text),
  };
}

// Pi points an over-long line at a shell command the workbench does not offer.
// Return the leading part of the line instead, cut on a UTF-8 boundary.
function longLinePage({ data, startLine, totalLines }) {
  const line = data.toString("utf8").split("\n")[startLine - 1] ?? "";
  const encoded = Buffer.from(line, "utf8");
  let end = Math.min(encoded.length, READ_MAX_BYTES);
  while (end > 0 && end < encoded.length && (encoded[end] & 0xc0) === 0x80) end--;
  const shown = encoded.subarray(0, end).toString("utf8");
  const size = (bytes) => `${(bytes / 1024).toFixed(1)}KB`;
  const next = startLine < totalLines ? ` Continue with offset=${startLine + 1}.` : "";
  return `${shown}\n\n[Line ${startLine} is ${size(encoded.length)}, which exceeds the ${size(READ_MAX_BYTES)} read limit; ` +
    `showing its first ${size(end)}. Use grep to locate text later in this line.${next}]`;
}

// Edit decodes the whole file, normalizes line endings to the first one it finds
// and writes everything back. Refuse files that would not survive that round
// trip byte for byte outside the edited text.
function assertEditableText(data, label) {
  const { utf8: valid } = encodingOf(data);
  if (!valid) {
    throw new Error(`文件不是 UTF-8 文本，编辑会改变原始字节：${label} · ` +
      `The file is not UTF-8 text and an edit would change its bytes: ${label}`);
  }
  const ending = lineEnding(data.toString("utf8"));
  if (ending === "mixed" || ending === "cr") {
    throw new Error(`文件混用换行符，edit 会统一换行并改动未编辑的行：${label}。请改用 apply_patch 或 multi_edit，它们保留每一行原有的换行符。 · ` +
      `The file mixes line endings, and edit would rewrite the endings of unedited lines: ${label}. ` +
      "Use apply_patch or multi_edit, which keep each line's original ending.");
  }
}

function writeFailure(error, label) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (["EPERM", "EACCES", "EBUSY", "EROFS", "EISDIR", "ENOTDIR", "ENOSPC"].includes(code)) {
    const reasons = {
      EPERM: ["文件为只读或权限不足", "the file is read-only or access is denied"],
      EACCES: ["文件为只读或权限不足", "the file is read-only or access is denied"],
      EBUSY: ["文件正被其他程序占用", "another program is using the file"],
      EROFS: ["所在卷为只读", "the volume is read-only"],
      EISDIR: ["目标是目录", "the target is a directory"],
      ENOTDIR: ["上级路径不是目录", "a parent path is not a directory"],
      ENOSPC: ["磁盘空间不足", "the disk is full"],
    }[code];
    const wrapped = new Error(`无法写入 ${label}：${reasons[0]}（${code}） · Cannot write ${label}: ${reasons[1]} (${code})`);
    wrapped.code = code;
    return wrapped;
  }
  return error;
}

module.exports = { readRange, longLinePage, assertEditableText, writeFailure, lineEnding, encodingOf, READ_MAX_BYTES };
