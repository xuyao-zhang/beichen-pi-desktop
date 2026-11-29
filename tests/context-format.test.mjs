import assert from "node:assert/strict";
import test from "node:test";
import { formatCompactTokens, formatContextShare, formatContextUsage } from "../src/contextFormat.ts";

test("tokens are compact above 999 and exact below", () => {
  assert.equal(formatCompactTokens(0), "0");
  assert.equal(formatCompactTokens(120), "120");
  assert.equal(formatCompactTokens(999), "999");
  assert.equal(formatCompactTokens(1000), "1k");
  assert.equal(formatCompactTokens(32_768), "32.8k");
  assert.equal(formatCompactTokens(128_000), "128k");
  assert.equal(formatCompactTokens(1_000_000), "1M");
  assert.equal(formatCompactTokens(1_250_000), "1.3M");
});

test("the share is <1 below one percent, one decimal below ten, whole above", () => {
  assert.equal(formatContextShare(0.37, "en"), "<1 %");
  assert.equal(formatContextShare(0.37, "zh"), "<1%");
  assert.equal(formatContextShare(2.34, "en"), "2.3 %");
  assert.equal(formatContextShare(9.96, "en"), "10 %");
  assert.equal(formatContextShare(47.4, "en"), "47 %");
  assert.equal(formatContextShare(100, "zh"), "100%");
  assert.equal(formatContextShare(0, "en"), "0 %");
});

test("usage reads like the composer ring in both languages", () => {
  assert.equal(formatContextUsage(120, 32_768, 0.37, "en"), "120 / 32.8k tokens · <1 %");
  assert.equal(formatContextUsage(120, 32_768, 0.37, "zh"), "120 / 32.8k Token · <1%");
  assert.equal(formatContextUsage(3000, 128_000, null, "en"), "3k / 128k tokens");
});
