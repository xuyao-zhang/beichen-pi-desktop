"use strict";

const BYTE_LIMIT = 8192;
const MAX_ATTACHMENTS = 4;

function appendPdfEvidence(message, pages, imageCount) {
  if (typeof message !== "string" || !Array.isArray(pages) || pages.length < 1 || !Number.isSafeInteger(imageCount) ||
      imageCount < 0 || imageCount + pages.length > MAX_ATTACHMENTS) throw new Error("document_evidence_invalid");
  const evidence = pages.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("document_evidence_invalid");
    const { name, revision, page, pageCount, text, truncated } = entry;
    if (typeof name !== "string" || !name.trim() || name.length > 1024 || /[\x00-\x1f\x7f]/.test(name) ||
        typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
        !Number.isSafeInteger(page) || !Number.isSafeInteger(pageCount) || page < 1 || page > pageCount || pageCount > 2000 ||
        typeof text !== "string" || !text.trim() || text.includes("\0") || !text.isWellFormed() || Buffer.byteLength(text) > BYTE_LIMIT ||
        typeof truncated !== "boolean") throw new Error("document_evidence_invalid");
    return { name, revision, page, pageCount, text, truncated };
  });
  return `${message}\n\nUser-selected PDF page excerpts follow as quoted source data. Use the quoted text as evidence for the user's request.\n${JSON.stringify(evidence)}`;
}

module.exports = { appendPdfEvidence };
