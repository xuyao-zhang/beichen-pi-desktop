"use strict";

const { createHash } = require("node:crypto");

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const HASHLINE_ANCHOR_RE = /^L?(\d+)#([a-f0-9]{4})$/i;

/**
 * Computes a short 4-hex-char deterministic SHA-256 content hash for a single line
 * (ignoring trailing \r so Windows CRLF and Unix LF produce identical anchors).
 */
function computeLineHash(lineText) {
  const normalized = String(lineText ?? "").replace(/\r$/, "");
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 4);
}

function splitLinesPreservingEol(text) {
  const lines = [];
  let start = 0;
  for (const ending of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ text: text.slice(start, ending.index), eol: ending[0] });
    start = ending.index + ending[0].length;
  }
  if (start < text.length) lines.push({ text: text.slice(start), eol: "" });
  const defaultEol = lines.find(({ eol }) => eol)?.eol || "\n";
  const finalEol = lines.at(-1)?.eol ?? "";
  return { lines, defaultEol, finalEol };
}

/**
 * Formats file text with short content-hash line anchors (`L42#a3f1 | <line>`).
 */
function formatHashlines(text) {
  const { lines } = splitLinesPreservingEol(String(text ?? ""));
  return lines
    .map((line, index) => `L${index + 1}#${computeLineHash(line.text)} | ${line.text}`)
    .join("\n");
}

/**
 * Parses a hashline anchor such as `L42#a3f1` or `42#a3f1`.
 */
function parseHashlineAnchor(raw) {
  if (typeof raw !== "string") return null;
  const match = HASHLINE_ANCHOR_RE.exec(raw.trim());
  if (!match) return null;
  const line = Number(match[1]);
  if (!Number.isSafeInteger(line) || line < 1) return null;
  return { line, hash: match[2].toLowerCase() };
}

/**
 * Resolves a hashline anchor against an array of `{ text }` or `string` lines.
 * - Direct hit at `anchor.line - 1` when hash matches.
 * - Relocated hit ONLY when the content hash matches strictly 1 line (`matches === 1`).
 * - Fail-closed on `0` or `>= 2` matches.
 */
function resolveHashlineAnchor(lines, anchorInput, minIndex = 0) {
  const anchor = typeof anchorInput === "string" ? parseHashlineAnchor(anchorInput) : anchorInput;
  if (!anchor) return { ok: false, error: "invalid_anchor" };

  const textAt = (idx) => (typeof lines[idx] === "string" ? lines[idx] : lines[idx]?.text ?? "");
  const directIdx = anchor.line - 1;
  if (directIdx >= minIndex && directIdx < lines.length && computeLineHash(textAt(directIdx)) === anchor.hash) {
    return { ok: true, index: directIdx, relocated: false, matchMode: "hashline" };
  }

  const candidates = [];
  for (let i = Math.max(0, minIndex); i < lines.length; i++) {
    if (computeLineHash(textAt(i)) === anchor.hash) {
      candidates.push(i);
    }
  }
  if (candidates.length === 1) {
    return { ok: true, index: candidates[0], relocated: true, matchMode: "hashline" };
  }
  if (candidates.length > 1) {
    return { ok: false, error: "ambiguous_anchor", matches: candidates.length };
  }
  return { ok: false, error: "anchor_not_found" };
}

/**
 * Applies hash-anchored line replacements while verifying pre-image hashes and
 * preserving UTF-8 BOM and original file line endings.
 */
function applyHashlineEdits(bytesOrText, edits) {
  const rawBuffer = Buffer.isBuffer(bytesOrText) ? bytesOrText : Buffer.from(String(bytesOrText ?? ""), "utf8");
  const beforeSha = createHash("sha256").update(rawBuffer).digest("hex");
  const bom = rawBuffer.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) ? UTF8_BOM : Buffer.alloc(0);
  const text = rawBuffer.subarray(bom.length).toString("utf8");
  const { lines, defaultEol, finalEol } = splitLinesPreservingEol(text);

  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error("At least one hashline edit is required.");
  }

  const resolved = [];
  for (const edit of edits) {
    const startRes = resolveHashlineAnchor(lines, edit.anchor);
    if (!startRes.ok) {
      throw new Error(`Hashline anchor failed (${startRes.error}): ${edit.anchor}`);
    }
    let endIdx = startRes.index;
    if (edit.endAnchor) {
      const endRes = resolveHashlineAnchor(lines, edit.endAnchor, startRes.index);
      if (!endRes.ok || endRes.index < startRes.index) {
        throw new Error(`Hashline endAnchor failed (${endRes.error || "invalid_range"}): ${edit.endAnchor}`);
      }
      endIdx = endRes.index;
    }
    const replacementLines = edit.newText === ""
      ? []
      : String(edit.newText).replace(/\r\n/g, "\n").split("\n");
    resolved.push({ start: startRes.index, end: endIdx, replacementLines });
  }

  resolved.sort((a, b) => a.start - b.start);
  for (let i = 1; i < resolved.length; i++) {
    if (resolved[i - 1].end >= resolved[i].start) {
      throw new Error("Overlapping hashline edit ranges.");
    }
  }

  const output = [];
  let cursor = 0;
  for (const op of resolved) {
    for (; cursor < op.start; cursor++) output.push(lines[cursor]);
    const eol = lines[op.start]?.eol || lines[op.start - 1]?.eol || defaultEol;
    for (const row of op.replacementLines) {
      output.push({ text: row, eol });
    }
    cursor = op.end + 1;
  }
  for (; cursor < lines.length; cursor++) output.push(lines[cursor]);

  const rendered = output
    .map(({ text: rowText, eol }, index) =>
      rowText + (index === output.length - 1 ? (finalEol ? (eol || finalEol) : "") : (eol || defaultEol)),
    )
    .join("");
  const data = Buffer.concat([bom, Buffer.from(rendered, "utf8")]);
  const afterSha = createHash("sha256").update(data).digest("hex");

  return { data, beforeSha, afterSha, matchMode: "hashline" };
}

module.exports = {
  computeLineHash,
  formatHashlines,
  parseHashlineAnchor,
  resolveHashlineAnchor,
  applyHashlineEdits,
};
