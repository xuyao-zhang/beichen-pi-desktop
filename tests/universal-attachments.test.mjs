import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { DocumentService } from "../electron/documents/document-service.cjs";
import { registerDocumentIpc } from "../electron/documents/ipc.cjs";
import {
  attachUniversalPaths,
  estimateTokens,
  extractDocxFromBuffer,
  extractXlsxFromBuffer,
  parseZipArchive,
} from "../electron/documents/universal.cjs";

/**
 * Minimal zero-dep ZIP builder for testing genuine Office documents & security edge cases.
 */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "", "utf8");
    const method = entry.method ?? 8;
    const compressed = entry.compressedOverride ?? (method === 8 ? zlib.deflateRawSync(rawData) : rawData);
    const crc = entry.crcOverride ?? (zlib.crc32(rawData) >>> 0);
    const flags = entry.flags ?? 0;
    const declaredUncompressed = entry.uncompressedSizeOverride ?? rawData.length;
    const declaredCompressed = compressed.length;
    const localNameBuf = Buffer.from(entry.localName ?? entry.name, "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc >>> 0, 14);
    localHeader.writeUInt32LE(declaredCompressed >>> 0, 18);
    localHeader.writeUInt32LE(declaredUncompressed >>> 0, 22);
    localHeader.writeUInt16LE(localNameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, localNameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(crc >>> 0, 16);
    centralHeader.writeUInt32LE(declaredCompressed >>> 0, 20);
    centralHeader.writeUInt32LE(declaredUncompressed >>> 0, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt32LE(offset >>> 0, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + localNameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function makeDocxBuffer() {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Project Spec</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">Alpha &amp; Beta </w:t><w:t>中文方案</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Latency</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>&lt; 300ms</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;
  return buildZip([
    { name: "[Content_Types].xml", data: "<Types/>" },
    { name: "word/document.xml", data: documentXml },
  ]);
}

function makeXlsxBuffer() {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Revenue" sheetId="1" r:id="rId1"/>
    <sheet name="Notes" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
</Relationships>`;
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Quarter</t></si>
  <si><t>Amount</t></si>
  <si><t>Q1 季度</t></si>
</sst>`;
  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Active</t></is></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12850</v></c><c r="C2" t="b"><v>1</v></c></row>
  </sheetData>
</worksheet>`;
  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Summary</t></is></c><c r="C1" t="inlineStr"><is><t>SparseCell</t></is></c></row>
  </sheetData>
</worksheet>`;
  return buildZip([
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    { name: "xl/sharedStrings.xml", data: sharedStringsXml },
    { name: "xl/worksheets/sheet1.xml", data: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", data: sheet2Xml },
  ]);
}

async function createFixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-universal-attach-"));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  await Promise.all([fs.mkdir(project, { recursive: true }), fs.mkdir(outside, { recursive: true })]);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, project, outside };
}

test("token estimation accurately distinguishes CJK, Latin prose, code, and empty inputs", () => {
  assert.equal(estimateTokens({ text: "" }), 0);
  const latin = "The quick brown fox jumps over the lazy dog while writing clear unit tests for estimation.";
  const cjk = "北辰桌面端提供安全可控的多模态附件解析能力与发送前词元预算提示。".repeat(3);
  const latinTokens = estimateTokens({ text: latin });
  const cjkTokens = estimateTokens({ text: cjk });
  assert.ok(latinTokens >= 15 && latinTokens <= 35, `unexpected Latin estimate: ${latinTokens}`);
  assert.ok(cjkTokens >= 90 && cjkTokens <= 140, `unexpected CJK estimate: ${cjkTokens}`);
  assert.ok(cjkTokens / cjk.length > (latinTokens / latin.length) * 2.5, "CJK per-char token cost should exceed Latin");
  assert.ok(estimateTokens({ bytes: 200_000, kind: "image" }) >= 256);
});

test("arbitrary code, text, CSV/TSV, JSON/JSONL, and binary files attach with schema and language metadata", async (t) => {
  const f = await createFixture(t);
  const pyFile = path.join(f.project, "worker.py");
  const csvFile = path.join(f.project, "metrics.csv");
  const tsvFile = path.join(f.project, "items.tsv");
  const jsonFile = path.join(f.project, "config.json");
  const jsonlFile = path.join(f.project, "events.jsonl");
  const binFile = path.join(f.project, "blob.dat");

  await Promise.all([
    fs.writeFile(pyFile, "def run(x):\n    return x * 2\n", "utf8"),
    fs.writeFile(csvFile, 'name,score,passed\n"Alice, Jr.",98.5,true\n"Bob ""B""",72,false\n', "utf8"),
    fs.writeFile(tsvFile, "id\tlabel\n1\talpha\n2\tbeta\n", "utf8"),
    fs.writeFile(jsonFile, JSON.stringify({ project: "beichen", retries: 3, tags: ["ai", "desktop"] }), "utf8"),
    fs.writeFile(jsonlFile, '{"id":1,"ok":true}\n{"id":2,"ok":false,"note":"retry"}\n', "utf8"),
    fs.writeFile(binFile, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x00])),
  ]);

  const res = await attachUniversalPaths([pyFile, csvFile, tsvFile, jsonFile, jsonlFile, binFile], { workspaceRoot: f.project });
  assert.equal(res.items.length, 6);
  assert.equal(res.totalEstimatedTokens, res.items.reduce((s, item) => s + item.estimatedTokens, 0));

  const byName = new Map(res.items.map((item) => [item.name, item]));
  assert.equal(byName.get("worker.py").kind, "code");
  assert.match(byName.get("worker.py").summary, /python/);
  assert.match(byName.get("worker.py").content, /def run\(x\):/);

  const csv = byName.get("metrics.csv");
  assert.equal(csv.kind, "csv");
  assert.match(csv.content, /name \(string\), score \(number\), passed \(boolean\)/);
  assert.match(csv.content, /Alice, Jr\./);
  assert.match(csv.content, /Bob "B"/);

  const tsv = byName.get("items.tsv");
  assert.equal(tsv.kind, "csv");
  assert.match(tsv.summary, /TSV/);

  const json = byName.get("config.json");
  assert.equal(json.kind, "json");
  assert.match(json.content, /project: string/);
  assert.match(json.summary, /object \(3 keys\)/);

  const jsonl = byName.get("events.jsonl");
  assert.equal(jsonl.kind, "json");
  assert.match(jsonl.summary, /JSONL · 2 records/);
  assert.match(jsonl.content, /note: string/);

  const bin = byName.get("blob.dat");
  assert.equal(bin.kind, "binary");
  assert.equal(bin.content, undefined);
});

test("folder attachment builds bounded tree + key-file manifest while honoring .gitignore and skipping node_modules/.git/symlinks", async (t) => {
  const f = await createFixture(t);
  const sub = path.join(f.project, "sample-repo");
  await Promise.all([
    fs.mkdir(path.join(sub, "src"), { recursive: true }),
    fs.mkdir(path.join(sub, "node_modules", "pkg"), { recursive: true }),
    fs.mkdir(path.join(sub, ".git"), { recursive: true }),
    fs.mkdir(path.join(sub, "ignored-dir"), { recursive: true }),
  ]);
  await Promise.all([
    fs.writeFile(path.join(sub, ".gitignore"), "ignored-dir/\n*.log\n", "utf8"),
    fs.writeFile(path.join(sub, "package.json"), JSON.stringify({ name: "demo-pkg", version: "1.0.0", scripts: { test: "node --test" } }), "utf8"),
    fs.writeFile(path.join(sub, "README.md"), "# Demo Repo\nSmart folder preview.\n", "utf8"),
    fs.writeFile(path.join(sub, "src", "index.ts"), "export const ready = true;\n", "utf8"),
    fs.writeFile(path.join(sub, "debug.log"), "ignored log\n", "utf8"),
    fs.writeFile(path.join(sub, "ignored-dir", "secret.txt"), "ignored file\n", "utf8"),
    fs.writeFile(path.join(sub, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8"),
    fs.writeFile(path.join(sub, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8"),
    fs.writeFile(path.join(f.outside, "escape.txt"), "outside secret\n", "utf8"),
  ]);
  await fs.symlink(f.outside, path.join(sub, "linked-outside"), process.platform === "win32" ? "junction" : "dir");

  const res = await attachUniversalPaths([sub], { workspaceRoot: f.project });
  assert.equal(res.items.length, 1);
  const folder = res.items[0];
  assert.equal(folder.kind, "folder");
  assert.ok(folder.fileCount >= 3);
  assert.match(folder.content, /src\//);
  assert.match(folder.content, /index\.ts/);
  assert.match(folder.content, /## Key Files/);
  assert.match(folder.content, /name: demo-pkg/);
  assert.doesNotMatch(folder.content, /node_modules|ignored-dir|debug\.log|escape\.txt|linked-outside|\.git\/|HEAD/);

  // Verify bounded entry cap sets truncated = true on large folders.
  const crowded = path.join(f.project, "crowded-folder");
  await fs.mkdir(crowded, { recursive: true });
  await Promise.all(Array.from({ length: 220 }, (_, i) => fs.writeFile(path.join(crowded, `file-${String(i).padStart(3, "0")}.txt`), "x\n")));
  const crowdedRes = await attachUniversalPaths([crowded], { workspaceRoot: f.project });
  assert.equal(crowdedRes.items[0].kind, "folder");
  assert.equal(crowdedRes.items[0].truncated, true);
  assert.ok(crowdedRes.items[0].fileCount <= 200);
});

test("DOCX and XLSX extract real paragraphs, tables, shared strings, and multiple sheets with zero external deps", async (t) => {
  const f = await createFixture(t);
  const docxPath = path.join(f.project, "spec.docx");
  const xlsxPath = path.join(f.project, "report.xlsx");
  await Promise.all([
    fs.writeFile(docxPath, makeDocxBuffer()),
    fs.writeFile(xlsxPath, makeXlsxBuffer()),
  ]);

  const res = await attachUniversalPaths([docxPath, xlsxPath], { workspaceRoot: f.project });
  const docx = res.items.find((i) => i.name === "spec.docx");
  assert.equal(docx.kind, "docx");
  assert.match(docx.content, /# Project Spec/);
  assert.match(docx.content, /Alpha & Beta 中文方案/);
  assert.match(docx.content, /\| Latency \| < 300ms \|/);
  assert.ok(docx.estimatedTokens > 10);

  const xlsx = res.items.find((i) => i.name === "report.xlsx");
  assert.equal(xlsx.kind, "xlsx");
  assert.match(xlsx.summary, /2 sheets \(Revenue, Notes\)/);
  assert.match(xlsx.content, /## Sheet: Revenue/);
  assert.match(xlsx.content, /\| Q1 季度 \| 12850 \| TRUE \|/);
  assert.match(xlsx.content, /## Sheet: Notes/);
  assert.match(xlsx.content, /\| Summary \|  \| SparseCell \|/);
});

test("ZIP security hardening rejects zip bombs, forged headers, path traversal, encryption, XXE, and corrupt archives", () => {
  // 1. High compression ratio zip bomb (2 MB zeros -> ~2 KB deflated, ~1000:1 ratio)
  const bombData = Buffer.alloc(2 * 1024 * 1024, 0);
  const ratioBomb = buildZip([{ name: "word/document.xml", data: bombData }]);
  assert.throws(() => extractDocxFromBuffer(ratioBomb), /document_zip_bomb/);

  // 2. Forged header claiming 64 bytes uncompressed while actual deflate stream expands to 200 KB
  const forgedPayload = Buffer.alloc(200 * 1024, 0x41);
  const forgedZip = buildZip([{ name: "word/document.xml", data: forgedPayload, uncompressedSizeOverride: 64 }]);
  assert.throws(() => extractDocxFromBuffer(forgedZip), /document_zip_bomb/);

  // 3. Entry count bomb (> 512 entries)
  const manyEntries = Array.from({ length: 520 }, (_, i) => ({ name: `f${i}.txt`, data: "x", method: 0 }));
  assert.throws(() => parseZipArchive(buildZip(manyEntries)), /document_zip_bomb/);

  // 4. Path traversal entries (../, backslash, absolute path, drive letter)
  for (const evilName of ["../../evil.xml", "word/../../../escape.txt", "/etc/passwd", "C:\\Windows\\win.ini", "word\\..\\evil.xml"]) {
    const evilZip = buildZip([{ name: evilName, data: "<w:document/>" }]);
    assert.throws(() => parseZipArchive(evilZip), /document_path_traversal/, `expected rejection for ${evilName}`);
  }

  // 5. Encrypted ZIP entry
  const encryptedZip = buildZip([{ name: "word/document.xml", data: "<w:document/>", flags: 0x1 }]);
  assert.throws(() => parseZipArchive(encryptedZip), /document_archive_encrypted/);

  // 6. Corrupt CRC-32 & truncated archive
  const badCrc = buildZip([{ name: "word/document.xml", data: "<w:document><w:body/></w:document>", crcOverride: 0xdeadbeef }]);
  assert.throws(() => extractDocxFromBuffer(badCrc), /document_archive_invalid/);
  assert.throws(() => extractDocxFromBuffer(Buffer.from("PK\x03\x04truncated")), /document_archive_invalid/);

  // 7. XXE / Billion-laughs <!ENTITY rejection
  const xxeDocx = buildZip([
    { name: "word/document.xml", data: '<!DOCTYPE lolz [<!ENTITY lol "lol">]><w:document><w:body><w:p><w:r><w:t>&lol;</w:t></w:r></w:p></w:body></w:document>' },
  ]);
  assert.throws(() => extractDocxFromBuffer(xxeDocx), /document_archive_invalid/);

  // 8. Missing workbook/sheets in XLSX
  const emptyXlsx = buildZip([{ name: "readme.txt", data: "not an xlsx" }]);
  assert.throws(() => extractXlsxFromBuffer(emptyXlsx), /document_archive_invalid/);
});

test("registerDocumentIpc wires frozen universal attachment, picker, and token-estimation IPCs with scope checks", async (t) => {
  const f = await createFixture(t);
  const codeFile = path.join(f.project, "hello.rs");
  await fs.writeFile(codeFile, "pub fn main() { println!(\"hi\"); }\n", "utf8");

  const service = new DocumentService();
  t.after(() => service.close());

  const handles = new Map();
  let dialogMode = "files";
  const dispose = registerDocumentIpc({
    ipcMain: { handle: (name, fn) => handles.set(name, fn), removeHandler: (name) => handles.delete(name) },
    dialog: {
      async showOpenDialog(_owner, options) {
        if (dialogMode === "cancel") return { canceled: true, filePaths: [] };
        if (options.properties.includes("openDirectory")) return { canceled: false, filePaths: [f.project] };
        return { canceled: false, filePaths: [codeFile] };
      },
    },
    recordForEvent: ({ sender }) => sender === 1 ? { config: { cwd: f.project, surface: "codex", routeTier: "full" }, window: { isDestroyed: () => false } } : undefined,
    createService: () => service,
  });
  t.after(() => dispose());

  // Unauthorized sender rejected across all 4 frozen IPCs.
  for (const ch of ["documents:attach-universal", "documents:pick-files", "documents:pick-folder", "documents:estimate-tokens"]) {
    await assert.rejects(handles.get(ch)({ sender: 2 }, {}), /document_scope_unavailable/);
  }

  const pickedFiles = await handles.get("documents:pick-files")({ sender: 1 });
  assert.deepEqual(pickedFiles, [codeFile]);

  const pickedFolder = await handles.get("documents:pick-folder")({ sender: 1 });
  assert.equal(pickedFolder, f.project);

  dialogMode = "cancel";
  assert.deepEqual(await handles.get("documents:pick-files")({ sender: 1 }), []);
  assert.equal(await handles.get("documents:pick-folder")({ sender: 1 }), null);

  const attached = await handles.get("documents:attach-universal")({ sender: 1 }, { paths: [codeFile] });
  assert.equal(attached.items.length, 1);
  assert.equal(attached.items[0].kind, "code");
  assert.ok(attached.totalEstimatedTokens > 0);

  const estimated = await handles.get("documents:estimate-tokens")({ sender: 1 }, { text: "测试中文与 English 混合词元估算" });
  assert.ok(Number.isInteger(estimated.tokens) && estimated.tokens > 8);
});
