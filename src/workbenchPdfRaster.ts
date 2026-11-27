import { AnnotationMode, getDocument, PDFWorker, VerbosityLevel } from "pdfjs-dist";
import PdfWorkerPort from "pdfjs-dist/build/pdf.worker.min.mjs?worker";

const localAssets = import.meta.glob<string>([
  "../node_modules/pdfjs-dist/cmaps/*.bcmap",
  "../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf,otf}",
], { query: "?url&inline", import: "default", eager: true });
const assets = new Map(Object.entries(localAssets).map(([name, data]) => [name.split("/").slice(-2).join("/"), data]));

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_PIXELS = 8_000_000;
const MAX_OUTPUT_EDGE = 4096;
const MAX_SCRATCH_PIXELS = 16_000_000;
const MAX_EMBEDDED_IMAGE_PIXELS = 16_000_000;
const MAX_RENDER_MS = 15_000;

class BundledPdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const folder = kind === "cMapUrl" ? "cmaps" : kind === "standardFontDataUrl" ? "standard_fonts" : undefined;
    const data = folder && assets.get(folder + "/" + filename);
    if (!data?.startsWith("data:") || !data.includes(";base64,")) throw new Error("document_pdf_asset_unavailable");
    return Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (character) => character.charCodeAt(0));
  }
}

interface CachedCanvas { canvas: HTMLCanvasElement | null; context: CanvasRenderingContext2D | null }

class BoundedPdfCanvases {
  private pixels = 0;
  private entries = new Map<HTMLCanvasElement, number>();

  create(width: number, height: number) {
    const canvas = document.createElement("canvas");
    this.reset({ canvas }, width, height);
    const context = canvas.getContext("2d", { willReadFrequently: false });
    return { canvas, context };
  }

  reset({ canvas }: Pick<CachedCanvas, "canvas">, width: number, height: number) {
    const area = width * height;
    if (!canvas || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > MAX_OUTPUT_EDGE || height > MAX_OUTPUT_EDGE ||
        this.pixels - (this.entries.get(canvas) ?? 0) + area > MAX_SCRATCH_PIXELS) {
      throw new Error("document_pdf_canvas_limit");
    }
    this.pixels += area - (this.entries.get(canvas) ?? 0);
    this.entries.set(canvas, area);
    canvas.width = width;
    canvas.height = height;
  }

  destroy(entry: CachedCanvas) {
    if (entry.canvas) this.release(entry.canvas);
    entry.canvas = null;
    entry.context = null;
  }

  getNoAlphaContext(canvas: HTMLCanvasElement) {
    return canvas.getContext("2d", { alpha: false, willReadFrequently: false });
  }

  private release(canvas: HTMLCanvasElement) {
    this.pixels -= this.entries.get(canvas) ?? 0;
    this.entries.delete(canvas);
    canvas.width = canvas.height = 0;
  }

  close() { for (const canvas of this.entries.keys()) this.release(canvas); }
}

interface DrawPdfPage {
  bytes: Uint8Array<ArrayBuffer>;
  canvas: HTMLCanvasElement;
  page: number;
  zoom: number;
  deviceScale: number;
  signal: AbortSignal;
}

let rendering = 0;

export async function drawPdfPage({ bytes, canvas, page, zoom, deviceScale, signal }: DrawPdfPage) {
  signal.throwIfAborted();
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_BYTES ||
      !Number.isSafeInteger(page) || page < 1 || page > 2000 || !Number.isFinite(zoom) || zoom < 0.5 || zoom > 2 ||
      !Number.isFinite(deviceScale) || deviceScale <= 0) throw new Error("document_pdf_render_invalid");
  if (rendering >= 2) throw new Error("document_pdf_busy");
  rendering++;
  const deadline = new AbortController();
  const abort = AbortSignal.any([signal, deadline.signal]);
  let onAbort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(abort.reason);
    abort.addEventListener("abort", onAbort, { once: true });
  });
  const race = <T,>(pending: Promise<T>) => Promise.race([pending, stopped]);
  const timer = window.setTimeout(() => deadline.abort(new Error("document_pdf_render_timeout")), MAX_RENDER_MS);
  let port: Worker | undefined;
  let worker: PDFWorker | undefined;
  let loading: ReturnType<typeof getDocument> | undefined;
  let drawing: { cancel(): void } | undefined;
  const usesCanvases: BoundedPdfCanvases[] = [];
  try {
    port = new PdfWorkerPort({ name: "beichen-pdf-preview" });
    worker = PDFWorker.create({ port, verbosity: VerbosityLevel.ERRORS });
    loading = getDocument({
      data: bytes.slice(), worker, CanvasFactory: class extends BoundedPdfCanvases {
        constructor() { super(); usesCanvases.push(this); }
      },
      BinaryDataFactory: BundledPdfAssets, cMapUrl: "bundled/cmaps/", standardFontDataUrl: "bundled/fonts/",
      useWorkerFetch: false, useSystemFonts: false, disableFontFace: true, useWasm: false, enableXfa: false,
      disableAutoFetch: true, disableRange: true, disableStream: true, disableWorkerRendering: true,
      isOffscreenCanvasSupported: false, isImageDecoderSupported: false, maxImageSize: MAX_EMBEDDED_IMAGE_PIXELS,
      stopAtErrors: true, enableHWA: true, verbosity: VerbosityLevel.ERRORS,
    });
    const doc = await race(loading.promise);
    if (doc.numPages > 2000 || page > doc.numPages) throw new Error("document_pdf_render_invalid");
    const source = await race(doc.getPage(page));
    const viewport = source.getViewport({ scale: zoom });
    const width = Math.ceil(viewport.width * deviceScale);
    const height = Math.ceil(viewport.height * deviceScale);
    if (![width, height].every((size) => Number.isSafeInteger(size) && size >= 1 && size <= MAX_OUTPUT_EDGE) ||
        width * height > MAX_OUTPUT_PIXELS) throw new Error("document_pdf_canvas_limit");
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = viewport.width + "px";
    canvas.style.height = viewport.height + "px";
    const task = source.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE,
      transform: [deviceScale, 0, 0, deviceScale, 0, 0] });
    drawing = task;
    await race(task.promise);
    drawing = undefined;
    return { width, height };
  } catch (error) {
    if (abort.aborted) throw abort.reason;
    if (error instanceof Error && /^document_[a-z_]+$/.test(error.message)) throw error;
    const message = typeof error === "object" && error && "message" in error ? error.message : undefined;
    if (typeof message === "string" && message.includes("Image exceeded maximum allowed size")) throw new Error("document_pdf_canvas_limit");
    throw new Error("document_pdf_render_failed");
  } finally {
    window.clearTimeout(timer);
    abort.removeEventListener("abort", onAbort);
    drawing?.cancel();
    if (loading) {
      let grace = 0;
      await Promise.race([loading.destroy().catch(() => {}), new Promise<void>((resolve) => { grace = window.setTimeout(resolve, 300); })]);
      window.clearTimeout(grace);
    }
    worker?.destroy();
    port?.terminate();
    for (const factory of usesCanvases) factory.close();
    rendering--;
  }
}
