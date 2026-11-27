import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);
const MAX_ITEMS = 420;
const MAX_PAGE_TEXT = 12_000;
const MAX_TEXT = 24_000;
const MAX_PAGES = 2000;
const issue = (code) => new Error("document_" + code);

const denyExternalIo = async () => { throw issue("pdf_external_io_denied"); };
Object.defineProperty(globalThis, "fetch", { value: denyExternalIo, configurable: false, writable: false });
Object.defineProperty(globalThis, "eval", { value: () => { throw issue("pdf_eval_denied"); }, configurable: false, writable: false });

const installed = path.dirname(require.resolve("pdfjs-dist/package.json"));
const assets = Object.freeze({ cMapUrl: path.join(installed, "cmaps"), standardFontDataUrl: path.join(installed, "standard_fonts") });

class LocalPdfAssets {
  async fetch({ kind, filename }) {
    const root = assets[kind];
    if (!root || typeof filename !== "string" || !/^[a-zA-Z0-9_-]+\.(?:bcmap|pfb|ttf|otf)$/i.test(filename) || filename.length > 120) {
      throw issue("pdf_external_io_denied");
    }
    const file = path.join(root, filename);
    const [info, physical] = await Promise.all([fs.lstat(file), fs.realpath(file)]);
    if (!info.isFile() || info.isSymbolicLink() || physical !== file || info.size > 2 * 1024 * 1024) throw issue("pdf_asset_unavailable");
    return new Uint8Array(await fs.readFile(file));
  }
}

function round(value) { return Math.round(value * 1000) / 1000; }

async function pageText(page, api, budget) {
  const viewport = page.getViewport({ scale: 1 });
  if (![viewport.width, viewport.height].every((value) => Number.isFinite(value) && value > 0 && value <= 200_000)) {
    throw issue("pdf_geometry_invalid");
  }
  const stream = page.streamTextContent({ includeMarkedContent: false, disableNormalization: true });
  const reader = stream.getReader();
  let read = 0;
  let ended = false;
  let truncated = false;
  const items = [];
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) { ended = true; break; }
      for (const item of part.value.items) {
        if (!item.str) continue;
        const left = Math.min(MAX_PAGE_TEXT, budget) - read;
        if (items.length >= MAX_ITEMS || left <= 0) { truncated = true; break; }
        const matrix = api.Util.transform(viewport.transform, item.transform);
        const text = item.str.slice(0, left).replace(/[\uD800-\uDBFF]$/, "");
        const measured = [matrix[4], matrix[5], item.width, item.height, Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI];
        if (!measured.every((value) => typeof value === "number" && Number.isFinite(value))) { truncated = true; break; }
        const [x, y, width, height, rotation] = measured.map(round);
        if (text) items.push({ text, x, y, width, height, rotation, direction: item.dir, endOfLine: Boolean(item.hasEOL) });
        read += text.length;
        if (text.length < item.str.length) { truncated = true; break; }
      }
      if (truncated) break;
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {});
    reader.releaseLock();
    page.cleanup();
  }
  return { number: page.pageNumber, width: round(viewport.width), height: round(viewport.height), items, truncated, consumed: read };
}

async function main() {
  const api = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { bytes, startPage, pageCount } = workerData;
  const load = api.getDocument({
    data: bytes, cMapUrl: pathToFileURL(assets.cMapUrl + path.sep).href,
    standardFontDataUrl: pathToFileURL(assets.standardFontDataUrl + path.sep).href,
    BinaryDataFactory: LocalPdfAssets, disableAutoFetch: true, disableRange: true, disableStream: true, useWorkerFetch: false,
    useSystemFonts: false, disableFontFace: true, enableXfa: false, useWasm: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, stopAtErrors: true, verbosity: api.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await load.promise;
    if (!Number.isInteger(doc.numPages) || doc.numPages < 1 || doc.numPages > MAX_PAGES) throw issue("pdf_page_limit");
    if (startPage > doc.numPages) throw issue("page_outside_document");
    const pages = [];
    let left = MAX_TEXT;
    let number = startPage;
    while (number <= doc.numPages && pages.length < pageCount && left > 0) {
      const { consumed, ...page } = await pageText(await doc.getPage(number), api, left);
      pages.push(page);
      left -= consumed;
      number++;
    }
    return { pageCount: doc.numPages, pages, ...(number <= doc.numPages ? { nextPage: number } : {}) };
  } finally {
    await load.destroy().catch(() => {});
  }
}

main().then((result) => parentPort.postMessage({ result }), (error) => {
  const code = error?.name === "PasswordException" ? "document_pdf_password_required" :
    /^document_[a-z_]+$/.test(error?.message ?? "") ? error.message : "document_pdf_invalid";
  parentPort.postMessage({ issue: code });
});
