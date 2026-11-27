import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { ChevronLeft, ChevronRight, File, Upload } from "lucide-react";
import type {
  DocumentAttachmentRequest, DocumentPaging, DocumentPdfSource, DocumentPdfSourceRequest, DocumentRequest,
  DocumentResult, ImageDocument, PdfDocumentPage, PdfPageEvidence,
} from "../electron/documents/contracts";
import { pdfPageEvidence } from "./pdfPageEvidence";
import type { Locale } from "./types";
import "./workbenchDocumentPreview.css";

export interface WorkbenchDocumentActions {
  read: (request: DocumentRequest) => Promise<DocumentResult>;
  previewAttachment: (request: DocumentAttachmentRequest) => Promise<DocumentResult>;
  readPdfSource?: (request: DocumentPdfSourceRequest) => Promise<DocumentPdfSource>;
}

export interface WorkbenchDocumentPreviewProps {
  scopeKey: string;
  locale: Locale;
  actions: WorkbenchDocumentActions;
  source?: { path: string; startLine?: number; startPage?: number };
  attachment?: { file: File };
  onAttachPdfPage?: (evidence: PdfPageEvidence) => void;
}

type Selection = { kind: "workspace"; path: string } | { kind: "attachment"; name: string; bytes: ArrayBuffer };
type OpenPage = { selection: Selection; paging: DocumentPaging; earlier: DocumentPaging[]; result: DocumentResult };

const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_POSITIONS = 200;
const ZOOM = [0.5, 0.75, 1, 1.25, 1.5, 2];

const translations = {
  zh: {
    title: "文档预览", chosenFile: "选择附件", path: "工作区文件路径", open: "打开", drop: "也可以拖入一个文件",
    loading: "正在读取…", earlier: "上一页", next: "下一页", page: "页码", zoom: "缩放", jump: "前往",
    evidence: "文本与坐标", preview: "页面预览", noText: "此页的可提取文本为空。", noLines: "所选范围为空。",
    clipped: "已截取该行", truncated: "提取文本达到上限。", rendering: "正在渲染页面…", selectOne: "请选择一个文件。",
    limit: "文件超过预览容量。", stale: "文件已有变化。请重新打开。", canvasLimit: "页面超过渲染容量。可以降低预览缩放。",
    cannotOpen: "无法打开文档。", cannotRender: "无法渲染页面。", invalidText: "这个文件没有可读取的 UTF-8 文本。",
    layers: "PDF 视图", attachPage: "添加本页文本",
  },
  en: {
    title: "Document preview", chosenFile: "Choose attachment", path: "Workspace file path", open: "Open", drop: "Or drop one file here",
    loading: "Reading…", earlier: "Previous page", next: "Next page", page: "Page number", zoom: "Zoom", jump: "Go",
    evidence: "Text and coordinates", preview: "Page preview", noText: "This page has no extractable text.", noLines: "This range is empty.",
    clipped: "Line clipped", truncated: "Text extraction reached its limit.", rendering: "Rendering page…", selectOne: "Choose one file.",
    limit: "This file exceeds the preview limit.", stale: "The file changed. Open it again.", canvasLimit: "This page exceeds the rendering limit. Try a lower preview zoom.",
    cannotOpen: "The document could not be opened.", cannotRender: "The page could not be rendered.", invalidText: "This file has no readable UTF-8 text.",
    layers: "PDF view", attachPage: "Attach page text",
  },
} as const;

type Copy = typeof translations[Locale];

function documentFailure(reason: unknown, copy: Copy, raster = false) {
  const message = reason instanceof Error ? reason.message : "";
  if (message.includes("document_source_changed")) return copy.stale;
  if (message.includes("document_pdf_canvas_limit")) return copy.canvasLimit;
  if (message.includes("document_invalid_text")) return copy.invalidText;
  if (/document_(?:image(?:_dimension)?|pdf(?:_page)?|attachment|text_scan)_limit\b/.test(message)) return copy.limit;
  return raster ? copy.cannotRender : copy.cannotOpen;
}

function imageSource(image: ImageDocument) {
  if (!image.data || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType)) return undefined;
  return "data:" + image.mimeType + ";base64," + image.data;
}

function PdfPagePreview({ selection, result, page, zoom, source, copy }: {
  selection: Selection; result: { path: string; revision: string }; page: PdfDocumentPage; zoom: number;
  source: WorkbenchDocumentActions["readPdfSource"]; copy: Copy;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState("");
  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const controller = new AbortController();
    setState("loading");
    setError("");
    pending.current = pending.current.then(async () => {
      controller.signal.throwIfAborted();
      const [{ drawPdfPage }, bytes] = await Promise.all([
        import("./workbenchPdfRaster"),
        selection.kind === "attachment" ? Promise.resolve(new Uint8Array(selection.bytes)) :
          source?.({ path: result.path, revision: result.revision }).then((expected) => {
            if (expected.path !== result.path || expected.revision !== result.revision) throw new Error("document_source_changed");
            return new Uint8Array(expected.bytes);
          }),
      ]);
      if (!bytes) throw new Error("document_pdf_source_unavailable");
      controller.signal.throwIfAborted();
      await drawPdfPage({ bytes, canvas: surface, page: page.number, zoom, deviceScale: window.devicePixelRatio, signal: controller.signal });
      if (!controller.signal.aborted) setState("ready");
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      surface.width = surface.height = 0;
      setError(documentFailure(reason, copy, true));
      setState("failed");
    });
    return () => {
      controller.abort();
      surface.width = surface.height = 0;
    };
  }, [copy, page.number, result.path, result.revision, selection, source, zoom]);
  return <div className="wb-document-canvas" aria-busy={state === "loading"}>
    {state === "loading" ? <p role="status">{copy.rendering}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    <canvas ref={canvas} width={0} height={0} hidden={state !== "ready"} role="img" aria-label={`${result.path} · ${copy.page} ${page.number}`} />
  </div>;
}

function DocumentPanel({ locale, actions, source, attachment, onAttachPdfPage }: Omit<WorkbenchDocumentPreviewProps, "scopeKey">) {
  const copy = translations[locale];
  const openRequest = useRef(0);
  const binding = useRef(actions);
  const language = useRef(copy);
  binding.current = actions;
  language.current = copy;
  const fileInput = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState(source?.path ?? "");
  const [current, setCurrent] = useState<OpenPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<"evidence" | "page">("evidence");
  const [zoom, setZoom] = useState(1);
  const [jump, setJump] = useState("");

  useEffect(() => () => { openRequest.current++; }, []);

  const load = useCallback(async (selection: Selection, paging: DocumentPaging, earlier: DocumentPaging[], request: number) => {
    try {
      const result = selection.kind === "workspace"
        ? await binding.current.read({ ...paging, path: selection.path })
        : await binding.current.previewAttachment({ ...paging, name: selection.name, bytes: selection.bytes });
      if (openRequest.current !== request) return;
      setCurrent({ selection, paging, earlier, result });
      setJump(result.kind === "pdf" ? String(result.pages[0]?.number ?? "") : "");
    } catch (reason: unknown) {
      if (openRequest.current === request) setError(documentFailure(reason, language.current));
    } finally {
      if (openRequest.current === request) setBusy(false);
    }
  }, []);

  const begin = useCallback(() => {
    const request = ++openRequest.current;
    setBusy(true);
    setError("");
    setCurrent(undefined);
    setView("evidence");
    setZoom(1);
    return request;
  }, []);

  const targetPath = source?.path;
  const targetLine = source?.startLine;
  const targetPage = source?.startPage;
  useEffect(() => {
    if (!targetPath) return;
    setPath(targetPath);
    void load({ kind: "workspace", path: targetPath }, { startLine: targetLine, startPage: targetPage }, [], begin());
  }, [begin, load, targetLine, targetPage, targetPath]);

  const attach = useCallback(async (file: File) => {
    const request = begin();
    try {
      if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("document_attachment_limit");
      const bytes = await file.arrayBuffer();
      if (openRequest.current === request) await load({ kind: "attachment", name: file.name, bytes }, {}, [], request);
    } catch (reason: unknown) {
      if (openRequest.current === request) {
        setError(documentFailure(reason, language.current));
        setBusy(false);
      }
    }
  }, [begin, load]);

  useEffect(() => { if (attachment) void attach(attachment.file); }, [attachment, attach]);

  function drop(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer.files.length !== 1) {
      setError(copy.selectOne);
      return;
    }
    const [file] = Array.from(event.dataTransfer.files);
    if (file) void attach(file);
  }

  function changePage(paging: DocumentPaging, earlier: DocumentPaging[]) {
    if (!current || busy) return;
    setError("");
    setBusy(true);
    void load(current.selection, { ...paging, revision: current.result.revision }, earlier, ++openRequest.current);
  }

  const result = current?.result;
  const pdfPage = result?.kind === "pdf" ? result.pages[0] : undefined;
  const currentPage = pdfPage?.number ?? 0;
  const previousText = result?.kind === "text" ? current?.earlier.at(-1) : undefined;
  const hasPrevious = Boolean(previousText || currentPage > 1);
  const hasNext = result?.kind === "text" ? Boolean(result.nextCursor) : result?.kind === "pdf" && Boolean(result.nextPage);
  const canPreview = Boolean(current?.selection.kind === "attachment" || actions.readPdfSource);
  const requestedPage = Number(jump);
  const image = result?.kind === "image" ? imageSource(result) : undefined;

  return <section className="wb-document-preview" aria-label={copy.title} onDrop={drop}
    onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}>
    <header className="wb-document-toolbar">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!path.trim()) return;
        void load({ kind: "workspace", path }, {}, [], begin());
      }}>
        <label><File size={15} aria-hidden="true" /><input aria-label={copy.path} placeholder={copy.path} maxLength={1024}
          value={path} onChange={(event) => setPath(event.currentTarget.value)} /></label>
        <button type="submit" disabled={!path.trim()}>{copy.open}</button>
      </form>
      <input type="file" ref={fileInput} hidden onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void attach(file);
      }} />
      <button type="button" onClick={() => fileInput.current?.click()}><Upload size={14} aria-hidden="true" />{copy.chosenFile}</button>
    </header>
    {error ? <p className="wb-document-error" role="alert">{error}</p> : null}
    {busy ? <p className="wb-document-status" role="status">{copy.loading}</p> : null}
    {!result && !busy && !error ? <p className="wb-document-status">{copy.drop}</p> : null}
    {result && current ? <>
      <div className="wb-document-location">
        <strong title={result.path}>{result.path}</strong>
        {result.kind === "image" ? <span>{result.width} × {result.height}</span> : null}
        {result.kind === "pdf" ? <form onSubmit={(event) => {
          event.preventDefault();
          if (Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= result.pageCount)
            changePage({ startPage: requestedPage }, []);
        }}>
          <input type="number" min={1} max={result.pageCount} value={jump} aria-label={copy.page}
            onChange={(event) => setJump(event.currentTarget.value)} />
          <span> / {result.pageCount}</span>
          <button type="submit" disabled={busy || !Number.isSafeInteger(requestedPage) || requestedPage < 1 ||
            requestedPage > result.pageCount || requestedPage === currentPage}>{copy.jump}</button>
        </form> : null}
        {result.kind !== "image" ? <div className="wb-document-pagination">
          <button type="button" aria-label={copy.earlier} title={copy.earlier} disabled={busy || !hasPrevious} onClick={() => {
            if (result.kind === "pdf") changePage({ startPage: currentPage - 1 }, []);
            else if (previousText) changePage(previousText, current.earlier.slice(0, -1));
          }}><ChevronLeft size={15} /></button>
          <button type="button" aria-label={copy.next} title={copy.next} disabled={busy || !hasNext} onClick={() => {
            if (result.kind === "pdf" && result.nextPage) changePage({ startPage: result.nextPage }, []);
            else if (result.kind === "text" && result.nextCursor)
              changePage({ cursor: result.nextCursor }, [...current.earlier.slice(-(MAX_TEXT_POSITIONS - 1)), current.paging]);
          }}><ChevronRight size={15} /></button>
        </div> : null}
      </div>
      {result.kind === "text" ? <div className="wb-document-text">
        {result.lines.length ? <ol>{result.lines.map((line) => <li key={line.number}>
          <span className="wb-document-line-number" aria-label={String(line.number)}>{line.number}</span>
          <code>{line.text}{line.clipped ? <span title={copy.clipped}> …</span> : null}</code>
        </li>)}</ol> : <p>{copy.noLines}</p>}
      </div> : null}
      {result.kind === "image" && image ? <div className="wb-document-image">
        <img src={image} alt={result.path} draggable={false} />
      </div> : null}
      {result.kind === "pdf" && pdfPage ? <>
        {onAttachPdfPage && pdfPage.items.some(({ text }) => text.trim()) ? <div className="wb-document-pdf-controls">
          <button type="button" disabled={busy} onClick={() => { const evidence = pdfPageEvidence(result, pdfPage); if (evidence) onAttachPdfPage(evidence); }}>
            {copy.attachPage}
          </button>
        </div> : null}
        {canPreview ? <div className="wb-document-pdf-controls" role="group" aria-label={copy.layers}>
          <button type="button" aria-pressed={view === "evidence"} onClick={() => setView("evidence")}>{copy.evidence}</button>
          <button type="button" aria-pressed={view === "page"} onClick={() => setView("page")}>{copy.preview}</button>
          {view === "page" ? <label>{copy.zoom} <select value={zoom} onChange={(event) => setZoom(Number(event.currentTarget.value))}>
            {ZOOM.map((size) => <option value={size} key={size}>{size * 100}%</option>)}
          </select></label> : null}
        </div> : null}
        {view === "page" && canPreview ? <PdfPagePreview selection={current.selection} result={result} page={pdfPage}
          zoom={zoom} source={actions.readPdfSource} copy={copy} /> : <div className="wb-document-evidence">
          {pdfPage.items.length ? <ol>{pdfPage.items.map((item, index) => <li key={index}>
            <code>{item.x}, {item.y}</code><span dir="auto">{item.text}</span>
          </li>)}</ol> : <p>{copy.noText}</p>}
          {pdfPage.truncated ? <p>{copy.truncated}</p> : null}
        </div>}
      </> : null}
    </> : null}
  </section>;
}

export function WorkbenchDocumentPreview({ scopeKey, ...props }: WorkbenchDocumentPreviewProps) {
  return <DocumentPanel key={scopeKey} {...props} />;
}
