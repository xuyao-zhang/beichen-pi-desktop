"use strict";

const path = require("node:path");
const { workspaceSource, attachmentSource, issue } = require("./scope.cjs");
const { textPage, makeCursorCodec } = require("./text.cjs");
const { imageKind, imageDimensions, MAX_IMAGE } = require("./image.cjs");
const { PdfExtractor, MAX_PDF } = require("./pdf.cjs");
const { attachUniversalPaths, estimateTokens } = require("./universal.cjs");

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp)$/i;
const PDF_MAGIC = Buffer.from("%PDF-");

function acceptedOptions(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw issue("request_invalid");
  if (input.revision !== undefined && (typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision))) {
    throw issue("request_invalid");
  }
  if (input.includeImage !== undefined && typeof input.includeImage !== "boolean") throw issue("request_invalid");
  return input;
}

class DocumentService {
  constructor() {
    this.pdf = new PdfExtractor();
    this.cursors = makeCursorCodec();
    this.controller = new AbortController();
    this.pending = new Set();
  }

  signal(signal) {
    const effective = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
    effective.throwIfAborted();
    return effective;
  }

  read(cwd, input, { signal, maxImageBytes = MAX_IMAGE } = {}) {
    return this.track(async () => {
      const options = acceptedOptions(input);
      const bounded = this.signal(signal);
      const source = await workspaceSource(cwd, options.path, bounded);
      try {
        return await this.inspect(source, options, bounded, maxImageBytes);
      } finally {
        await source.close();
      }
    });
  }

  previewAttachment(input, { signal } = {}) {
    return this.track(() => {
      const options = acceptedOptions(input);
      return this.inspect(attachmentSource(options, MAX_PDF), options, this.signal(signal));
    });
  }

  readPdfSource(cwd, input, { signal } = {}) {
    return this.track(async () => {
      const options = acceptedOptions(input);
      if (!options.revision) throw issue("request_invalid");
      const bounded = this.signal(signal);
      const source = await workspaceSource(cwd, options.path, bounded);
      try {
        if (options.revision !== source.revision) throw issue("source_changed");
        if (source.size > MAX_PDF) throw issue("pdf_limit");
        if ((await source.readAt(0, 1024)).indexOf(PDF_MAGIC) < 0) throw issue("pdf_invalid");
        const bytes = await source.readAt(0, source.size);
        await source.verify();
        bounded.throwIfAborted();
        return { path: source.path, revision: source.revision, bytes };
      } finally {
        await source.close();
      }
    });
  }

  attachUniversal(cwd, input, { signal, allowedPaths } = {}) {
    return this.track(async () => {
      if (!input || typeof input !== "object" || Array.isArray(input) || !Array.isArray(input.paths)) {
        throw issue("request_invalid");
      }
      const bounded = this.signal(signal);
      return attachUniversalPaths(input.paths, {
        workspaceRoot: cwd,
        allowedPaths,
        pdfExtractor: this.pdf,
        signal: bounded,
      });
    });
  }

  estimateTokens(input) {
    if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
      throw issue("request_invalid");
    }
    return { tokens: estimateTokens(input ?? {}) };
  }

  track(action) {
    if (this.controller.signal.aborted || this.pending.size >= 8) return Promise.reject(issue("busy"));
    const work = Promise.resolve().then(action);
    this.pending.add(work);
    return work.finally(() => this.pending.delete(work));
  }

  async inspect(source, input, signal, maxImageBytes = MAX_IMAGE) {
    if (input.revision && input.revision !== source.revision) throw issue("source_changed");
    const prefix = await source.readAt(0, 1024);
    const mime = imageKind(prefix);
    const isPdf = prefix.indexOf(PDF_MAGIC) >= 0;
    const basic = { path: source.path, revision: source.revision, bytes: source.size };
    let result;
    if (mime) {
      if (source.size > MAX_IMAGE) throw issue("image_limit");
      const bytes = await source.readAt(0, source.size);
      const dimension = imageDimensions(mime, bytes);
      result = { kind: "image", ...basic, mimeType: mime, ...dimension,
        ...(input.includeImage !== false && bytes.length <= maxImageBytes ? { data: bytes.toString("base64") } : {}) };
    } else if (isPdf) {
      if (source.size > MAX_PDF) throw issue("pdf_limit");
      const bytes = await source.readAt(0, source.size);
      await source.verify();
      result = { kind: "pdf", ...basic, ...(await this.pdf.read(bytes, input, signal)), coordinates: "top-left-baseline" };
    } else {
      if (path.extname(source.path).toLowerCase() === ".pdf") throw issue("pdf_invalid");
      if (IMAGE_EXTENSION.test(source.path)) throw issue("image_invalid");
      result = await textPage(source, input, this.cursors, signal);
    }
    await source.verify();
    signal.throwIfAborted();
    return result;
  }

  close() {
    return this.closing ??= (async () => {
      this.controller.abort();
      await Promise.allSettled(this.pending);
      await this.pdf.close();
    })();
  }
}

module.exports = { DocumentService };
