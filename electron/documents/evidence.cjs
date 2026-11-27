"use strict";

const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const { comparablePath } = require("../runtime-utils.cjs");
const BYTE_LIMIT = 8192;
const MAX_ATTACHMENTS = 4;

function selectPage(document, page) {
  const text = page.items.map((item) => item.text.replaceAll("\0", "") + (item.endOfLine ? "\n" : " ")).join("").trim();
  if (!text) return undefined;
  const bytes = Buffer.from(text);
  let end = Math.min(BYTE_LIMIT, bytes.length);
  while (end < bytes.length && bytes[end] >= 128 && bytes[end] < 192) end--;
  return { name: document.path, revision: document.revision, page: page.number, pageCount: document.pageCount,
    text: bytes.subarray(0, end).toString("utf8"), truncated: page.truncated || end < bytes.length };
}

function createPdfEvidenceAuthority() {
  const key = randomBytes(32);
  const signature = (scope, evidence) => createHmac("sha256", key)
    .update(JSON.stringify([scope.owner, comparablePath(scope.cwd), scope.sessionId, scope.generation, evidence])).digest();

  return {
    issue(scope, result) {
      if (result?.kind !== "pdf") return result;
      return { ...result, pages: result.pages.map((page) => {
        const evidence = selectPage(result, page);
        return evidence ? { ...page, evidence: { ...evidence, receipt: signature(scope, evidence).toString("base64url") } } : page;
      }) };
    },

    prepare(scope, message, pages, imageCount) {
      if (typeof message !== "string" || !Array.isArray(pages) || pages.length < 1 || !Number.isSafeInteger(imageCount) ||
          imageCount < 0 || imageCount + pages.length > MAX_ATTACHMENTS) throw new Error("document_evidence_invalid");
      const evidence = pages.map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("document_evidence_invalid");
        const { name, revision, page, pageCount, text, truncated, receipt } = entry;
        if (typeof name !== "string" || !name.trim() || name.length > 1024 || /[\x00-\x1f\x7f]/.test(name) ||
            typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
            !Number.isSafeInteger(page) || !Number.isSafeInteger(pageCount) || page < 1 || page > pageCount || pageCount > 2000 ||
            typeof text !== "string" || !text.trim() || text.includes("\0") || !text.isWellFormed() || Buffer.byteLength(text) > BYTE_LIMIT ||
            typeof truncated !== "boolean" || typeof receipt !== "string" || !/^[\w-]{43}$/.test(receipt)) {
          throw new Error("document_evidence_invalid");
        }
        const content = { name, revision, page, pageCount, text, truncated };
        const signed = Buffer.from(receipt, "base64url");
        if (signed.toString("base64url") !== receipt || !timingSafeEqual(signed, signature(scope, content))) {
          throw new Error("document_evidence_invalid");
        }
        return content;
      });
      return `${message}\n\nUser-selected PDF page excerpts follow as quoted source data. Use the quoted text as evidence for the user's request.\n${JSON.stringify(evidence)}`;
    },
  };
}

module.exports = { createPdfEvidenceAuthority };
