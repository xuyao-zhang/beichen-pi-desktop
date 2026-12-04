"use strict";

const { TextDecoder } = require("node:util");
const { parseHashlineAnchor, resolveHashlineAnchor } = require("./hashline.cjs");

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const MOVE = "*** Move to: ";
const EOF = "*** End of File";
const HEADER = /^\*\*\* (Add|Update|Delete) File: (.*)$/;
const HUNK = /^@@(?: (.*))?$/;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Pass 1: Strip an accidental single outer Markdown code fence wrapping a complete patch.
 */
function stripAccidentalOuterFence(rawLines) {
  const lines = [...rawLines];
  while (lines.length && lines[0].trim() === "") lines.shift();
  while (lines.length && lines.at(-1).trim() === "") lines.pop();
  if (lines.length >= 4 && /^`{3,}[^\s`]*\s*$/.test(lines[0].trim()) && /^`{3,}\s*$/.test(lines.at(-1).trim())) {
    const inner = lines.slice(1, -1);
    while (inner.length && inner[0] === "") inner.shift();
    while (inner.length && inner.at(-1) === "") inner.pop();
    if (inner[0] === BEGIN && inner.at(-1) === END) {
      return { lines: inner, strippedFence: true };
    }
  }
  return { lines: rawLines, strippedFence: false };
}

function parsePatchWithMeta(patch) {
  if (typeof patch !== "string") throw new TypeError("Patch must be text");
  const patchHasCrlf = patch.includes("\r\n");
  const rawLines = patch.replaceAll("\r\n", "\n").split("\n");
  while (rawLines.at(-1) === "") rawLines.pop();

  let lines = rawLines;
  let strippedFence = false;
  if (lines[0] !== BEGIN || lines.at(-1) !== END) {
    const unwrapped = stripAccidentalOuterFence(rawLines);
    lines = unwrapped.lines;
    strippedFence = unwrapped.strippedFence;
  }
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
  return { operations, strippedFence, patchEol: patchHasCrlf ? "\r\n" : "\n" };
}

function parsePatch(patch) {
  return parsePatchWithMeta(patch).operations;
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

function rtrimWs(value) {
  return value.replace(/[ \t]+$/, "");
}

function leadingWs(value) {
  let i = 0;
  while (i < value.length && (value[i] === " " || value[i] === "\t")) i++;
  return value.slice(0, i);
}

/**
 * Checks whether `previous` matches `lines[start..start+previous.length-1]` with ONE uniform
 * indentation delta across all non-empty lines.
 * Returns `{ direction: "add" | "remove", prefix: string } | null`.
 */
function matchUniformIndentDelta(lines, start, previous) {
  let delta = null;
  let sawNonEmpty = false;
  for (let offset = 0; offset < previous.length; offset++) {
    const expected = previous[offset];
    const actual = lines[start + offset].text;
    const expTrim = expected.trim();
    const actTrim = actual.trim();
    if (!expTrim && !actTrim) continue;
    if (expTrim !== actTrim) return null;
    sawNonEmpty = true;

    const expWs = leadingWs(expected);
    const actWs = leadingWs(actual);
    let lineDelta;
    if (actWs.startsWith(expWs)) {
      lineDelta = { direction: "add", prefix: actWs.slice(expWs.length) };
    } else if (expWs.startsWith(actWs)) {
      lineDelta = { direction: "remove", prefix: expWs.slice(actWs.length) };
    } else {
      return null;
    }

    if (delta === null) delta = lineDelta;
    else if (delta.direction !== lineDelta.direction || delta.prefix !== lineDelta.prefix) return null;
  }
  if (!sawNonEmpty || !delta || delta.prefix.length === 0) return null;
  return delta;
}

function applyIndentDeltaToLine(lineText, delta) {
  if (!delta || !delta.prefix || !lineText.trim()) return lineText;
  if (delta.direction === "add") return delta.prefix + lineText;
  if (lineText.startsWith(delta.prefix)) return lineText.slice(delta.prefix.length);
  return lineText;
}

function locateHunk(lines, cursor, hunk, previous, file) {
  const candidates = [];
  let hashlineUsed = false;

  if (hunk.anchor !== undefined) {
    const hashAnchor = parseHashlineAnchor(hunk.anchor);
    if (hashAnchor) {
      const resolved = resolveHashlineAnchor(lines, hashAnchor, cursor);
      if (!resolved.ok) {
        if (resolved.error === "ambiguous_anchor") throw new Error(`Ambiguous patch anchor in ${file}`);
        throw new Error(`Patch anchor not found in ${file}`);
      }
      hashlineUsed = true;
      candidates.push(resolved.index);
    } else {
      for (let i = cursor; i < lines.length; i++) {
        if (lines[i].text === hunk.anchor) candidates.push(i + 1);
      }
      if (!candidates.length) {
        // Pass 3 anchor fallback: trailing-whitespace-tolerant unique anchor
        const trimmedAnchor = rtrimWs(hunk.anchor);
        const wsCandidates = [];
        for (let i = cursor; i < lines.length; i++) {
          if (rtrimWs(lines[i].text) === trimmedAnchor) wsCandidates.push(i + 1);
        }
        if (wsCandidates.length === 1) candidates.push(wsCandidates[0]);
        else if (wsCandidates.length > 1) throw new Error(`Ambiguous patch anchor in ${file}`);
        else throw new Error(`Patch anchor not found in ${file}`);
      }
    }
  } else {
    candidates.push(cursor);
  }

  if (!previous.length) {
    if (hunk.eof || hunk.anchor === undefined) return { start: lines.length, matchMode: hashlineUsed ? "hashline" : "exact", indentDelta: null };
    if (candidates.length === 1) return { start: hashlineUsed ? candidates[0] + 1 : candidates[0], matchMode: hashlineUsed ? "hashline" : "exact", indentDelta: null };
    throw new Error(`Ambiguous patch anchor in ${file}`);
  }

  const lastStart = lines.length - previous.length;
  const searchStart = candidates[0];

  // Pass 0: Exact match (100% existing semantics; ambiguous exact ALWAYS fails closed).
  {
    let found = -1;
    for (let i = searchStart; i <= lastStart; i++) {
      if (hunk.eof && i !== lastStart) continue;
      if (!previous.every((row, offset) => row === lines[i + offset].text)) continue;
      if (hunk.anchor !== undefined && candidates.length === 1) {
        return { start: i, matchMode: hashlineUsed ? "hashline" : "exact", indentDelta: null };
      }
      if (found >= 0) throw new Error(`Ambiguous patch context in ${file}`);
      found = i;
    }
    if (found >= 0) {
      return { start: found, matchMode: hashlineUsed ? "hashline" : "exact", indentDelta: null };
    }
  }

  // Pass 3 (VETO-4): Trailing-whitespace-tolerant match — STRICTLY matches === 1 fail-closed!
  {
    const wsMatches = [];
    for (let i = searchStart; i <= lastStart; i++) {
      if (hunk.eof && i !== lastStart) continue;
      if (previous.every((row, offset) => rtrimWs(row) === rtrimWs(lines[i + offset].text))) {
        wsMatches.push(i);
      }
    }
    if (wsMatches.length === 1) {
      return { start: wsMatches[0], matchMode: "fuzzy-ws", indentDelta: null };
    }
    if (wsMatches.length > 1) {
      throw new Error(`Ambiguous patch context in ${file} (fuzzy-ws)`);
    }
  }

  // Pass 4 (VETO-4): Uniform indentation-delta match — STRICTLY matches === 1 fail-closed!
  {
    const indentMatches = [];
    for (let i = searchStart; i <= lastStart; i++) {
      if (hunk.eof && i !== lastStart) continue;
      const delta = matchUniformIndentDelta(lines, i, previous);
      if (delta) indentMatches.push({ start: i, delta });
    }
    if (indentMatches.length === 1) {
      return { start: indentMatches[0].start, matchMode: "fuzzy-indent", indentDelta: indentMatches[0].delta };
    }
    if (indentMatches.length > 1) {
      throw new Error(`Ambiguous patch context in ${file} (fuzzy-indent)`);
    }
  }

  throw new Error(`Patch context not found in ${file}`);
}

function applyHunksWithMeta(bytes, hunks, file, options = {}) {
  if (!hunks.length) return { data: bytes, matchMode: "exact", fuzzyTags: [] };
  const original = readLines(bytes, file);
  const output = [];
  const fuzzyTags = new Set();

  if (options.strippedFence) fuzzyTags.add("fuzzy-fence");
  if (options.patchEol && original.lines.some((line) => line.eol) && options.patchEol !== original.defaultEol) {
    fuzzyTags.add("fuzzy-eol");
  }

  let cursor = 0;
  for (const hunk of hunks) {
    const previous = hunk.rows.filter(({ prefix }) => prefix !== "+").map(({ text }) => text);
    const located = locateHunk(original.lines, cursor, hunk, previous, file);
    if (located.matchMode !== "exact") fuzzyTags.add(located.matchMode);
    const start = located.start;
    for (; cursor < start; cursor++) output.push(original.lines[cursor]);
    const eol = original.lines[start]?.eol || original.lines[start - 1]?.eol || original.defaultEol;
    for (const row of hunk.rows) {
      if (row.prefix === "+") {
        const text = located.indentDelta ? applyIndentDeltaToLine(row.text, located.indentDelta) : row.text;
        output.push({ text, eol });
      }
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
  const data = original.bom ? Buffer.concat([BOM, content]) : content;
  const tags = [...fuzzyTags];
  const matchMode = tags.find((t) => t === "fuzzy-indent")
    || tags.find((t) => t === "fuzzy-ws")
    || tags.find((t) => t === "fuzzy-eol")
    || tags.find((t) => t === "fuzzy-fence")
    || tags.find((t) => t === "hashline")
    || "exact";
  return { data, matchMode, fuzzyTags: tags };
}

function applyHunks(bytes, hunks, file) {
  return applyHunksWithMeta(bytes, hunks, file).data;
}

module.exports = { parsePatch, parsePatchWithMeta, applyHunks, applyHunksWithMeta };
