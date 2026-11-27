"use strict";

const crypto = require("node:crypto");
const { issue } = require("./scope.cjs");

const CHUNK = 64 * 1024;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BYTES = 4096;
const MAX_OUTPUT_BYTES = 32_000;
const MAX_LINES = 400;
const CURSOR = /^([A-Za-z0-9_-]{20,268})\.([A-Za-z0-9_-]{43})$/;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function makeCursorCodec() {
  const key = crypto.randomBytes(32);
  const digest = (value) => crypto.createHmac("sha256", key).update(value).digest();
  return {
    encode(value) {
      const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
      return payload + "." + digest(payload).toString("base64url");
    },
    decode(value, source) {
      if (typeof value !== "string") throw issue("cursor_invalid");
      const parts = CURSOR.exec(value);
      if (!parts) throw issue("cursor_invalid");
      const signature = Buffer.from(parts[2], "base64url");
      if (signature.toString("base64url") !== parts[2] ||
          !crypto.timingSafeEqual(digest(parts[1]), signature)) throw issue("cursor_invalid");
      let cursor;
      try { cursor = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); }
      catch { throw issue("cursor_invalid"); }
      if (cursor.revision !== source.revision) throw issue("source_changed");
      if (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > source.size ||
          !Number.isSafeInteger(cursor.line) || cursor.line < 1 || typeof cursor.skipLf !== "boolean") throw issue("cursor_invalid");
      return cursor;
    },
  };
}

function decodeLine(bytes, clipped, first) {
  if (bytes.includes(0)) throw issue("invalid_text");
  for (let trim = 0; trim <= (clipped ? 3 : 0); trim++) {
    try {
      const value = decoder.decode(bytes.subarray(0, bytes.length - trim));
      return first ? value.replace(/^\uFEFF/, "") : value;
    } catch { /* The final code point can straddle a clipped prefix. */ }
  }
  throw issue("invalid_text");
}

function count(input, fallback, max) {
  if (input === undefined) return fallback;
  if (!Number.isSafeInteger(input) || input < 1 || input > max) throw issue("page_invalid");
  return input;
}

async function textPage(source, input, codec, signal) {
  if (input.cursor !== undefined && input.startLine !== undefined) throw issue("page_invalid");
  const cursor = input.cursor === undefined ? undefined : codec.decode(input.cursor, source);
  const firstLine = cursor?.line ?? count(input.startLine, 1, 100_000_000);
  const limit = count(input.lineCount, 120, MAX_LINES);
  const start = cursor?.offset ?? 0;
  let number = cursor?.line ?? 1;
  let lineOffset = start;
  let skipLf = cursor?.skipLf ?? false;
  let lineBytes = 0;
  let used = 0;
  let textBytes = 0;
  let seen = start;
  const buffer = Buffer.alloc(MAX_LINE_BYTES);
  const lines = [];

  function line() {
    if (number >= firstLine) {
      const clipped = lineBytes > MAX_LINE_BYTES;
      const text = decodeLine(buffer.subarray(0, used), clipped, number === 1);
      const bytes = Buffer.byteLength(text) + 12;
      if (lines.length >= limit || textBytes + bytes > MAX_OUTPUT_BYTES) {
        return { revision: source.revision, line: number, offset: lineOffset, skipLf: false };
      }
      lines.push({ number, text, ...(clipped ? { clipped: true } : {}) });
      textBytes += bytes;
    }
    number++;
    lineBytes = 0;
    used = 0;
  }

  let next;
  const end = Math.min(source.size, start + MAX_SCAN_BYTES);
  for (let offset = start; offset < end && !next;) {
    signal?.throwIfAborted();
    const bytes = await source.readAt(offset, Math.min(CHUNK, end - offset));
    if (!bytes.length) break;
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index];
      seen = offset + index + 1;
      if (skipLf) {
        skipLf = false;
        if (byte === 10) { lineOffset = seen; continue; }
      }
      if (byte === 13 || byte === 10) {
        next = line();
        if (next) break;
        lineOffset = seen;
        skipLf = byte === 13;
        if (lines.length >= limit && seen < source.size) {
          next = { revision: source.revision, line: number, offset: lineOffset, skipLf };
          break;
        }
      } else {
        lineBytes++;
        if (number >= firstLine && used < buffer.length) buffer[used++] = byte;
      }
    }
    offset += bytes.length;
  }
  if (!next && seen < source.size) throw issue("text_scan_limit");
  if (!next && lineBytes) next = line();
  if (next?.skipLf && next.offset === source.size - 1 && (await source.readAt(next.offset, 1))[0] === 10) next = undefined;
  return { kind: "text", path: source.path, revision: source.revision, bytes: source.size, firstLine, lines,
    ...(next ? { nextLine: next.line, nextCursor: codec.encode(next) } : {}) };
}

module.exports = { textPage, makeCursorCodec, count };
