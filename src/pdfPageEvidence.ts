import type { PdfDocument, PdfDocumentPage, PdfPageEvidence } from "../electron/documents/contracts";

const limit = 8192;

export function pdfPageEvidence(document: PdfDocument, page: PdfDocumentPage): PdfPageEvidence | undefined {
  const text = page.items.map((item) => item.text.replaceAll("\0", "") + (item.endOfLine ? "\n" : " ")).join("").trim();
  if (!text) return undefined;
  const bytes = new TextEncoder().encode(text);
  let end = Math.min(limit, bytes.length);
  while (end < bytes.length && bytes[end] >= 128 && bytes[end] < 192) end--;
  return { name: document.path, page: page.number, pageCount: document.pageCount, revision: document.revision,
    text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: page.truncated || end < bytes.length };
}
