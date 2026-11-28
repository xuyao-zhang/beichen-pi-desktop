"use strict";

// Decodes what a sandboxed console program wrote to its redirected output.
//
// Windows PowerShell in Constrained Language mode cannot switch its output
// encoding, so on a Chinese system it writes code page 936 (GBK), not UTF-8.
// Text that is valid UTF-8 is taken as UTF-8; anything else is decoded with
// the system's OEM code page, the encoding console programs use for a pipe.

const path = require("node:path");
const { execFileSync } = require("node:child_process");

const LABELS = new Map([
  [936, "gbk"], [54936, "gb18030"], [950, "big5"], [932, "shift_jis"], [949, "euc-kr"], [866, "ibm866"], [874, "windows-874"],
  [1250, "windows-1250"], [1251, "windows-1251"], [1252, "windows-1252"], [1253, "windows-1253"], [1254, "windows-1254"],
  [1255, "windows-1255"], [1256, "windows-1256"], [1257, "windows-1257"], [1258, "windows-1258"],
  // DOS Latin code pages have no WHATWG decoder; their letters match Windows-1252 closely enough for diagnostics.
  [437, "windows-1252"], [850, "windows-1252"], [858, "windows-1252"],
]);

let cachedCodePage;

/** The system OEM code page, read once from the registry (null when unknown or not Windows). */
function oemCodePage() {
  if (cachedCodePage !== undefined) return cachedCodePage;
  cachedCodePage = null;
  if (process.platform !== "win32") return cachedCodePage;
  try {
    const reg = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    const output = execFileSync(reg, ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage", "/v", "OEMCP"],
      { encoding: "utf8", windowsHide: true, timeout: 3_000 });
    const match = /OEMCP\s+REG_SZ\s+(\d+)/i.exec(output);
    if (match) cachedCodePage = Number(match[1]);
  } catch { /* Fall back to UTF-8 only. */ }
  return cachedCodePage;
}

function decodeConsoleText(buffer, { codePage = oemCodePage(), truncated = false } = {}) {
  if (!buffer?.length) return "";
  try {
    // Output cut by the size limit may end inside a UTF-8 sequence; streaming mode leaves that tail out.
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: truncated });
  } catch { /* Not UTF-8. */ }
  const label = LABELS.get(codePage);
  if (label) {
    try { return new TextDecoder(label).decode(buffer); } catch { /* Unsupported decoder. */ }
  }
  return buffer.toString("utf8");
}

module.exports = { decodeConsoleText, oemCodePage };
