import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { advanceMarkdownStream, emptyMarkdownStream } from "../src/transcript/streamingMarkdown.ts";

const parse = (source) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, source)).replace(/>\s+</g, "><");
const parsedStream = (stream) => stream.settled.map(({ source }) => parse(source)).join("") + parse(stream.source.slice(stream.offset));

test("append-only stable Markdown blocks retain identity while partial content continues rendering", () => {
  const first = advanceMarkdownStream(emptyMarkdownStream, "# Overview\n\nThis part *keeps growing*");
  const repeated = advanceMarkdownStream(first, first.source + "\nwith another line.");
  assert.equal(repeated.settled, first.settled);
  const done = advanceMarkdownStream(repeated, repeated.source + "\n\nA new paragraph");
  assert.equal(done.settled[0], first.settled[0]);
  assert.equal(done.settled.length, 2);
  assert.equal(parsedStream(done), parse(done.source));
  const replaced = advanceMarkdownStream(done, "Revised **answer**");
  assert.equal(replaced.settled.length, 0);
  assert.equal(parsedStream(replaced), parse(replaced.source));
});

test("a code fence survives blank lines, partial delimiters and Markdown-shaped code", () => {
  let stream = advanceMarkdownStream(emptyMarkdownStream, "Setup paragraph.\r\n\r\n`````js\r\nconst x = ['safe'];\r\n\r\n");
  assert.equal(stream.settled.length, 1);
  stream = advanceMarkdownStream(stream, stream.source + "```\r\n\r\n````");
  assert.equal(stream.settled.length, 1);
  stream = advanceMarkdownStream(stream, stream.source + "`\r\n\r\nDone.");
  assert.equal(stream.settled.length, 2);
  assert.equal(parsedStream(stream), parse(stream.source));
});

test("contextual lists, link definitions and block quotes preserve normal Markdown parsing", () => {
  for (const tail of [
    "See [old].\n\n[old]: https://example.invalid/reference\n",
    "- first item\n\n  second paragraph\n\n- next item\n",
    "> Quoted\n\n> continuation\n",
    "    const x = 2;\n\n    const y = 3;\n",
  ]) {
    const stream = advanceMarkdownStream(emptyMarkdownStream, "# Settled heading\n\n" + tail);
    assert.equal(stream.settled.length, 1);
    assert.equal(stream.complexSuffix, true);
    assert.equal(parsedStream(stream), parse(stream.source));
  }
});
