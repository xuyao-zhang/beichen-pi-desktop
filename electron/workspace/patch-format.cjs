"use strict";

const { TextDecoder } = require("node:util");

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const MOVE = "*** Move to: ";
const EOF = "*** End of File";
const HEADER = /^\*\*\* (Add|Update|Delete) File: (.*)$/;
const HUNK = /^@@(?: (.*))?$/;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function parsePatch(patch) {
  if (typeof patch !== "string") throw new TypeError("Patch must be text");
  const lines = patch.replaceAll("\r\n", "\n").split("\n");
  while (lines.at(-1) === "") lines.pop();
  if (lines[0] !== BEGIN || lines.at(-1) !== END) throw new Error("Expected complete patch delimiters");

  const operations = [];
  let cursor = 1;
  while (cursor < lines.length - 1) {
    if (!lines[cursor]) {
      cursor++;
      continue;
    }
    const header = HEADER.exec(lines[cursor]);
    if (!header || !header[2]) throw new Error(`Invalid file header at patch line ${cursor + 1}`);
    cursor++;
    const [, command, file] = header;

    if (command === "Add") {
      const rows = [];
      while (lines[cursor]?.startsWith("+")) rows.push(lines[cursor++].slice(1));
      operations.push({ action: "add", file, data: Buffer.from(rows.length ? `${rows.join("\n")}\n` : "", "utf8") });
      continue;
    }
    if (command === "Delete") {
      operations.push({ action: "delete", file });
      continue;
    }

    let destination;
    if (lines[cursor]?.startsWith(MOVE)) destination = lines[cursor++].slice(MOVE.length);
    if (destination === "") throw new Error("A move destination is required");
    const hunks = [];
    while (cursor < lines.length - 1 && !HEADER.test(lines[cursor]) && lines[cursor] !== "") {
      const header = HUNK.exec(lines[cursor]);
      if (header) cursor++;
      else if (hunks.length) throw new Error(`Expected a hunk header at patch line ${cursor + 1}`);
      const rows = [];
      while (/^[ +\-]/.test(lines[cursor] ?? "")) {
        const row = lines[cursor++];
        rows.push({ prefix: row[0], text: row.slice(1) });
      }
      if (!rows.some(({ prefix }) => prefix !== " ")) throw new Error(`Expected changed lines in hunk for ${file}`);
      const eof = lines[cursor] === EOF;
      if (eof) cursor++;
      hunks.push({ anchor: header?.[1], rows, eof });
    }
    if (!hunks.length && destination === undefined) throw new Error(`Update requires a hunk for ${file}`);
    operations.push({ action: destination === undefined ? "update" : "move", file, destination, hunks });
  }
  if (!operations.length) throw new Error("Patch is empty");
  return operations;
}

function readLines(bytes, file) {
  const bom = bytes.subarray(0, BOM.length).equals(BOM);
  let text;
  try {
    text = utf8.decode(bom ? bytes.subarray(BOM.length) : bytes);
    if (text.includes("\0")) throw new Error("NUL");
  } catch {
    throw new Error(`Expected UTF-8 text for update: ${file}`);
  }
  const lines = [];
  let start = 0;
  for (const ending of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ text: text.slice(start, ending.index), eol: ending[0] });
    start = ending.index + ending[0].length;
  }
  if (start < text.length) lines.push({ text: text.slice(start), eol: "" });
  return { lines, bom, defaultEol: lines.find(({ eol }) => eol)?.eol || "\n", finalEol: lines.at(-1)?.eol ?? "\n" };
}

function locateHunk(lines, cursor, hunk, previous, file) {
  const candidates = [];
  if (hunk.anchor !== undefined) {
    for (let i = cursor; i < lines.length; i++) {
      if (lines[i].text === hunk.anchor) candidates.push(i + 1);
    }
    if (!candidates.length) throw new Error(`Patch anchor not found in ${file}`);
  } else {
    candidates.push(cursor);
  }
  if (!previous.length) {
    if (hunk.eof || hunk.anchor === undefined) return lines.length;
    if (candidates.length === 1) return candidates[0];
    throw new Error(`Ambiguous patch anchor in ${file}`);
  }

  let found = -1;
  const lastStart = lines.length - previous.length;
  for (let i = candidates[0]; i <= lastStart; i++) {
    if (hunk.eof && i !== lastStart) continue;
    if (!previous.every((row, offset) => row === lines[i + offset].text)) continue;
    if (hunk.anchor !== undefined && candidates.length === 1) return i;
    if (found >= 0) throw new Error(`Ambiguous patch context in ${file}`);
    found = i;
  }
  if (found < 0) throw new Error(`Patch context not found in ${file}`);
  return found;
}

function applyHunks(bytes, hunks, file) {
  if (!hunks.length) return bytes;
  const original = readLines(bytes, file);
  const output = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const previous = hunk.rows.filter(({ prefix }) => prefix !== "+").map(({ text }) => text);
    const start = locateHunk(original.lines, cursor, hunk, previous, file);
    for (; cursor < start; cursor++) output.push(original.lines[cursor]);
    const eol = original.lines[start]?.eol || original.lines[start - 1]?.eol || original.defaultEol;
    for (const row of hunk.rows) {
      if (row.prefix === "+") output.push({ text: row.text, eol });
      if (row.prefix === " ") output.push(original.lines[cursor]);
      if (row.prefix !== "+") cursor++;
    }
  }
  for (; cursor < original.lines.length; cursor++) output.push(original.lines[cursor]);

  const rendered = output.map(({ text, eol }, index) =>
    text + (index === output.length - 1
      ? (original.finalEol ? (eol || original.finalEol) : "")
      : (eol || original.defaultEol))).join("");
  const content = Buffer.from(rendered, "utf8");
  return original.bom ? Buffer.concat([BOM, content]) : content;
}

module.exports = { parsePatch, applyHunks };
