import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { DocumentService } from "../electron/documents/document-service.cjs";
import { registerDocumentIpc } from "../electron/documents/ipc.cjs";

const base = fileURLToPath(new URL("..", import.meta.url));
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAMDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AAHgNP//Z", "base64");
const webp = Buffer.from("UklGRj4AAABXRUJQVlA4IDIAAADwAQCdASoDAAIAAIAOJaACdLoB+AAEyAAA/hMf/AnfhTXwpr/gTv/unr2nr2nr+kgAAA==", "base64");

function pngFixture(width = 3, height = 2) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const chunk = (name, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const payload = Buffer.concat([Buffer.from(name), data]);
    const integrity = Buffer.alloc(4);
    integrity.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, integrity]);
  };
  // Each scanline starts with PNG's unfiltered byte followed by RGB pixels.
  const raster = Buffer.alloc(20, 0x40);
  raster[0] = 0; raster[10] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(raster)), chunk("IEND", Buffer.alloc(0))]);
}

function makePdf(url = "http://127.0.0.1:9/unreachable") {
  function stream(contents) {
    return "<< /Length " + Buffer.byteLength(contents, "latin1") + " >>\nstream\n" + contents + "\nendstream";
  }
  const cmap = [
    "/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /FixtureUCS def", "/CMapType 2 def", "1 begincodespacerange", "<0000> <FFFF>", "endcodespacerange",
    "2 beginbfchar", "<0001> <4E2D>", "<0002> <6587>", "endbfchar",
    "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 11 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 160] /Resources << /Font << /F1 5 0 R >> >> /Contents 9 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 160] /Rotate 90 /Resources << /Font << /F2 6 0 R >> >> /Contents 10 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /FixtureCID /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FixtureCID /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> " +
      "/FontDescriptor << /Type /FontDescriptor /FontName /FixtureCID /Flags 4 /FontBBox [0 -200 1000 800] /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /ItalicAngle 0 >> /DW 1000 /CIDToGIDMap /Identity >>",
    stream(cmap),
    stream("BT /F1 12 Tf 10 90 Td <436166e9> Tj ET"),
    stream("BT /F2 12 Tf 12 70 Td <00010002> Tj ET"),
    "<< /S /URI /URI (" + url + ") >>",
  ];
  const prefix = "%PDF-1.7\n%\xF0\xF1\xF2\xF3\n";
  let output = prefix;
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(Buffer.byteLength(output, "latin1")).padStart(10, "0") + " 00000 n \n");
    output += String(index + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  const start = Buffer.byteLength(output, "latin1");
  output += "xref\n0 " + (objects.length + 1) + "\n" + offsets.join("") +
    "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n";
  return Buffer.from(output, "latin1");
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-documents-test-"));
  const cwd = path.join(root, "project");
  const outside = path.join(root, "outside");
  const agentDir = path.join(root, "agent");
  await Promise.all([cwd, outside, agentDir].map((dir) => fs.mkdir(dir)));
  const documents = new DocumentService();
  t.after(async () => {
    await documents.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, outside, agentDir, documents };
}

test("paged multilingual UTF-8 has exact actual line numbers, clipped lines and unsigned cursor rejection", async (t) => {
  const f = await fixture(t);
  const pathName = path.join(f.cwd, "large.txt");
  const lines = Array.from({ length: 1600 }, (_, index) => "内容 " + (index + 1) + " 🧪 Café");
  lines[17] = "读".repeat(2500);
  const original = "\ufeff" + lines.map((item, index) => item + (index % 3 === 0 ? "\r\n" : index % 3 === 1 ? "\n" : "\r")).join("");
  await fs.writeFile(pathName, original);
  const first = await f.documents.read(f.cwd, { path: pathName, lineCount: 20 });
  assert.equal(first.kind, "text");
  assert.equal(first.lines.length, 20);
  assert.deepEqual(first.lines[0], { number: 1, text: lines[0] });
  assert.equal(first.lines[17].clipped, true);
  assert.match(first.lines[17].text, /^读+$/);
  assert.equal(first.nextLine, 21);
  const next = await f.documents.read(f.cwd, { path: "large.txt", lineCount: 27, cursor: first.nextCursor, revision: first.revision });
  assert.deepEqual(next.lines.map((entry) => entry.text), lines.slice(20, 47));
  assert.equal(next.lines[0].number, 21);
  const late = await f.documents.read(f.cwd, { path: "large.txt", startLine: 1599, lineCount: 5 });
  assert.deepEqual(late.lines.map((entry) => entry.text), lines.slice(1598));
  assert.equal(late.nextLine, undefined);
  await assert.rejects(f.documents.read(f.cwd, { path: "large.txt", cursor: first.nextCursor.slice(0, -2) + "xx" }), /document_cursor_invalid/);
  await fs.appendFile(pathName, "independent edit");
  await assert.rejects(f.documents.read(f.cwd, { path: "large.txt", cursor: first.nextCursor }), /document_source_changed/);
});

test("PNG JPEG and WebP dimensions are validated while source image bytes are unchanged", async (t) => {
  const f = await fixture(t);
  for (const [name, bytes, mime] of [["png", pngFixture(), "image/png"], ["jpg", jpeg, "image/jpeg"], ["webp", webp, "image/webp"]]) {
    const file = "fixture." + name;
    await fs.writeFile(path.join(f.cwd, file), bytes);
    const result = await f.documents.read(f.cwd, { path: file });
    assert.equal(result.kind, "image");
    assert.equal(result.mimeType, mime);
    assert.equal(result.width, 3);
    assert.equal(result.height, 2);
    assert.deepEqual(Buffer.from(result.data, "base64"), bytes);
    const metadata = await f.documents.read(f.cwd, { path: file, includeImage: false });
    assert.equal(metadata.data, undefined);
  }
  await fs.writeFile(path.join(f.cwd, "large.png"), pngFixture(20_000, 2));
  await assert.rejects(f.documents.read(f.cwd, { path: "large.png" }), /document_image_dimension_limit/);
  const damaged = pngFixture();
  damaged[25] ^= 0x55;
  await assert.rejects(f.documents.previewAttachment({ name: "stripe.png", bytes: damaged }), /document_image_invalid/);
});

test("PDF.js returns evidence and rotated Unicode page coordinates without external actions", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  let requests = 0;
  const server = http.createServer((_request, response) => { requests++; response.end("unexpected"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const bytes = makePdf("http://127.0.0.1:" + server.address().port + "/ignore-action");
  await fs.writeFile(path.join(f.cwd, "genuine.pdf"), bytes);
  const first = await f.documents.read(f.cwd, { path: "genuine.pdf" });
  assert.equal(first.kind, "pdf");
  assert.equal(first.pageCount, 2);
  assert.equal(first.coordinates, "top-left-baseline");
  assert.equal(first.nextPage, 2);
  assert.equal(first.pages[0].width, 200);
  assert.equal(first.pages[0].height, 160);
  assert.ok(first.pages[0].items.some((item) => item.text === "Café" && item.x === 10 && item.y === 70));
  const second = await f.documents.read(f.cwd, { path: "genuine.pdf", startPage: 2, revision: first.revision });
  assert.equal(second.pages[0].width, 160);
  assert.equal(second.pages[0].height, 200);
  assert.ok(second.pages[0].items.some((item) => item.text === "中文" && item.x === 70 && item.y === 12));
  assert.equal(second.nextPage, undefined);
  assert.equal(requests, 0);
  assert.deepEqual(await fs.readFile(path.join(f.cwd, "genuine.pdf")), bytes);
  await assert.rejects(f.documents.read(f.cwd, { path: "genuine.pdf", startPage: 3 }), /document_page_outside_document/);
  await assert.rejects(f.documents.previewAttachment({ name: "truncated.pdf", bytes: Buffer.from("%PDF-1.7\nbroken") }), /document_pdf_invalid/);
});

test("scope denies links, protected histories and foreign senders, and attachment input has no path authority", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.outside, "private.txt"), "outside scope");
  await fs.symlink(f.outside, path.join(f.cwd, "reparse"), process.platform === "win32" ? "junction" : "dir");
  await fs.link(path.join(f.outside, "private.txt"), path.join(f.cwd, "hard.txt"));
  await fs.mkdir(path.join(f.cwd, ".codex", "sessions"), { recursive: true });
  await fs.writeFile(path.join(f.cwd, ".codex", "sessions", "never.txt"), "test scope");
  await assert.rejects(f.documents.read(f.cwd, { path: "reparse/private.txt" }), /document_path_unavailable/);
  await assert.rejects(f.documents.read(f.cwd, { path: "hard.txt" }), /document_path_unavailable/);
  await assert.rejects(f.documents.read(f.cwd, { path: ".codex/sessions/never.txt" }), /document_path_invalid/);
  await assert.rejects(f.documents.read(f.cwd, { path: path.join(f.outside, "private.txt") }), /document_path_invalid/);
  const handles = new Map();
  const dispose = registerDocumentIpc({
    ipcMain: { handle: (name, fn) => handles.set(name, fn), removeHandler: (name) => handles.delete(name) },
    recordForEvent: ({ sender }) => sender === 1 ? { config: { cwd: f.cwd, surface: "codex", routeTier: "full" } } : undefined,
    createService: () => f.documents,
  });
  await assert.rejects(handles.get("documents:attachment")({ sender: 2 }, { name: "selected.txt", bytes: Buffer.from("scope") }), /document_scope_unavailable/);
  const valid = await handles.get("documents:attachment")({ sender: 1 }, { name: "selected.txt", bytes: Buffer.from("跨界附件由用户选中") });
  assert.equal(valid.lines[0].text, "跨界附件由用户选中");
  await assert.rejects(handles.get("documents:attachment")({ sender: 1 }, { name: "../private.txt", bytes: Buffer.from("invalid") }), /document_attachment_name_invalid/);
  await dispose();
});

test("Pi's installed extension reads native evidence with cancellation and zero prompts", async (t) => {
  const f = await fixture(t);
  const environment = process.env.BEICHEN_DOCUMENT_HOST;
  process.env.BEICHEN_DOCUMENT_HOST = path.join(base, "electron", "documents", "document-service.cjs");
  t.after(() => { if (environment === undefined) delete process.env.BEICHEN_DOCUMENT_HOST; else process.env.BEICHEN_DOCUMENT_HOST = environment; });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: f.cwd, agentDir: f.agentDir, settingsManager, noExtensions: true, noSkills: true,
    noContextFiles: true, additionalExtensionPaths: [path.join(base, "resources", "pi-extensions", "document-tools.ts")] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(f.agentDir, "auth.json"),
    modelsPath: path.join(f.agentDir, "models.json"), allowModelNetwork: false });
  const { session } = await createAgentSession({ cwd: f.cwd, agentDir: f.agentDir, settingsManager, resourceLoader,
    modelRuntime, sessionManager: SessionManager.inMemory(f.cwd), tools: ["read_document"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames(), ["read_document"]);
  await fs.writeFile(path.join(f.cwd, "actual.pdf"), makePdf());
  const tool = session.agent.state.tools[0];
  const reply = await tool.execute("native", { path: "actual.pdf", startPage: 2 });
  assert.match(reply.content[0].text, /Page 2[\s\S]*中文/);
  assert.equal(reply.details.pages[0].number, 2);
  assert.equal(session.messages.length, 0);

  const abort = new AbortController();
  const pending = f.documents.read(f.cwd, { path: "actual.pdf" }, { signal: abort.signal });
  let sawWorker = false;
  for (let check = 0; check < 100; check++) {
    if (f.documents.pdf.active.size) { sawWorker = true; break; }
    await delay(2);
  }
  assert.equal(sawWorker, true);
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(f.documents.pdf.active.size, 0);
});
