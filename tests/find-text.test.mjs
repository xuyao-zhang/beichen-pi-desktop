import assert from "node:assert/strict";
import test from "node:test";
import {
  findMatchSpans,
  findSegmentMatches,
  nextFindScrollIntent,
  occurrenceOffsets,
  plainMarkdown,
  plainMessageText,
} from "../src/shell/findText.ts";

test("markdown markers are removed so find counts match the rendered text", () => {
  assert.equal(plainMarkdown("All **42 tests** pass in `src/a.ts`"), "All 42 tests pass in src/a.ts");
  assert.equal(plainMarkdown("See [the docs](https://example.test/polaris) now"), "See the docs now");
  assert.equal(plainMarkdown("## Heading\n- item one\n> quoted"), "Heading\nitem one\nquoted");
  assert.equal(plainMarkdown("```ts\nconst polaris = 1;\n```"), "\nconst polaris = 1;\n");
});

test("message text covers strings, text blocks and summaries", () => {
  assert.equal(plainMessageText({ role: "user", content: "plain **bold**" }), "plain bold");
  assert.equal(plainMessageText({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "toolCall", name: "read" }, { type: "text", text: "two" }] }).includes("one"), true);
  assert.equal(plainMessageText({ role: "compactionSummary", summary: "Earlier work" }), "Earlier work");
});

test("Turkish dotted İ and dotless ı match ASCII i bidirectionally with exact UTF-16 offsets (B10-06)", () => {
  const text = "请展示代码高亮、表格和 İstanbul 搜索测试 (istanbul & İSTANBUL & Diyarbakır)";
  const spans = findMatchSpans(text, "istanbul");
  assert.equal(spans.length, 3);
  assert.equal(text.slice(spans[0].start, spans[0].end), "İstanbul");
  assert.equal(text.slice(spans[1].start, spans[1].end), "istanbul");
  assert.equal(text.slice(spans[2].start, spans[2].end), "İSTANBUL");

  // Reverse direction: searching with Turkish İ matches ASCII istanbul too.
  const reverse = findMatchSpans("Welcome to istanbul and İstanbul", "İstanbul");
  assert.equal(reverse.length, 2);
  assert.equal("Welcome to istanbul and İstanbul".slice(reverse[0].start, reverse[0].end), "istanbul");
  assert.equal("Welcome to istanbul and İstanbul".slice(reverse[1].start, reverse[1].end), "İstanbul");

  // Decomposed NFD I + U+0307 (length 9) matches ASCII istanbul (length 8) with full 9-code-unit span.
  const nfd = "I\u0307stanbul and polaris";
  const nfdSpans = findMatchSpans(nfd, "istanbul");
  assert.deepEqual(nfdSpans, [{ start: 0, end: 9 }]);
  assert.equal(nfd.slice(nfdSpans[0].start, nfdSpans[0].end), "I\u0307stanbul");

  // Offsets AFTER Turkish İ must never drift!
  const after = findMatchSpans(nfd, "polaris");
  assert.deepEqual(after, [{ start: 14, end: 21 }]);
  assert.equal(nfd.slice(after[0].start, after[0].end), "polaris");

  // Turkish dotless ı matches ASCII I/i.
  const dotless = findMatchSpans("Diyarbakır", "diyarbakir");
  assert.deepEqual(dotless, [{ start: 0, end: 10 }]);
});

test("accented Unicode (NFC/NFD), German ß, ligatures, and emoji keep valid UTF-16 Range bounds", () => {
  // NFC vs NFD accents
  const nfcText = "Café résumé naïve";
  const nfdNeedle = "CAFE\u0301";
  const accentSpans = findMatchSpans(nfcText, nfdNeedle);
  assert.deepEqual(accentSpans, [{ start: 0, end: 4 }]);
  assert.equal(nfcText.slice(accentSpans[0].start, accentSpans[0].end), "Café");

  // German sharp s (length-changing fold: ß -> ss)
  const german = "Hauptstraße und Straße";
  const ssSpans = findMatchSpans(german, "strasse");
  assert.equal(ssSpans.length, 2);
  assert.equal(german.slice(ssSpans[0].start, ssSpans[0].end), "straße");
  assert.equal(german.slice(ssSpans[1].start, ssSpans[1].end), "Straße");

  // Surrogate pair (emoji = 2 UTF-16 code units) before match
  const withEmoji = "🚀 İstanbul target";
  const targetSpans = findMatchSpans(withEmoji, "target");
  assert.equal(withEmoji.slice(targetSpans[0].start, targetSpans[0].end), "target");
  assert.equal(occurrenceOffsets(withEmoji, "istanbul")[0], 3);
});

test("multi-node DOM segment matching bridges inline spans without crossing block boundaries", () => {
  // Simulates: <p>All <strong>42 tests</strong> pass in <code>İstanbul/a.ts</code></p><p>Next block</p>
  const segments = [
    { node: "n0", text: "All " },
    { node: "n1", text: "42 tests" },
    { node: "n2", text: " pass in " },
    { node: "n3", text: "İstanbul/a.ts" },
    { node: "n4", text: "Next block", breakBefore: true },
  ];

  // Cross-node inline match: "42 tests pass" spans n1 -> n2
  const inlineMatch = findSegmentMatches(segments, "42 tests pass");
  assert.equal(inlineMatch.length, 1);
  assert.deepEqual(inlineMatch[0], {
    startNode: "n1",
    startOffset: 0,
    endNode: "n2",
    endOffset: 5,
  });

  // Turkish İ inside inline code node with accurate bounds
  const turkishMatch = findSegmentMatches(segments, "istanbul/a.ts");
  assert.equal(turkishMatch.length, 1);
  assert.deepEqual(turkishMatch[0], {
    startNode: "n3",
    startOffset: 0,
    endNode: "n3",
    endOffset: "İstanbul/a.ts".length,
  });

  // Must NOT bridge across block boundary (breakBefore: true)
  const acrossBlock = findSegmentMatches(segments, "a.tsNext");
  assert.equal(acrossBlock.length, 0);
});

test("streaming row updates do not trigger scroll yank while query and navToken are unchanged (B10-04)", () => {
  // Initial query triggers scroll
  const first = nextFindScrollIntent("", { needle: "istanbul", navToken: 0 });
  assert.equal(first.shouldScroll, true);

  // Subsequent streaming chunk updates (same needle, same navToken) must NOT scroll
  const streamUpdate1 = nextFindScrollIntent(first.intentKey, { needle: "istanbul", navToken: 0 });
  assert.equal(streamUpdate1.shouldScroll, false);
  const streamUpdate2 = nextFindScrollIntent(streamUpdate1.intentKey, { needle: "istanbul", navToken: 0 });
  assert.equal(streamUpdate2.shouldScroll, false);

  // Explicit Next/Prev/Enter increments navToken -> MUST scroll
  const explicitNext = nextFindScrollIntent(streamUpdate2.intentKey, { needle: "istanbul", navToken: 1 });
  assert.equal(explicitNext.shouldScroll, true);

  // Another streaming tick after explicit navigation -> must NOT scroll
  const streamUpdate3 = nextFindScrollIntent(explicitNext.intentKey, { needle: "istanbul", navToken: 1 });
  assert.equal(streamUpdate3.shouldScroll, false);

  // Changing query -> MUST scroll
  const queryChanged = nextFindScrollIntent(streamUpdate3.intentKey, { needle: "polaris", navToken: 1 });
  assert.equal(queryChanged.shouldScroll, true);

  // Empty query -> never scrolls
  const cleared = nextFindScrollIntent(queryChanged.intentKey, { needle: "", navToken: 1 });
  assert.equal(cleared.shouldScroll, false);
  assert.equal(cleared.intentKey, "");
});
