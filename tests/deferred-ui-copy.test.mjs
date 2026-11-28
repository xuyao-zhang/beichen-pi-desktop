import assert from "node:assert/strict";
import test from "node:test";
import { DEFERRED_UI, withDeferredCopy } from "../src/app/deferredCopy.ts";
import { reviewText } from "../src/reviewCopy.ts";
import { reviewLabels } from "../src/reviewLabels.ts";

const CJK = /[㐀-鿿＀-￯]/;

test("deferred UI copy has the same keys in Chinese and English and no Chinese in English", () => {
  const zh = Object.keys(DEFERRED_UI.zh).sort();
  const en = Object.keys(DEFERRED_UI.en).sort();
  assert.deepEqual(en, zh);
  assert.ok(zh.length > 100, "settings, token dashboard and dialog copy moved out of the entry table");
  for (const key of zh) {
    assert.ok(DEFERRED_UI.zh[key].trim(), `zh ${key}`);
    assert.ok(DEFERRED_UI.en[key].trim(), `en ${key}`);
    assert.doesNotMatch(DEFERRED_UI.en[key], CJK, `en ${key}`);
  }
});

test("the deferred translator reads its own table first and falls back to the shell table", () => {
  const shell = (key) => `shell:${key}`;
  const zh = withDeferredCopy("zh", shell);
  const en = withDeferredCopy("en", shell);
  assert.equal(zh("guide"), DEFERRED_UI.zh.guide);
  assert.equal(en("guide"), DEFERRED_UI.en.guide);
  assert.equal(en("attach"), "shell:attach", "keys still in App.tsx come from the shell table");
  assert.equal(en("toString"), "shell:toString", "prototype names are not treated as copy");
});

test("review labels shown by the shell match the full review copy", () => {
  for (const locale of ["zh", "en"]) {
    assert.equal(reviewLabels(locale).files, reviewText(locale).files);
    assert.equal(reviewLabels(locale).changes, reviewText(locale).changes);
  }
});
