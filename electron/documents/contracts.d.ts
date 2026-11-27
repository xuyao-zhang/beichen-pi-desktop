export interface DocumentPaging {
  startLine?: number;
  lineCount?: number;
  cursor?: string;
  startPage?: number;
  pageCount?: number;
  revision?: string;
  includeImage?: boolean;
}

export type DocumentRequest = DocumentPaging & { path: string };
export type DocumentAttachmentRequest = DocumentPaging & { name: string; bytes: Uint8Array | ArrayBuffer };
export interface DocumentPdfSourceRequest { path: string; revision: string }
export interface DocumentPdfSource extends DocumentPdfSourceRequest { bytes: Uint8Array }

interface DocumentBase { path: string; bytes: number; revision: string }
export type TextDocumentPage = DocumentBase & {
  kind: "text"; firstLine: number; lines: { number: number; text: string; clipped?: boolean }[];
  nextLine?: number; nextCursor?: string;
};
export type ImageDocument = DocumentBase & {
  kind: "image"; mimeType: "image/png" | "image/jpeg" | "image/webp"; width: number; height: number; data?: string;
};
export interface PdfTextItem {
  text: string; x: number; y: number; width: number; height: number; rotation: number; direction: string; endOfLine: boolean;
}
export interface PdfDocumentPage { number: number; width: number; height: number; items: PdfTextItem[]; truncated: boolean; evidence?: PdfPageEvidence }
export interface PdfPageEvidence { name: string; page: number; pageCount: number; revision: string; text: string; truncated: boolean; receipt: string }
export type PdfDocument = DocumentBase & {
  kind: "pdf"; pageCount: number; pages: PdfDocumentPage[]; nextPage?: number; coordinates: "top-left-baseline";
};
export type DocumentResult = TextDocumentPage | ImageDocument | PdfDocument;
