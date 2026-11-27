"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { desktopFixture } = require("./fixtures/workbench-desktop.cjs");
const { makePdf } = require("./fixtures/pdf-document.cjs");

const f = desktopFixture("beichen-document-app-");
const pdf = makePdf();
const location = path.join(f.cwd, "fixture.pdf");
fs.writeFileSync(location, pdf);
fs.writeFileSync(path.join(f.cwd, "lines.txt"), Array.from({ length: 300 }, (_, index) => "Line " + (index + 1) + " 证据").join("\n"));

f.start(async () => {
  const gpu = await f.checkGpu(process.env.BEICHEN_EXPECT_DOCUMENT_GPU);
  if (process.env.BEICHEN_EXPECT_DOCUMENT_GPU) assert.match(gpu.canvas, /^enabled/);
  const commands = () => f.js("window.beichen.command({type:'get_commands'}).then((result)=>result.commands)");
  assert((await commands()).some(({ name, sourceInfo }) => name === "beichen-document-status" && sourceInfo.path.endsWith("document-tools.ts")));
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-inspector-tabs button')).some((node)=>node.textContent==='Document preview')"), "Document inspector availability");
  await f.click(".wb-inspector-tabs button", "Files");
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-review-files button')).some((node)=>node.textContent==='fixture.pdf')"), "Workspace file catalog");
  await f.click(".wb-review-files button", "fixture.pdf");
  await f.wait(() => f.js("document.querySelector('.wb-document-evidence')?.textContent.includes('Café')"), "Native PDF evidence from workspace Files");
  assert.equal(await f.js("performance.getEntriesByType('resource').some((row)=>row.name.includes('workbenchPdfRaster'))"), false);

  await f.click(".wb-document-pdf-controls button", "Page preview");
  const raster = () => f.wait(() => f.js(`(() => {
    const canvas = document.querySelector('.wb-document-canvas canvas:not([hidden])');
    if (!canvas) return null;
    const scale = devicePixelRatio;
    const color = Array.from(canvas.getContext('2d').getImageData(Math.ceil(25 * scale), Math.ceil(133 * scale), 1, 1).data);
    return { width: canvas.width, height: canvas.height, color };
  })()`), "PDF viewer drawn by Chromium");
  const first = await raster();
  assert.deepEqual(first.color, [41, 112, 163, 255]);
  await f.click(".wb-document-pdf-controls button", "Text and coordinates");

  assert(await f.js(`(() => {
    const entry = document.querySelector('.wb-document-toolbar input[aria-label="Workspace file path"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(entry, 'lines.txt');
    entry.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`));
  await f.click(".wb-document-toolbar button", "Open");
  await f.wait(() => f.js("document.querySelector('.wb-document-text li code')?.textContent === 'Line 1 证据'"), "Real numbered text evidence");
  await f.js("document.querySelector('.wb-document-pagination [aria-label=\"Next page\"]').click()");
  await f.wait(() => f.js("document.querySelector('.wb-document-text .wb-document-line-number')?.textContent === '121'"), "Signed cursor text pagination");
  await f.js("document.querySelector('.wb-document-pagination [aria-label=\"Previous page\"]').click()");
  await f.wait(() => f.js("document.querySelector('.wb-document-text .wb-document-line-number')?.textContent === '1'"), "Numbered text back navigation");

  await f.js(`(() => {
    const field = document.querySelector('.composer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Unsent fixture draft');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const bytes = Uint8Array.from(atob(${JSON.stringify(pdf.toString("base64"))}), (value) => value.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'composer-drop.pdf', { type: 'application/pdf' }));
    document.querySelector('.composer').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  })()`);
  await f.wait(() => f.js("document.querySelector('.wb-document-location strong')?.textContent === 'composer-drop.pdf'"), "Composer document drop routed to preview");
  assert.equal(await f.js("document.querySelector('.composer textarea').value"), "Unsent fixture draft");
  assert.equal(await f.js("document.querySelectorAll('.attachment-strip .attachment-preview').length"), 0);
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-document-pdf-controls button')).some((node)=>node.textContent.trim()==='Attach page text')"), "Page text attachment action");
  await f.click(".wb-document-pdf-controls button", "Attach page text");
  await f.wait(() => f.js("document.querySelector('.wb-pdf-attachment')?.innerText.includes('composer-drop.pdf · Page 1')"), "Explicit page attached to the normal composer");
  await f.js("document.querySelector('.wb-pdf-attachment button').click()");
  await f.wait(() => f.js("!document.querySelector('.wb-pdf-attachment')"), "Page attachment removed");
  assert.equal(await f.js("document.querySelector('.composer textarea').value"), "Unsent fixture draft");
  await f.click(".wb-document-pdf-controls button", "Page preview");
  assert.deepEqual(await raster(), first);
  assert.deepEqual(fs.readFileSync(location), pdf);
  assert.deepEqual((await f.js("window.beichen.command({type:'get_messages'})")).messages, []);

  await f.click(".wb-inspector-tabs button", "Overview");
  await f.wait(() => f.js("!document.querySelector('.wb-document-preview')"), "Closed document surface");
  await f.js("window.beichen.restartBackend({routeTier:'light'})");
  assert(!(await commands()).some(({ name }) => name === "beichen-document-status"));
  assert.equal(await f.js("window.beichen.documents.available()"), false);
  console.log(JSON.stringify({ gpu, raster: first, textPageStart: 121, nativeMessages: 0, originalBytesPreserved: true, root: f.root }));
});
