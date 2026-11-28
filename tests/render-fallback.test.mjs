import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticsText, errorCopy, isChunkLoadError } from "../src/errorDiagnostics.ts";
import { DRAFT_RECOVERY_KEY, readRecoveredDraft, writeRecoveredDraft } from "../src/draftRecovery.ts";

test("diagnostics name the failing surface without user content and detect failed lazy chunks", () => {
  const error = new TypeError("Cannot read properties of undefined (reading 'content')");
  const text = diagnosticsText({ scope: "inspector:files", error, componentStack: "\n    at Files\n    at Dock", at: new Date(0), userAgent: "Electron/44" });
  assert.match(text, /^Beichen Pi render failure\ntime: 1970-01-01T00:00:00.000Z\nsurface: inspector:files\nerror: TypeError: Cannot read/);
  assert.match(text, /component stack:\n {2}at Files\n {2}at Dock$/);
  assert.match(diagnosticsText({ scope: "x", error: "plain" }), /error: Error: plain/);
  assert.equal(diagnosticsText({ scope: "x", error: new Error("y".repeat(5000)) }).split("\n")[3].length < 2100, true, "long messages are cut");
  assert.equal(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: file:///dist/assets/x.js")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("x is undefined")), false);
});

test("fallback copy exists in both languages", () => {
  const zh = errorCopy("zh");
  const en = errorCopy("en");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.notEqual(zh[key], en[key], key);
    assert.match(zh[key], /[㐀-鿿]/, key);
  }
});

test("a recovered draft survives in session storage until it is sent or emptied", () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) };
  assert.equal(readRecoveredDraft(storage), undefined);
  writeRecoveredDraft(storage, "keep this unsent paragraph");
  assert.equal(store.get(DRAFT_RECOVERY_KEY), "keep this unsent paragraph");
  assert.equal(readRecoveredDraft(storage), "keep this unsent paragraph");
  writeRecoveredDraft(storage, "   ");
  assert.equal(readRecoveredDraft(storage), undefined, "an emptied composer clears the copy");
  writeRecoveredDraft(storage, "x".repeat(200_001));
  assert.equal(readRecoveredDraft(storage), undefined, "oversized drafts are not kept");
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  assert.equal(readRecoveredDraft(broken), undefined);
  assert.doesNotThrow(() => writeRecoveredDraft(broken, "text"));
});
