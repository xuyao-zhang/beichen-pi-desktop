import assert from "node:assert/strict";
import test from "node:test";
import { plainMarkdown, plainMessageText } from "../src/shell/findText.ts";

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
