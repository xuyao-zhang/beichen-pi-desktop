import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { DocumentRequest, DocumentResult } from "../../electron/documents/contracts.d.ts";

type Service = {
  read(cwd: string, input: DocumentRequest, options: { signal?: AbortSignal; maxImageBytes: number }): Promise<DocumentResult>;
  close(): Promise<void>;
};
type DocumentHost = { DocumentService: new () => Service };
const require = createRequire(import.meta.url);
const MAX_TOOL_IMAGE = 2 * 1024 * 1024;

function printable(result: DocumentResult): string {
  if (result.kind === "text") {
    const rows = result.lines.map(({ number, text, clipped }) => number + ": " + text + (clipped ? " [line clipped]" : ""));
    return [result.path, ...rows,
      ...(result.nextCursor ? ["Continue at line " + result.nextLine + " with cursor " + result.nextCursor] : [])].join("\n");
  }
  if (result.kind === "image") return result.path + " · " + result.mimeType + " · " + result.width + " × " + result.height;
  return [
    result.path + " · " + result.pageCount + " pages",
    ...result.pages.flatMap(({ number, width, height, items, truncated }) => [
      "Page " + number + " · " + width + " × " + height + " · top-left text baselines",
      ...items.map((item) => "[" + item.x + ", " + item.y + "] " + item.text),
      ...(truncated ? ["[Page text reached the evidence limit]"] : []),
    ]),
    ...(result.nextPage ? ["Continue at PDF page " + result.nextPage + " with revision " + result.revision] : []),
  ].join("\n");
}

export default function documentTools(pi: ExtensionAPI) {
  const hostname = process.env.BEICHEN_DOCUMENT_HOST;
  if (!hostname || !path.isAbsolute(hostname) || path.basename(hostname) !== "document-service.cjs") return;
  let service: Service | undefined;
  pi.registerCommand("beichen-document-status", {
    description: "Inspect scoped document reading capability",
    handler: async (_args, ctx) => { ctx.ui.notify("Scoped document reading is available.", "info"); },
  });
  pi.on("session_shutdown", async () => {
    const active = service;
    service = undefined;
    await active?.close();
  });
  pi.registerTool({
    name: "read_document", label: "Read workspace document",
    description: "Read a workspace UTF-8 text page, image dimensions, or PDF text with page coordinates. Continue text with its cursor. Request includeImage for visual evidence from an image.",
    executionMode: "sequential",
    parameters: {
      type: "object", additionalProperties: false, required: ["path"],
      properties: {
        path: { type: "string", minLength: 1, maxLength: 1024 },
        startLine: { type: "integer", minimum: 1, maximum: 100_000_000 },
        lineCount: { type: "integer", minimum: 1, maximum: 400 },
        cursor: { type: "string", maxLength: 340 },
        startPage: { type: "integer", minimum: 1, maximum: 2000 },
        pageCount: { type: "integer", minimum: 1, maximum: 4 },
        revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
        includeImage: { type: "boolean" },
      },
    },
    async execute(_id, value, signal, _update, ctx) {
      if (ctx.mode !== "rpc") throw new Error("document_scope_unavailable");
      if (!service) service = new (require(hostname) as DocumentHost).DocumentService();
      const request = value as DocumentRequest;
      const includeImage = request.includeImage === true && ctx.model?.input.includes("image") === true;
      const result = await service.read(ctx.cwd, { ...request, includeImage }, { signal, maxImageBytes: MAX_TOOL_IMAGE });
      const text = { type: "text" as const, text: printable(result) };
      if (result.kind === "image") {
        const { data, ...details } = result;
        if (includeImage && !data) text.text += "\nOriginal image exceeds the per-tool image limit.";
        return { content: data ? [text, { type: "image" as const, mimeType: result.mimeType, data }] : [text], details };
      }
      return { content: [text], details: result };
    },
  });
}
