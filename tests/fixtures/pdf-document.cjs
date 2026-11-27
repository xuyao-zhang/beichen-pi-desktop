"use strict";

function makePdf(url = "http://127.0.0.1:9/unreachable", { firstPageWidth = 200 } = {}) {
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
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + firstPageWidth + " 160] /Resources << /Font << /F1 5 0 R >> >> /Contents 9 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 160] /Rotate 90 /Resources << /Font << /F2 6 0 R >> >> /Contents 10 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /FixtureCID /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FixtureCID /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> " +
      "/FontDescriptor << /Type /FontDescriptor /FontName /FixtureCID /Flags 4 /FontBBox [0 -200 1000 800] /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /ItalicAngle 0 >> /DW 1000 /CIDToGIDMap /Identity >>",
    stream(cmap),
    stream("q 0.16 0.44 0.64 rg 20 20 22 12 re f Q BT /F1 12 Tf 10 90 Td <436166e9> Tj ET"),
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


module.exports = { makePdf };
