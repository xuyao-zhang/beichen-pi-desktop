"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");
const { issue } = require("./scope.cjs");
const { imageKind, imageDimensions, MAX_IMAGE } = require("./image.cjs");
const { MAX_PDF } = require("./pdf.cjs");

const MAX_UNIVERSAL_BATCH = 24;
const MAX_TEXT_SCAN_BYTES = 10 * 1024 * 1024;
const MAX_JSON_PARSE_BYTES = 2 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 32_000;

const MAX_FOLDER_ENTRIES = 200;
const MAX_FOLDER_DEPTH = 5;
const MAX_FOLDER_BYTES = 16 * 1024;
const MAX_KEY_FILE_BYTES = 32 * 1024;

const MAX_OFFICE_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 512;
const MAX_ZIP_ENTRY_UNCOMPRESSED = 8 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 24 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 100;

const MAX_CSV_SAMPLE_ROWS = 25;
const MAX_CSV_SCAN_ROWS = 50_000;
const MAX_CSV_CELL_CHARS = 120;
const MAX_XLSX_SHEETS = 12;
const MAX_XLSX_ROWS_PER_SHEET = 100;
const MAX_XLSX_COLS_PER_SHEET = 40;

const PDF_MAGIC = Buffer.from("%PDF-");

const PROTECTED_SEGMENTS = /^(?:\.(?:git|svn|hg|ssh|gnupg|codex|claude|gemini|pi|beichen)|auth\.json|credentials\.json)$/i;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;

const ALWAYS_SKIP_DIRS = new Set([
  ".git", ".svn", ".hg", "node_modules", ".next", ".nuxt", ".venv", "venv",
  "__pycache__", "target", "dist", "build", ".cache", ".idea", ".vscode",
  ".ssh", ".gnupg", ".beichen", ".codex", ".claude", ".gemini", ".pi",
]);

const KEY_MANIFEST_FILES = new Set([
  "package.json", "cargo.toml", "pyproject.toml", "go.mod", "readme.md",
  "makefile", "dockerfile", "tsconfig.json", "requirements.txt", "cmakelists.txt",
  "pom.xml", "build.gradle", "build.gradle.kts", "composer.json",
]);

const CODE_EXTENSIONS = new Map([
  [".ts", "typescript"], [".tsx", "tsx"], [".mts", "typescript"], [".cts", "typescript"],
  [".js", "javascript"], [".jsx", "jsx"], [".mjs", "javascript"], [".cjs", "javascript"],
  [".py", "python"], [".pyi", "python"], [".rs", "rust"], [".go", "go"],
  [".c", "c"], [".h", "c"], [".cc", "cpp"], [".cpp", "cpp"], [".cxx", "cpp"],
  [".hh", "cpp"], [".hpp", "cpp"], [".hxx", "cpp"],
  [".cs", "csharp"], [".java", "java"], [".kt", "kotlin"], [".kts", "kotlin"],
  [".swift", "swift"], [".rb", "ruby"], [".php", "php"], [".lua", "lua"],
  [".zig", "zig"], [".scala", "scala"], [".r", "r"], [".dart", "dart"],
  [".sql", "sql"], [".sh", "shell"], [".bash", "shell"], [".zsh", "shell"],
  [".ps1", "powershell"], [".psm1", "powershell"], [".bat", "batch"], [".cmd", "batch"],
  [".yaml", "yaml"], [".yml", "yaml"], [".toml", "toml"], [".ini", "ini"], [".cfg", "ini"],
  [".xml", "xml"], [".html", "html"], [".htm", "html"], [".svg", "svg"],
  [".css", "css"], [".scss", "scss"], [".sass", "sass"], [".less", "less"],
  [".vue", "vue"], [".svelte", "svelte"], [".graphql", "graphql"], [".gql", "graphql"],
  [".proto", "protobuf"], [".dockerfile", "dockerfile"], [".mk", "makefile"],
  [".tf", "terraform"], [".hcl", "hcl"], [".nix", "nix"],
]);

const TEXT_EXTENSIONS = new Map([
  [".md", "markdown"], [".mdx", "markdown"], [".txt", "text"], [".rst", "rst"],
  [".log", "log"], [".adoc", "asciidoc"], [".org", "org"], [".tex", "latex"],
]);

const SPECIAL_FILENAMES = new Map([
  ["dockerfile", "dockerfile"],
  ["makefile", "makefile"],
  ["cmakelists.txt", "cmake"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
  ["justfile", "just"],
  ["procfile", "procfile"],
]);

function isCjkCodePoint(cp) {
  return (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  );
}

/**
 * Accurate zero-dep CJK + Latin + code token estimator.
 * Accepts either a raw string or `{ text?, bytes?, kind? }`.
 */
function estimateTokens(input) {
  if (typeof input === "string") {
    return estimateTextTokens(input);
  }
  if (!input || typeof input !== "object") return 0;
  if (typeof input.text === "string") {
    return estimateTextTokens(input.text);
  }
  const bytes = typeof input.bytes === "number" && Number.isFinite(input.bytes) ? Math.max(0, input.bytes) : 0;
  if (bytes === 0) return 0;
  switch (input.kind) {
    case "image":
      return Math.max(256, Math.min(1600, Math.ceil(bytes / 750)));
    case "binary":
      return 24;
    case "pdf":
      return Math.max(32, Math.min(64_000, Math.ceil(bytes / 12)));
    default:
      return Math.max(1, Math.ceil(bytes / 4));
  }
}

function estimateTextTokens(text) {
  if (!text) return 0;
  let total = 0;
  let asciiWordChars = 0;
  const flushWord = () => {
    if (asciiWordChars > 0) {
      total += Math.max(1, asciiWordChars / 3.85);
      asciiWordChars = 0;
    }
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Handle UTF-16 surrogate pairs cleanly.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      flushWord();
      const cp = text.codePointAt(i);
      i++;
      total += isCjkCodePoint(cp) ? 1.15 : 1.5;
      continue;
    }
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
      asciiWordChars++;
      continue;
    }
    flushWord();
    if (code === 10) {
      total += 0.5;
    } else if (code === 32 || code === 9 || code === 13) {
      total += 0.1;
    } else if (code < 128) {
      total += 0.55;
    } else if (isCjkCodePoint(code)) {
      total += 1.1;
    } else {
      total += 0.65;
    }
  }
  flushWord();
  return Math.max(1, Math.ceil(total));
}

function clipText(text, maxChars = MAX_EXCERPT_CHARS) {
  if (text.length <= maxChars) return { text, truncated: false };
  // Avoid splitting a UTF-16 surrogate pair.
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return { text: text.slice(0, end), truncated: true };
}

function makeAttachmentId(kind, targetPath, stat) {
  const hash = crypto.createHash("sha256")
    .update(`${kind}\0${targetPath}\0${stat.size}\0${stat.mtimeMs}`)
    .digest("hex")
    .slice(0, 16);
  return `ua_${hash}`;
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return true;
  let suspicious = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b < 9 || (b > 13 && b < 32 && b !== 27)) suspicious++;
  }
  return sample.length > 0 && suspicious / sample.length > 0.15;
}

function decodeUtf8Normalized(buffer) {
  let text = buffer.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replace(/\r\n?/g, "\n");
}

function detectLanguage(filename) {
  const lowerBase = path.basename(filename).toLowerCase();
  if (SPECIAL_FILENAMES.has(lowerBase)) return { kind: "code", language: SPECIAL_FILENAMES.get(lowerBase) };
  const ext = path.extname(lowerBase);
  if (TEXT_EXTENSIONS.has(ext)) return { kind: "text", language: TEXT_EXTENSIONS.get(ext) };
  if (CODE_EXTENSIONS.has(ext)) return { kind: "code", language: CODE_EXTENSIONS.get(ext) };
  return { kind: "text", language: "text" };
}

// ---------------------------------------------------------------------------
// Hardened Zero-Dependency ZIP Reader & Office (DOCX / XLSX) XML Extractors
// ---------------------------------------------------------------------------

function validateZipEntryPath(entryName) {
  if (typeof entryName !== "string" || !entryName || entryName.length > 512) {
    throw issue("path_traversal");
  }
  if (/[\x00-\x1f\x7f]/.test(entryName)) {
    throw issue("path_traversal");
  }
  if (entryName.includes("\\") || entryName.startsWith("/") || /^[A-Za-z]:/.test(entryName)) {
    throw issue("path_traversal");
  }
  const segments = entryName.split("/");
  for (const seg of segments) {
    if (seg === "..") throw issue("path_traversal");
  }
  return entryName;
}

function parseZipArchive(buffer, limits = {}) {
  const maxZipBytes = limits.maxZipBytes ?? MAX_OFFICE_ZIP_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxEntryUncompressed = limits.maxEntryUncompressed ?? MAX_ZIP_ENTRY_UNCOMPRESSED;
  const maxTotalUncompressed = limits.maxTotalUncompressed ?? MAX_ZIP_TOTAL_UNCOMPRESSED;
  const maxRatio = limits.maxRatio ?? MAX_ZIP_COMPRESSION_RATIO;

  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw issue("archive_invalid");
  }
  if (buffer.length > maxZipBytes) {
    throw issue("zip_bomb");
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50.
  const minEocd = Math.max(0, buffer.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocd; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) throw issue("archive_invalid");

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw issue("archive_invalid");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw issue("zip_bomb");
  }
  if (totalEntries > maxEntries) {
    throw issue("zip_bomb");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw issue("archive_invalid");
  }

  const entries = new Map();
  let cursor = cdOffset;
  let declaredTotal = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > cdOffset + cdSize) throw issue("archive_invalid");
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw issue("archive_invalid");

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const entryCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) throw issue("archive_invalid");

    if ((flags & 0x1) !== 0) throw issue("archive_encrypted");
    if (method !== 0 && method !== 8) throw issue("archive_invalid");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw issue("zip_bomb");
    }

    const name = validateZipEntryPath(buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8"));

    if (uncompressedSize > maxEntryUncompressed) throw issue("zip_bomb");
    declaredTotal += uncompressedSize;
    if (declaredTotal > maxTotalUncompressed) throw issue("zip_bomb");
    if (uncompressedSize >= 4096) {
      if (compressedSize === 0 || uncompressedSize / compressedSize > maxRatio) {
        throw issue("zip_bomb");
      }
    }

    entries.set(name, {
      name,
      flags,
      method,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = recordEnd;
  }

  let actualTotalInflated = 0;

  function readEntry(name) {
    const entry = entries.get(name);
    if (!entry) return undefined;
    const off = entry.localHeaderOffset;
    if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
      throw issue("archive_invalid");
    }
    const localNameLen = buffer.readUInt16LE(off + 26);
    const localExtraLen = buffer.readUInt16LE(off + 28);
    const dataStart = off + 30 + localNameLen + localExtraLen;
    if (dataStart > buffer.length || dataStart + entry.compressedSize > buffer.length) {
      throw issue("archive_invalid");
    }
    const localName = validateZipEntryPath(buffer.subarray(off + 30, off + 30 + localNameLen).toString("utf8"));
    if (localName !== entry.name) throw issue("archive_invalid");

    const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
    let data;
    if (entry.method === 0) {
      if (compressed.length !== entry.uncompressedSize) throw issue("archive_invalid");
      data = compressed;
    } else {
      const remaining = maxTotalUncompressed - actualTotalInflated;
      if (remaining < 0) throw issue("zip_bomb");
      const maxOut = Math.min(maxEntryUncompressed, remaining);
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: maxOut });
      } catch (err) {
        if (err?.code === "ERR_BUFFER_TOO_LARGE" || err?.code === "Z_BUF_ERROR") {
          throw issue("zip_bomb");
        }
        throw issue("archive_invalid");
      }
      if (data.length >= 4096 && data.length / Math.max(1, compressed.length) > maxRatio) {
        throw issue("zip_bomb");
      }
      if (data.length !== entry.uncompressedSize) {
        throw issue("archive_invalid");
      }
    }

    actualTotalInflated += data.length;
    if (actualTotalInflated > maxTotalUncompressed) throw issue("zip_bomb");

    const actualCrc = zlib.crc32(data) >>> 0;
    if (actualCrc !== (entry.crc32 >>> 0)) {
      throw issue("archive_invalid");
    }
    return data;
  }

  return { entries, readEntry };
}

function assertSafeXml(xml) {
  if (/<!ENTITY\b/i.test(xml)) throw issue("archive_invalid");
}

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, entity) => {
    switch (entity) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      default: {
        const cp = entity.startsWith("#x") || entity.startsWith("#X")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff) return "";
        try { return String.fromCodePoint(cp); } catch { return ""; }
      }
    }
  });
}

function extractParagraphText(pXml) {
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(pXml);
  const style = styleMatch ? styleMatch[1] : "";
  const headingMatch = /^Heading([1-4])$/i.exec(style);

  // Extract inline text tokens: <w:t>, <w:tab/>, <w:br/>, <w:cr/>
  const parts = [];
  const tokenRe = /<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g;
  let m;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) parts.push(decodeXmlEntities(m[1]));
    else if (m[2] === "tab") parts.push("\t");
    else parts.push("\n");
  }
  const text = parts.join("").trim();
  if (!text) return "";
  if (headingMatch) return `${"#".repeat(Number(headingMatch[1]))} ${text}`;
  return text;
}

function extractDocxFromBuffer(buffer, limits) {
  const archive = parseZipArchive(buffer, limits);
  const docData = archive.readEntry("word/document.xml");
  if (!docData) throw issue("archive_invalid");
  const xml = docData.toString("utf8");
  assertSafeXml(xml);

  const blocks = [];
  // Extract tables and standalone paragraphs in document order.
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;

  // Replace tables with a marker token while preserving order, or scan top-level blocks.
  const tableBlocks = [];
  const withoutTables = body.replace(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g, (tblXml) => {
    const rows = [];
    const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
    let tr;
    while ((tr = trRe.exec(tblXml)) !== null) {
      const cells = [];
      const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let tc;
      while ((tc = tcRe.exec(tr[1])) !== null) {
        const cellParagraphs = [];
        const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
        let p;
        while ((p = pRe.exec(tc[1])) !== null) {
          const t = extractParagraphText(p[1]);
          if (t) cellParagraphs.push(t.replace(/\s+/g, " "));
        }
        cells.push(cellParagraphs.join(" ").replace(/\|/g, "\\|"));
      }
      if (cells.length) rows.push(`| ${cells.join(" | ")} |`);
    }
    const idx = tableBlocks.length;
    tableBlocks.push(rows.join("\n"));
    return `<w:p><w:t>__BEICHEN_TBL_${idx}__</w:t></w:p>`;
  });

  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let p;
  while ((p = pRe.exec(withoutTables)) !== null) {
    const marker = /^<w:t>__BEICHEN_TBL_(\d+)__<\/w:t>$/.exec(p[1]);
    if (marker) {
      const rendered = tableBlocks[Number(marker[1])];
      if (rendered) blocks.push(rendered);
      continue;
    }
    const text = extractParagraphText(p[1]);
    if (text) blocks.push(text);
  }

  const fullText = blocks.join("\n\n");
  const { text: clipped, truncated } = clipText(fullText);
  return {
    content: clipped,
    truncated,
    paragraphCount: blocks.length,
    summary: `DOCX · ${blocks.length} paragraphs`,
  };
}

function columnLettersToIndex(ref) {
  const letters = ref.match(/^[A-Za-z]+/)?.[0]?.toUpperCase();
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseXmlAttributes(tag) {
  const attrs = Object.create(null);
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

function parseSharedStrings(xml) {
  assertSafeXml(xml);
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let si;
  while ((si = siRe.exec(xml)) !== null) {
    const parts = [];
    const tRe = /<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(si[1])) !== null) {
      parts.push(decodeXmlEntities(t[1]));
    }
    strings.push(parts.join(""));
  }
  return strings;
}

function parseWorksheetRows(xml, sharedStrings) {
  assertSafeXml(xml);
  const rows = [];
  let totalRows = 0;
  let truncated = false;
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    totalRows++;
    if (rows.length >= MAX_XLSX_ROWS_PER_SHEET) {
      truncated = true;
      continue;
    }
    const cells = [];
    let maxCol = -1;
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    let seqCol = 0;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = parseXmlAttributes(cm[1]);
      const col = attrs.r ? columnLettersToIndex(attrs.r) : seqCol;
      seqCol = col >= 0 ? col + 1 : seqCol + 1;
      if (col < 0 || col >= MAX_XLSX_COLS_PER_SHEET) {
        if (col >= MAX_XLSX_COLS_PER_SHEET) truncated = true;
        continue;
      }
      const body = cm[2];
      let value = "";
      if (attrs.t === "s") {
        const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const idx = vm ? Number.parseInt(vm[1].trim(), 10) : -1;
        value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : "";
      } else if (attrs.t === "inlineStr") {
        const parts = [];
        const tRe = /<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body)) !== null) parts.push(decodeXmlEntities(tm[1]));
        value = parts.join("");
      } else {
        const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vm) {
          const raw = decodeXmlEntities(vm[1].trim());
          value = attrs.t === "b" ? (raw === "1" ? "TRUE" : "FALSE") : raw;
        }
      }
      cells[col] = value.replace(/\r?\n/g, " ").trim();
      if (col > maxCol) maxCol = col;
    }
    if (maxCol >= 0) {
      const normalized = [];
      for (let c = 0; c <= maxCol; c++) {
        normalized.push((cells[c] ?? "").slice(0, MAX_CSV_CELL_CHARS));
      }
      rows.push(normalized);
    }
  }
  return { rows, totalRows, truncated };
}

function formatMarkdownTable(rows) {
  if (!rows.length) return "(empty)";
  const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (colCount === 0) return "(empty)";
  const escapeCell = (val) => String(val ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const padRow = (row) => Array.from({ length: colCount }, (_, idx) => escapeCell(row[idx] ?? ""));
  const header = padRow(rows[0]);
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
  ];
  for (let i = 1; i < rows.length; i++) {
    lines.push(`| ${padRow(rows[i]).join(" | ")} |`);
  }
  return lines.join("\n");
}

function extractXlsxFromBuffer(buffer, limits) {
  const archive = parseZipArchive(buffer, limits);
  const sharedBuf = archive.readEntry("xl/sharedStrings.xml");
  const sharedStrings = sharedBuf ? parseSharedStrings(sharedBuf.toString("utf8")) : [];

  const relMap = new Map();
  const relsBuf = archive.readEntry("xl/_rels/workbook.xml.rels");
  if (relsBuf) {
    const relsXml = relsBuf.toString("utf8");
    assertSafeXml(relsXml);
    const relRe = /<Relationship\b([^>]*)\/?>/g;
    let m;
    while ((m = relRe.exec(relsXml)) !== null) {
      const attrs = parseXmlAttributes(m[1]);
      if (attrs.Id && attrs.Target) {
        const cleanTarget = attrs.Target.replace(/^\/+/, "");
        const resolved = cleanTarget.startsWith("xl/") ? cleanTarget : `xl/${cleanTarget}`;
        if (!resolved.split("/").includes("..")) {
          relMap.set(attrs.Id, resolved);
        }
      }
    }
  }

  const sheetSpecs = [];
  const wbBuf = archive.readEntry("xl/workbook.xml");
  if (wbBuf) {
    const wbXml = wbBuf.toString("utf8");
    assertSafeXml(wbXml);
    const sheetRe = /<sheet\b([^>]*)\/?>/g;
    let m;
    let fallbackIndex = 1;
    while ((m = sheetRe.exec(wbXml)) !== null) {
      const attrs = parseXmlAttributes(m[1]);
      const name = attrs.name || `Sheet${fallbackIndex}`;
      const relId = attrs["r:id"] || attrs.id;
      const entryPath = (relId && relMap.get(relId)) || `xl/worksheets/sheet${fallbackIndex}.xml`;
      if (archive.entries.has(entryPath)) {
        sheetSpecs.push({ name, entryPath });
      }
      fallbackIndex++;
    }
  }

  if (!sheetSpecs.length) {
    const discovered = [...archive.entries.keys()]
      .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (let i = 0; i < discovered.length; i++) {
      sheetSpecs.push({ name: `Sheet${i + 1}`, entryPath: discovered[i] });
    }
  }

  if (!sheetSpecs.length) throw issue("archive_invalid");

  let truncated = sheetSpecs.length > MAX_XLSX_SHEETS;
  const sections = [];
  let totalRowsAll = 0;
  for (const spec of sheetSpecs.slice(0, MAX_XLSX_SHEETS)) {
    const data = archive.readEntry(spec.entryPath);
    if (!data) continue;
    const parsed = parseWorksheetRows(data.toString("utf8"), sharedStrings);
    totalRowsAll += parsed.totalRows;
    if (parsed.truncated) truncated = true;
    const table = formatMarkdownTable(parsed.rows);
    sections.push(`## Sheet: ${spec.name} (${parsed.totalRows} rows)\n${table}`);
  }

  const combined = sections.join("\n\n");
  const { text: clipped, truncated: textTruncated } = clipText(combined);
  const sheetNames = sheetSpecs.slice(0, 4).map((s) => s.name).join(", ");
  return {
    content: clipped,
    truncated: truncated || textTruncated,
    sheetCount: sheetSpecs.length,
    rowCount: totalRowsAll,
    summary: `XLSX · ${sheetSpecs.length} sheets (${sheetNames}) · ${totalRowsAll} rows`,
  };
}

// ---------------------------------------------------------------------------
// Structured Data Parsers: CSV / TSV & JSON / JSONL
// ---------------------------------------------------------------------------

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let totalRows = 0;
  let truncated = false;

  const pushRow = () => {
    row.push(field);
    field = "";
    if (row.length === 1 && row[0] === "") {
      row = [];
      return;
    }
    totalRows++;
    if (rows.length <= MAX_CSV_SAMPLE_ROWS) {
      rows.push(row);
    } else if (totalRows > MAX_CSV_SCAN_ROWS) {
      truncated = true;
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          field += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === "\"" && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      pushRow();
      if (truncated) break;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushRow();
      if (truncated) break;
    } else {
      field += ch;
    }
  }
  if ((field.length > 0 || row.length > 0) && !truncated) {
    pushRow();
  }
  return { rows, totalRows, truncated: truncated || totalRows > rows.length };
}

function inferCellType(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "empty";
  if (/^(?:true|false)$/i.test(trimmed)) return "boolean";
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return "number";
  return "string";
}

function extractCsvContent(text, isTsv) {
  const delimiter = isTsv ? "\t" : ",";
  const { rows, totalRows, truncated } = parseDelimited(text, delimiter);
  const label = isTsv ? "TSV" : "CSV";
  if (!rows.length) {
    return { content: `${label}: (empty)`, truncated: false, summary: `${label} · 0 rows` };
  }
  const headers = rows[0];
  const sampleData = rows.slice(1);
  const colTypes = headers.map((_, colIdx) => {
    const seen = new Set();
    for (const r of sampleData) {
      const t = inferCellType(r[colIdx]);
      if (t !== "empty") seen.add(t);
    }
    if (seen.size === 0) return "empty";
    if (seen.size === 1) return [...seen][0];
    return "mixed";
  });
  const schemaLine = headers.map((h, i) => `${h || `col_${i + 1}`} (${colTypes[i]})`).join(", ");
  const dataRowCount = Math.max(0, totalRows - 1);
  const boundedRows = rows.map((r) => r.map((c) => c.length > MAX_CSV_CELL_CHARS ? c.slice(0, MAX_CSV_CELL_CHARS) + "…" : c));
  const table = formatMarkdownTable(boundedRows);
  const rendered = [
    `Schema (${headers.length} columns, ${dataRowCount} rows): ${schemaLine}`,
    "",
    table,
  ].join("\n");
  const { text: clipped, truncated: textClipped } = clipText(rendered);
  return {
    content: clipped,
    truncated: truncated || textClipped,
    summary: `${label} · ${headers.length} cols · ${dataRowCount} rows`,
  };
}

function describeJsonValue(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (!value.length) return "array(0)";
    return `array(${value.length} × ${describeJsonValue(value[0], depth + 1)})`;
  }
  const t = typeof value;
  if (t !== "object") return t;
  const keys = Object.keys(value);
  if (depth >= 2) return `object(${keys.length} keys)`;
  const preview = keys.slice(0, 12).map((k) => `${k}: ${describeJsonValue(value[k], depth + 1)}`).join(", ");
  const suffix = keys.length > 12 ? `, … +${keys.length - 12}` : "";
  return `{ ${preview}${suffix} }`;
}

function extractJsonContent(text, isJsonl, byteLength) {
  if (isJsonl) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const parsedSamples = [];
    const keyTypes = new Map();
    let parseErrors = 0;
    for (let i = 0; i < lines.length; i++) {
      try {
        const obj = JSON.parse(lines[i]);
        if (parsedSamples.length < 15) parsedSamples.push(obj);
        if (obj && typeof obj === "object" && !Array.isArray(obj) && i < 200) {
          for (const [k, v] of Object.entries(obj)) {
            const set = keyTypes.get(k) ?? new Set();
            set.add(v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
            keyTypes.set(k, set);
          }
        }
      } catch {
        parseErrors++;
      }
    }
    const schema = [...keyTypes.entries()].slice(0, 24)
      .map(([k, types]) => `${k}: ${[...types].join("|")}`)
      .join(", ");
    const sampleText = parsedSamples.map((item) => JSON.stringify(item)).join("\n");
    const rendered = [
      `JSONL (${lines.length} records${parseErrors ? `, ${parseErrors} malformed` : ""})`,
      schema ? `Schema: { ${schema} }` : "",
      "",
      sampleText,
    ].filter(Boolean).join("\n");
    const { text: clipped, truncated: textClipped } = clipText(rendered);
    return {
      content: clipped,
      truncated: textClipped || lines.length > parsedSamples.length,
      summary: `JSONL · ${lines.length} records`,
    };
  }

  if (byteLength <= MAX_JSON_PARSE_BYTES) {
    try {
      const parsed = JSON.parse(text);
      let schema;
      let summary;
      let sampleValue = parsed;
      let truncatedSample = false;
      if (Array.isArray(parsed)) {
        const itemSchema = parsed.length ? describeJsonValue(parsed[0], 0) : "empty";
        schema = `Array (${parsed.length} items) of ${itemSchema}`;
        summary = `JSON · array (${parsed.length} items)`;
        if (parsed.length > 20) {
          sampleValue = parsed.slice(0, 20);
          truncatedSample = true;
        }
      } else if (parsed && typeof parsed === "object") {
        const keys = Object.keys(parsed);
        schema = describeJsonValue(parsed, 0);
        summary = `JSON · object (${keys.length} keys)`;
      } else {
        schema = typeof parsed;
        summary = `JSON · ${typeof parsed}`;
      }
      const pretty = JSON.stringify(sampleValue, null, 2);
      const rendered = `Schema: ${schema}\n\n${pretty}`;
      const { text: clipped, truncated: textClipped } = clipText(rendered);
      return { content: clipped, truncated: truncatedSample || textClipped, summary };
    } catch {
      // Fall through to raw excerpt for malformed JSON.
    }
  }
  const { text: clipped, truncated } = clipText(text);
  return { content: clipped, truncated, summary: "JSON · raw excerpt" };
}

// ---------------------------------------------------------------------------
// Bounded Smart Folder Tree + Key-File Manifest Summary
// ---------------------------------------------------------------------------

function compileGitignore(raw) {
  const rules = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const negated = trimmed.startsWith("!");
    let pattern = negated ? trimmed.slice(1) : trimmed;
    const dirOnly = pattern.endsWith("/");
    if (dirOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.startsWith("/");
    if (anchored) pattern = pattern.slice(1);
    if (!pattern) continue;
    const hasSlash = pattern.includes("/");
    const regexStr = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "(?:.+/)?")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    const regex = (anchored || hasSlash)
      ? new RegExp(`^${regexStr}(?:/.*)?$`, "i")
      : new RegExp(`(?:^|/)${regexStr}(?:/.*)?$`, "i");
    rules.push({ negated, dirOnly, regex });
  }
  return (relPosix, isDir) => {
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.regex.test(relPosix)) ignored = !rule.negated;
    }
    return ignored;
  };
}

async function summarizeKeyFile(absPath, relPath) {
  try {
    const stat = await fs.lstat(absPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_KEY_FILE_BYTES) return undefined;
    const raw = await fs.readFile(absPath);
    if (looksBinary(raw)) return undefined;
    const text = decodeUtf8Normalized(raw);
    if (path.basename(relPath).toLowerCase() === "package.json") {
      try {
        const pkg = JSON.parse(text);
        const parts = [];
        if (pkg.name) parts.push(`name: ${pkg.name}`);
        if (pkg.version) parts.push(`version: ${pkg.version}`);
        if (pkg.scripts && typeof pkg.scripts === "object") {
          parts.push(`scripts: ${Object.keys(pkg.scripts).slice(0, 12).join(", ")}`);
        }
        const deps = pkg.dependencies && typeof pkg.dependencies === "object" ? Object.keys(pkg.dependencies) : [];
        if (deps.length) parts.push(`deps(${deps.length}): ${deps.slice(0, 12).join(", ")}`);
        return `### ${relPath}\n${parts.join(" | ")}`;
      } catch {
        // fallback to line excerpt
      }
    }
    const excerpt = text.split("\n").slice(0, 16).join("\n").slice(0, 1000).trim();
    return excerpt ? `### ${relPath}\n${excerpt}` : undefined;
  } catch {
    return undefined;
  }
}

async function extractFolderAttachment(targetPath, stat, signal) {
  signal?.throwIfAborted();
  let isIgnored = () => false;
  try {
    const giRaw = await fs.readFile(path.join(targetPath, ".gitignore"), "utf8");
    isIgnored = compileGitignore(giRaw);
  } catch {
    // No .gitignore present.
  }

  const treeLines = [];
  const keyFiles = [];
  let fileCount = 0;
  let dirCount = 0;
  let totalFileBytes = 0;
  let entryCount = 0;
  let truncated = false;

  async function walk(currentAbs, relPrefix, depth) {
    signal?.throwIfAborted();
    if (depth > MAX_FOLDER_DEPTH) {
      truncated = true;
      return;
    }
    let dirents;
    try {
      dirents = await fs.readdir(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => {
      const aDir = a.isDirectory() ? 0 : 1;
      const bDir = b.isDirectory() ? 0 : 1;
      return aDir - bDir || a.name.localeCompare(b.name);
    });

    for (const entry of dirents) {
      signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      if (PROTECTED_SEGMENTS.test(entry.name) || WINDOWS_DEVICE_NAME.test(entry.name)) continue;
      const isDir = entry.isDirectory();
      if (isDir && ALWAYS_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      if (!isDir && !entry.isFile()) continue;

      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isIgnored(relPosix, isDir)) continue;

      if (entryCount >= MAX_FOLDER_ENTRIES) {
        truncated = true;
        return;
      }
      entryCount++;
      const indent = "  ".repeat(depth);
      const childAbs = path.join(currentAbs, entry.name);
      if (isDir) {
        dirCount++;
        treeLines.push(`${indent}${entry.name}/`);
        await walk(childAbs, relPosix, depth + 1);
      } else {
        fileCount++;
        let size = 0;
        try {
          const st = await fs.lstat(childAbs);
          if (st.isSymbolicLink() || !st.isFile()) continue;
          size = st.size;
        } catch {
          continue;
        }
        totalFileBytes += size;
        treeLines.push(`${indent}${entry.name} (${size} B)`);
        if (depth <= 1 && KEY_MANIFEST_FILES.has(entry.name.toLowerCase()) && keyFiles.length < 6) {
          keyFiles.push({ absPath: childAbs, relPath: relPosix });
        }
      }
    }
  }

  await walk(targetPath, "", 0);

  const manifestSections = [];
  for (const kf of keyFiles) {
    const summary = await summarizeKeyFile(kf.absPath, kf.relPath);
    if (summary) manifestSections.push(summary);
  }

  const folderName = path.basename(targetPath) || targetPath;
  const sections = [
    `Folder: ${folderName}/ (${fileCount} files, ${dirCount} directories${truncated ? ", truncated" : ""})`,
    "",
    treeLines.join("\n") || "(empty folder)",
  ];
  if (manifestSections.length) {
    sections.push("", "## Key Files", ...manifestSections);
  }

  let content = sections.join("\n");
  if (Buffer.byteLength(content, "utf8") > MAX_FOLDER_BYTES) {
    const buf = Buffer.from(content, "utf8").subarray(0, MAX_FOLDER_BYTES);
    content = buf.toString("utf8");
    truncated = true;
  }

  return {
    id: makeAttachmentId("folder", targetPath, stat),
    path: targetPath,
    name: folderName,
    kind: "folder",
    bytes: totalFileBytes,
    estimatedTokens: estimateTokens({ text: content }),
    ...(truncated ? { truncated: true } : {}),
    content,
    summary: `${fileCount} files · ${dirCount} dirs`,
    fileCount,
  };
}

// ---------------------------------------------------------------------------
// Unified Attachment Entry Point
// ---------------------------------------------------------------------------

function canonicalComparePath(value) {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isSameOrInsidePath(rootPath, candidatePath) {
  const rootCmp = canonicalComparePath(rootPath);
  const candCmp = canonicalComparePath(candidatePath);
  if (candCmp === rootCmp) return true;
  const rel = path.relative(rootCmp, candCmp);
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

async function assertNoAncestorSymlinks(rootReal, targetPath) {
  const rel = path.relative(rootReal, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw issue("path_outside_workspace");
  }
  if (!rel) return;
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = rootReal;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    let st;
    try {
      st = await fs.lstat(cursor);
    } catch {
      throw issue("path_unavailable");
    }
    if (st.isSymbolicLink()) {
      throw issue("path_outside_workspace");
    }
  }
}

async function isGrantedByPicker(realTarget, allowedPaths) {
  if (!allowedPaths) return false;
  const entries = allowedPaths instanceof Set ? [...allowedPaths] : Array.isArray(allowedPaths) ? allowedPaths : [];
  for (const granted of entries) {
    if (typeof granted !== "string" || !granted.trim()) continue;
    let grantedReal;
    try {
      grantedReal = await fs.realpath(path.resolve(granted));
    } catch {
      continue;
    }
    if (isSameOrInsidePath(grantedReal, realTarget)) {
      await assertNoAncestorSymlinks(grantedReal, realTarget);
      return true;
    }
  }
  return false;
}

function resolveUserPath(rawPath, workspaceRoot) {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.length > 1024) {
    throw issue("path_invalid");
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath) || /^\\\\[?.]\\/.test(rawPath) || /^\\\\/.test(rawPath) || /^\/\//.test(rawPath)) {
    throw issue("path_invalid");
  }
  let target;
  if (path.isAbsolute(rawPath)) {
    target = path.resolve(rawPath);
  } else if (workspaceRoot) {
    if (rawPath.split(/[\\/]/).some((seg) => seg === "..")) {
      throw issue("path_traversal");
    }
    target = path.resolve(workspaceRoot, rawPath);
    const rel = path.relative(workspaceRoot, target);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw issue("path_traversal");
    }
  } else {
    throw issue("path_invalid");
  }
  const segments = target.split(/[\\/]/).filter(Boolean);
  if (segments.some((seg) => PROTECTED_SEGMENTS.test(seg) || WINDOWS_DEVICE_NAME.test(seg))) {
    throw issue("path_invalid");
  }
  return target;
}

async function inspectUniversalPath(rawPath, { workspaceRoot, allowedPaths, pdfExtractor, signal } = {}) {
  signal?.throwIfAborted();
  const target = resolveUserPath(rawPath, workspaceRoot);
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch {
    throw issue("path_unavailable");
  }
  if (stat.isSymbolicLink()) {
    throw issue("path_unavailable");
  }

  let realTarget;
  try {
    realTarget = await fs.realpath(target);
  } catch {
    throw issue("path_unavailable");
  }

  let authorized = false;
  if (workspaceRoot) {
    let realRoot;
    try {
      realRoot = await fs.realpath(path.resolve(workspaceRoot));
    } catch {
      throw issue("path_unavailable");
    }
    // Check both lexical placement (catching symlinked ancestor dirs inside workspace)
    // and canonical realpath containment.
    const resolvedRoot = path.resolve(workspaceRoot);
    const withinLexicalRoot = isSameOrInsidePath(resolvedRoot, target);
    if (withinLexicalRoot) {
      const lexicalRel = path.relative(resolvedRoot, target);
      await assertNoAncestorSymlinks(realRoot, path.join(realRoot, lexicalRel));
    }
    if (isSameOrInsidePath(realRoot, realTarget)) {
      await assertNoAncestorSymlinks(realRoot, realTarget);
      authorized = true;
    }
  }

  if (!authorized) {
    authorized = await isGrantedByPicker(realTarget, allowedPaths);
  }
  if (!authorized) {
    throw issue("path_outside_workspace");
  }

  if (stat.isDirectory()) {
    return extractFolderAttachment(realTarget, stat, signal);
  }
  if (!stat.isFile()) {
    throw issue("path_unavailable");
  }

  const name = path.basename(target);
  const ext = path.extname(name).toLowerCase();

  // Office DOCX / XLSX
  if (ext === ".docx" || ext === ".xlsx") {
    if (stat.size > MAX_OFFICE_ZIP_BYTES) throw issue("zip_bomb");
    const bytes = await fs.readFile(target);
    signal?.throwIfAborted();
    const extracted = ext === ".docx" ? extractDocxFromBuffer(bytes) : extractXlsxFromBuffer(bytes);
    const kind = ext === ".docx" ? "docx" : "xlsx";
    return {
      id: makeAttachmentId(kind, target, stat),
      path: target,
      name,
      kind,
      bytes: stat.size,
      estimatedTokens: estimateTokens({ text: extracted.content }),
      ...(extracted.truncated ? { truncated: true } : {}),
      content: extracted.content,
      summary: extracted.summary,
    };
  }

  // Peek header bytes to identify PDF / Image / Binary
  const handle = await fs.open(target, "r");
  let header;
  try {
    const peekLen = Math.min(stat.size, 8192);
    header = Buffer.alloc(peekLen);
    if (peekLen > 0) await handle.read(header, 0, peekLen, 0);
  } finally {
    await handle.close();
  }
  signal?.throwIfAborted();

  // PDF
  const isPdfMagic = header.subarray(0, 1024).indexOf(PDF_MAGIC) >= 0;
  if (ext === ".pdf" || isPdfMagic) {
    if (!isPdfMagic) throw issue("pdf_invalid");
    if (stat.size > MAX_PDF) throw issue("pdf_limit");
    let content = "";
    let summary = "PDF";
    let truncated = false;
    if (pdfExtractor) {
      const pdfBytes = await fs.readFile(target);
      signal?.throwIfAborted();
      const parsed = await pdfExtractor.read(pdfBytes, { startPage: 1, pageCount: 3 }, signal);
      const pageTexts = parsed.pages.map((p) => {
        const lineText = p.items.map((item) => item.text + (item.endOfLine ? "\n" : " ")).join("").trim();
        return `--- Page ${p.number}/${parsed.pageCount} ---\n${lineText}`;
      });
      const clipped = clipText(pageTexts.join("\n\n"));
      content = clipped.text;
      truncated = clipped.truncated || Boolean(parsed.nextPage) || parsed.pages.some((p) => p.truncated);
      summary = `PDF · ${parsed.pageCount} pages`;
    }
    return {
      id: makeAttachmentId("pdf", target, stat),
      path: target,
      name,
      kind: "pdf",
      bytes: stat.size,
      estimatedTokens: content ? estimateTokens({ text: content }) : estimateTokens({ bytes: stat.size, kind: "pdf" }),
      ...(truncated ? { truncated: true } : {}),
      ...(content ? { content } : {}),
      summary,
    };
  }

  // Image
  const mime = imageKind(header);
  if (mime) {
    if (stat.size > MAX_IMAGE) throw issue("image_limit");
    const imgBytes = await fs.readFile(target);
    const dims = imageDimensions(mime, imgBytes);
    const label = mime.split("/")[1].toUpperCase();
    return {
      id: makeAttachmentId("image", target, stat),
      path: target,
      name,
      kind: "image",
      bytes: stat.size,
      estimatedTokens: estimateTokens({ bytes: stat.size, kind: "image" }),
      summary: `${label} · ${dims.width}×${dims.height}`,
    };
  }

  // Binary detection
  if (looksBinary(header)) {
    return {
      id: makeAttachmentId("binary", target, stat),
      path: target,
      name,
      kind: "binary",
      bytes: stat.size,
      estimatedTokens: estimateTokens({ bytes: stat.size, kind: "binary" }),
      summary: `Binary · ${stat.size} B`,
    };
  }

  // Read bounded text for CSV / JSON / Code / Text
  const readBytes = Math.min(stat.size, MAX_TEXT_SCAN_BYTES);
  const fileTruncatedBySize = stat.size > MAX_TEXT_SCAN_BYTES;
  let rawBuf;
  if (fileTruncatedBySize) {
    const fh = await fs.open(target, "r");
    try {
      rawBuf = Buffer.alloc(readBytes);
      let off = 0;
      while (off < readBytes) {
        signal?.throwIfAborted();
        const { bytesRead } = await fh.read(rawBuf, off, readBytes - off, off);
        if (!bytesRead) break;
        off += bytesRead;
      }
      rawBuf = rawBuf.subarray(0, off);
    } finally {
      await fh.close();
    }
  } else {
    rawBuf = await fs.readFile(target);
  }
  signal?.throwIfAborted();

  const text = decodeUtf8Normalized(rawBuf);

  // CSV / TSV
  if (ext === ".csv" || ext === ".tsv") {
    const csv = extractCsvContent(text, ext === ".tsv");
    return {
      id: makeAttachmentId("csv", target, stat),
      path: target,
      name,
      kind: "csv",
      bytes: stat.size,
      estimatedTokens: estimateTokens({ text: csv.content }),
      ...(csv.truncated || fileTruncatedBySize ? { truncated: true } : {}),
      content: csv.content,
      summary: csv.summary,
    };
  }

  // JSON / JSONL
  if (ext === ".json" || ext === ".jsonl" || ext === ".ndjson") {
    const json = extractJsonContent(text, ext === ".jsonl" || ext === ".ndjson", stat.size);
    return {
      id: makeAttachmentId("json", target, stat),
      path: target,
      name,
      kind: "json",
      bytes: stat.size,
      estimatedTokens: estimateTokens({ text: json.content }),
      ...(json.truncated || fileTruncatedBySize ? { truncated: true } : {}),
      content: json.content,
      summary: json.summary,
    };
  }

  // Arbitrary Code & Text
  const { kind, language } = detectLanguage(name);
  const lineCount = text ? text.split("\n").length : 0;
  const { text: clipped, truncated } = clipText(text);
  return {
    id: makeAttachmentId(kind, target, stat),
    path: target,
    name,
    kind,
    bytes: stat.size,
    estimatedTokens: estimateTokens({ text: clipped }),
    ...(truncated || fileTruncatedBySize ? { truncated: true } : {}),
    content: clipped,
    summary: `${language} · ${lineCount} lines`,
  };
}

async function attachUniversalPaths(paths, options = {}) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_UNIVERSAL_BATCH) {
    throw issue(Array.isArray(paths) && paths.length > MAX_UNIVERSAL_BATCH ? "attachment_limit" : "request_invalid");
  }
  const items = [];
  const seen = new Set();
  for (const rawPath of paths) {
    const item = await inspectUniversalPath(rawPath, options);
    if (!seen.has(item.id)) {
      seen.add(item.id);
      items.push(item);
    }
  }
  const totalEstimatedTokens = items.reduce((sum, item) => sum + (item.estimatedTokens || 0), 0);
  return { items, totalEstimatedTokens };
}

module.exports = {
  MAX_UNIVERSAL_BATCH,
  MAX_OFFICE_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_UNCOMPRESSED,
  MAX_ZIP_TOTAL_UNCOMPRESSED,
  MAX_ZIP_COMPRESSION_RATIO,
  MAX_FOLDER_ENTRIES,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_BYTES,
  MAX_EXCERPT_CHARS,
  estimateTokens,
  parseZipArchive,
  extractDocxFromBuffer,
  extractXlsxFromBuffer,
  extractCsvContent,
  extractJsonContent,
  inspectUniversalPath,
  attachUniversalPaths,
};
