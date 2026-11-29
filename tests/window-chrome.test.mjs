import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { contextMenuTemplate } = require("../electron/app/context-menu.cjs");
const { initialBounds, parseWindowState } = require("../electron/app/window-state.cjs");

const labels = (items) => items.map((item) => item.type === "separator" ? "—" : item.label);

test("editable fields get the full edit menu in the interface language", () => {
  const items = contextMenuTemplate({ isEditable: true, editFlags: { canUndo: false, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true } }, { locale: "zh" });
  assert.deepEqual(labels(items), ["撤销", "重做", "—", "剪切", "复制", "粘贴", "粘贴为纯文本", "—", "全选"]);
  assert.equal(items[0].enabled, false);
  assert.equal(items.find((item) => item.label === "剪切").role, "cut");
});

test("a misspelled word offers suggestions and Add to dictionary first", () => {
  const replaced = [];
  const items = contextMenuTemplate({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "tea"], editFlags: {} },
    { locale: "en", replaceMisspelling: (word) => replaced.push(word) });
  assert.deepEqual(labels(items).slice(0, 4), ["the", "tea", "Add to dictionary", "—"]);
  items[0].click();
  assert.deepEqual(replaced, ["the"]);
});

test("selections copy, web links open through the safe opener, other schemes are ignored", () => {
  assert.deepEqual(labels(contextMenuTemplate({ selectionText: "hello" }, { locale: "en" })), ["Copy", "Select all"]);
  const opened = [];
  const link = contextMenuTemplate({ linkURL: "https://example.com", selectionText: "" }, { locale: "en", openLink: (url) => opened.push(url) });
  assert.deepEqual(labels(link), ["Open link", "Copy link"]);
  link[0].click();
  assert.deepEqual(opened, ["https://example.com"]);
  assert.deepEqual(contextMenuTemplate({ linkURL: "file:///C:/Windows/system32/cmd.exe" }, {}), []);
  assert.deepEqual(contextMenuTemplate({ selectionText: "   " }, {}), []);
});

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const displays = [{ workArea: primary }];

test("a remembered position is restored, maximised only for the first window, and later windows cascade", () => {
  const stored = { x: 100, y: 80, width: 1300, height: 820, maximized: true };
  assert.deepEqual(initialBounds(stored, displays, primary, 0), { x: 100, y: 80, width: 1300, height: 820, maximized: true });
  assert.deepEqual(initialBounds(stored, displays, primary, 2), { x: 156, y: 136, width: 1300, height: 820, maximized: false });
});

test("off-screen, too small or malformed state falls back to a centred window", () => {
  const centred = { x: 240, y: 70, width: 1440, height: 900, maximized: false };
  assert.deepEqual(initialBounds({ x: 4000, y: 100, width: 1300, height: 820 }, displays, primary), centred);
  assert.deepEqual(initialBounds({ x: 100, y: -500, width: 1300, height: 520 }, displays, primary), centred);
  assert.deepEqual(initialBounds({ x: "a" }, displays, primary), centred);
  assert.deepEqual(initialBounds(null, displays, primary), centred);
  assert.equal(parseWindowState({ x: 0, y: 0, width: 500, height: 500 }), null);
  const small = { x: 0, y: 0, width: 1280, height: 700 };
  assert.deepEqual(initialBounds(null, [{ workArea: small }], small), { x: 0, y: 0, width: 1280, height: 700, maximized: false });
});
