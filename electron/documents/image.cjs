"use strict";

const { crc32 } = require("node:zlib");
const { issue } = require("./scope.cjs");

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const JPEG_FRAMES = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_EDGE = 16_384;
const MAX_PIXELS = 48_000_000;

function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) throw issue("image_dimension_limit");
  return { width, height };
}

function png(bytes) {
  let offset = PNG_HEADER.length;
  let frame;
  let data = false;
  let chunks = 0;
  while (offset + 12 <= bytes.length && ++chunks <= 20_000) {
    const length = bytes.readUInt32BE(offset);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw issue("image_invalid");
    const name = bytes.toString("ascii", offset + 4, start);
    if (!/^[a-zA-Z]{4}$/.test(name)) throw issue("image_invalid");
    if (name === "IHDR") {
      if (offset !== PNG_HEADER.length || length !== 13 || frame) throw issue("image_invalid");
      const bitDepth = bytes[start + 8];
      const color = bytes[start + 9];
      const combinations = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!combinations[color]?.includes(bitDepth) || bytes[start + 10] !== 0 || bytes[start + 11] !== 0 || bytes[start + 12] > 1) {
        throw issue("image_invalid");
      }
      frame = dimensions(bytes.readUInt32BE(start), bytes.readUInt32BE(start + 4));
    } else if (!frame) throw issue("image_invalid");
    else if (["acTL", "fcTL", "fdAT"].includes(name)) throw issue("image_unsupported");
    else if (name === "IDAT" && length) data = true;
    else if (name === "IEND") {
      if (!data || length !== 0 || end + 4 !== bytes.length) throw issue("image_invalid");
      return frame;
    }
    offset = end + 4;
  }
  throw issue("image_invalid");
}

function jpeg(bytes) {
  if (bytes.length < 12 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw issue("image_invalid");
  let frame;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset++] !== 255) throw issue("image_invalid");
    while (offset < bytes.length && bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) throw issue("image_invalid");
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) throw issue("image_invalid");
    if (JPEG_FRAMES.has(marker)) {
      if (frame || length < 8) throw issue("image_invalid");
      frame = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    }
    if (marker === 0xda && frame && offset + length < bytes.length - 2) return frame;
    offset += length;
  }
  throw issue("image_invalid");
}

function webpFrame(name, raw) {
  if (name === "VP8 ") {
    if (raw.length < 10 || raw[0] & 1 || !raw.subarray(3, 6).equals(Buffer.from([0x9d, 1, 0x2a]))) throw issue("image_invalid");
    return dimensions(raw.readUInt16LE(6) & 0x3fff, raw.readUInt16LE(8) & 0x3fff);
  }
  if (raw.length < 5 || raw[0] !== 0x2f) throw issue("image_invalid");
  const packed = raw.readUInt32LE(1);
  if ((packed >>> 29) !== 0) throw issue("image_invalid");
  return dimensions((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
}

function webp(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) throw issue("image_invalid");
  let offset = 12;
  let chunks = 0;
  let frame;
  let canvas;
  while (offset + 8 <= bytes.length && ++chunks <= 20_000) {
    const name = bytes.toString("ascii", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end + (length & 1) > bytes.length) throw issue("image_invalid");
    const raw = bytes.subarray(start, end);
    if (name === "VP8X") {
      if (offset !== 12 || length !== 10 || raw[0] & 2) throw issue("image_unsupported");
      canvas = dimensions(raw.readUIntLE(4, 3) + 1, raw.readUIntLE(7, 3) + 1);
    } else if (name === "ANIM" || name === "ANMF") throw issue("image_unsupported");
    else if (name === "VP8 " || name === "VP8L") {
      if (frame) throw issue("image_invalid");
      frame = webpFrame(name, raw);
    }
    offset = end + (length & 1);
  }
  if (offset !== bytes.length || !frame || (canvas && (canvas.width !== frame.width || canvas.height !== frame.height))) {
    throw issue("image_invalid");
  }
  return frame;
}

function imageKind(bytes) {
  if (bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
}

function imageDimensions(type, bytes) {
  if (bytes.length > MAX_IMAGE) throw issue("image_limit");
  if (type === "image/png") return png(bytes);
  if (type === "image/jpeg") return jpeg(bytes);
  if (type === "image/webp") return webp(bytes);
  throw issue("image_unsupported");
}

module.exports = { imageKind, imageDimensions, MAX_IMAGE };
