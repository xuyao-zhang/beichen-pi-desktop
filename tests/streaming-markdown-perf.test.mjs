import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { advanceMarkdownStream, emptyMarkdownStream } from "../src/transcript/streamingMarkdown.ts";
import {
  MATH_DISPLAY_LANG,
  MATH_INLINE_PREFIX,
  MATH_INLINE_SUFFIX,
  normalizeTightListTables,
  preprocessMarkdown,
  stabilizeStreamingMarkdown,
} from "../src/markdown/preprocess.ts";
import { texToMathML } from "../src/markdown/texToMathml.ts";
import { parseMermaidDiagram, renderMermaidToSvg } from "../src/markdown/mermaidSvg.ts";
import { parseFileReference, splitFileReferences } from "../src/markdown/fileReferences.ts";

const renderGfm = (source) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, source)).replace(/>\s+</g, "><");

const renderStream = (stream) =>
  stream.settled.map(({ source }) => renderGfm(source)).join("") + renderGfm(stream.source.slice(stream.offset));

test("advanceMarkdownStream settles blocks after lists, tables, blockquotes, indented code, and inline links", () => {
  const doc = [
    "# Section 1",
    "",
    "Read [the architecture docs](https://example.test/arch) and check items[0] in `arr[1]`.",
    "",
    "- bullet one with [inline link](https://example.test/1)",
    "- bullet two",
    "",
    "Paragraph after list should settle the list permanently.",
    "",
    "> Quoted design note",
    "> second quote line",
    "",
    "Paragraph after blockquote settles the blockquote.",
    "",
    "| Module | Status | Notes |",
    "| --- | --- | --- |",
    "| Streaming | OK | O(n) block settlement |",
    "| Find | OK | Turkish İ support |",
    "",
    "```ts",
    "export const ok = [1, 2, 3];",
    "```",
    "",
    "    indented code block",
    "",
    "Final paragraph settled cleanly.",
    "",
    "Trailing active text",
  ].join("\n");

  // Stream incrementally in realistic chunks (17 chars each)
  let stream = emptyMarkdownStream;
  for (let i = 17; i < doc.length; i += 17) {
    stream = advanceMarkdownStream(stream, doc.slice(0, i));
  }
  stream = advanceMarkdownStream(stream, doc);

  assert.equal(stream.complexSuffix, false, "must NOT remain stuck in complexSuffix after lists/quotes/links");
  assert.ok(stream.settled.length >= 9, `expected >= 9 settled blocks, got ${stream.settled.length}`);
  assert.equal(stream.source.slice(stream.offset), "Trailing active text");
  assert.equal(renderStream(stream), renderGfm(doc));
});

function buildMixedMarkdown(wordTarget) {
  const sections = [];
  let words = 0;
  let idx = 0;
  while (words < wordTarget) {
    idx++;
    const block = [
      `## Module ${idx}: Incremental Pipeline`,
      "",
      `This paragraph explains how module ${idx} processes tokens with [docs](https://example.test/${idx}) and \`src/module_${idx}.ts:42\` using array[0] lookups without triggering quadratic reparsing across long conversations.`,
      "",
      `- Step ${idx}.1: Parse incoming chunk delta cleanly in O(delta) time.`,
      `- Step ${idx}.2: Commit completed structural blocks with memoized React nodes.`,
      `- [x] Verified zero flicker on mid-stream fences.`,
      "",
      `> Note ${idx}: Blockquotes settle as soon as the following paragraph starts.`,
      "",
      "| Metric | Target | Observed |",
      "| --- | --- | --- |",
      `| Chunk p95 | < 16ms | 0.${idx % 9}ms |`,
      `| Scaling | O(n) | Linear |`,
      "",
      "```ts",
      `export function step${idx}(values: number[]): number {`,
      "  return values.reduce((acc, item) => acc + item, 0);",
      "}",
      "```",
      "",
    ].join("\n");
    sections.push(block);
    words += block.split(/\s+/).length;
  }
  return sections.join("\n");
}

test("5,000-word mixed Markdown stream runs at < 16ms p95 per chunk with strictly sub-quadratic scaling", () => {
  const doc5k = buildMixedMarkdown(5200);
  const wordCount = doc5k.trim().split(/\s+/).length;
  assert.ok(wordCount >= 5000, `expected >= 5000 words, got ${wordCount}`);

  // Warm up remark/react-markdown JIT before timing the 5,000-word stream.
  renderGfm(preprocessMarkdown("## Warmup\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n", false));

  // Benchmark chunk-by-chunk streaming including actual ReactMarkdown rendering of ONLY the active trailing block
  // (plus newly settled blocks once), mirroring TranscriptMarkdown's memoized rendering!
  const chunkSize = 80;
  const durations = [];
  let stream = emptyMarkdownStream;
  let renderedSettledCount = 0;

  for (let end = chunkSize; end <= doc5k.length; end += chunkSize) {
    const slice = doc5k.slice(0, end);
    const t0 = performance.now();
    stream = advanceMarkdownStream(stream, slice);
    // Render any newly settled blocks once, plus the active tail block.
    while (renderedSettledCount < stream.settled.length) {
      renderGfm(preprocessMarkdown(stream.settled[renderedSettledCount].source, false));
      renderedSettledCount++;
    }
    const tail = slice.slice(stream.offset);
    if (tail) renderGfm(preprocessMarkdown(tail, true));
    durations.push(performance.now() - t0);
  }
  stream = advanceMarkdownStream(stream, doc5k);

  durations.sort((a, b) => a - b);
  const p95 = durations[Math.floor(durations.length * 0.95)];
  const max = durations[durations.length - 1];

  assert.ok(stream.settled.length > 100, `expected > 100 settled blocks, got ${stream.settled.length}`);
  assert.equal(stream.complexSuffix, false);
  assert.ok(p95 < 16, `expected p95 < 16ms per chunk on 5,000-word stream, got ${p95.toFixed(2)}ms (max=${max.toFixed(2)}ms)`);

  // Verify strictly sub-quadratic scaling of advanceMarkdownStream itself: 2N vs N
  const measureScan = (doc) => {
    const t0 = performance.now();
    let s = emptyMarkdownStream;
    for (let pos = 40; pos <= doc.length; pos += 40) {
      s = advanceMarkdownStream(s, doc.slice(0, pos));
    }
    s = advanceMarkdownStream(s, doc);
    return { elapsed: Math.max(0.05, performance.now() - t0), settled: s.settled.length };
  };

  const docN = buildMixedMarkdown(1500);
  const doc2N = buildMixedMarkdown(3000);
  // Warm up JIT
  measureScan(docN);
  const r1 = measureScan(docN);
  const r2 = measureScan(doc2N);
  const ratio = r2.elapsed / r1.elapsed;
  assert.ok(r2.settled > r1.settled * 1.5, "settled block count scales linearly");
  assert.ok(ratio < 3.2, `expected sub-quadratic scan scaling (ratio < 3.2 for 2x input), got ${ratio.toFixed(2)}x (${r1.elapsed.toFixed(2)}ms -> ${r2.elapsed.toFixed(2)}ms)`);
});

test("tight-list GFM tables render as real <table> elements instead of raw pipes", () => {
  // Exact live defect repro from tester screenshot 07_rich_streaming_reply.png
  const tightOrdered = [
    "2. GFM 表格：",
    "| 模块 | 状态 | 备注 |",
    "| --- | --- | --- |",
    "| Streaming | 正常 | rAF 批处理 |",
    "| İstanbul 搜索 | 待测 | 土耳其语大写 İ |",
    "3. 关键标记：TARGET_MATCH",
  ].join("\n");

  const html = renderGfm(normalizeTightListTables(tightOrdered));
  assert.ok(html.includes("<table>"), `expected <table> in HTML: ${html}`);
  assert.ok(html.includes("<th>模块</th>") && html.includes("<td>Streaming</td>"), "table headers and cells rendered");
  assert.ok(!html.includes("| --- |"), "no raw pipe delimiter leaked");

  // Indented tight-list table under unordered bullet
  const tightBullet = [
    "- Summary:",
    "  | Key | Value |",
    "  | :--- | ---: |",
    "  | Latency | 4ms |",
  ].join("\n");
  const bulletHtml = renderGfm(normalizeTightListTables(tightBullet));
  assert.ok(bulletHtml.includes("<table>"), `expected indented tight table to render <table>: ${bulletHtml}`);

  // Fenced code blocks containing pipe tables must remain untouched
  const fenced = "```md\n2. List:\n| A | B |\n| --- | --- |\n```";
  assert.equal(normalizeTightListTables(fenced), fenced);
});

test("mid-stream unterminated code fences, display math, and inline code stabilize cleanly", () => {
  const openFence = "Intro\n\n```ts\nconst x = 1;";
  const closedFence = stabilizeStreamingMarkdown(openFence);
  assert.ok(closedFence.endsWith("\n```"));
  assert.ok(renderGfm(closedFence).includes("<pre><code class=\"language-ts\">"));

  const openInline = "Call `fibonacci(10";
  const closedInline = stabilizeStreamingMarkdown(openInline);
  assert.equal(closedInline, "Call `fibonacci(10`");
  assert.ok(renderGfm(closedInline).includes("<code>fibonacci(10</code>"));

  const openMath = "Equation:\n$$\n\\frac{a}{b";
  const closedMath = stabilizeStreamingMarkdown(openMath);
  assert.ok(closedMath.endsWith("\n$$"));
  const prepared = preprocessMarkdown(openMath, true);
  assert.ok(prepared.includes(MATH_DISPLAY_LANG));
});

test("TeX-to-MathML Core compiles fractions, scripts, roots, Greek, integrals, accents, and matrices cleanly", () => {
  const inline = texToMathML("E = mc^2", false);
  assert.ok(inline.startsWith('<math xmlns="http://www.w3.org/1998/Math/MathML" display="inline">'));
  assert.ok(inline.includes("<msup><mi>c</mi><mn>2</mn></msup>"));

  const integral = texToMathML("\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}", true);
  assert.ok(integral.includes('display="block"'));
  assert.ok(integral.includes("<msubsup>") && integral.includes("∫") && integral.includes("∞"));
  assert.ok(integral.includes("<mfrac>") && integral.includes("<msqrt><mi>π</mi></msqrt>"));

  const sumRootAccent = texToMathML("\\sum_{i=1}^{n} \\sqrt[3]{\\hat{x}_i} + \\vec{v} \\in \\mathbb{R}^n", true);
  assert.ok(sumRootAccent.includes("<munderover>") && sumRootAccent.includes("∑"));
  assert.ok(sumRootAccent.includes("<mroot>"));
  assert.ok(sumRootAccent.includes("<mover") && sumRootAccent.includes("ℝ"));

  const matrix = texToMathML("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", true);
  assert.ok(matrix.includes("<mtable>") && matrix.includes("<mtr>") && matrix.includes("<mtd>"));
  assert.ok(matrix.includes("(") && matrix.includes(")"));

  // Incomplete mid-stream TeX never throws
  const partial = texToMathML("\\frac{1 + \\sqrt{", false);
  assert.ok(partial.startsWith("<math "));

  // Preprocessor protects math from CommonMark while leaving currency untouched
  const mixed = "Cost is $5 and $10, while $a_1 + b_2 = \\alpha$ and $$\\frac{1}{2}$$.";
  const pre = preprocessMarkdown(mixed, false);
  assert.ok(pre.includes("$5 and $10"), "currency must NOT be treated as math");
  assert.ok(pre.includes(MATH_INLINE_PREFIX + "a_1 + b_2 = \\alpha" + MATH_INLINE_SUFFIX));
  assert.ok(pre.includes(MATH_DISPLAY_LANG));
});

test("Mermaid SVG renderer produces theme-tokenized SVGs for flowchart, sequence, state, pie, and ER diagrams", () => {
  const flow = renderMermaidToSvg(`
    flowchart LR
      A["Start (Input)"] --> B{Valid?}
      B -->|Yes| C([Process])
      B -.->|No| D[Reject]
  `);
  assert.ok(flow.startsWith("<svg ") && flow.endsWith("</svg>"));
  assert.ok(flow.includes("var(--wb-"), "uses theme CSS tokens");
  assert.ok(flow.includes("Start (Input)") && flow.includes("Valid?") && flow.includes("Process"));

  const seq = renderMermaidToSvg(`
    sequenceDiagram
      participant U as User
      participant A as Agent
      U->>A: Run tests
      A-->>U: All passed
  `);
  assert.ok(seq.includes("<svg ") && seq.includes("User") && seq.includes("Run tests") && seq.includes("All passed"));

  const state = renderMermaidToSvg(`
    stateDiagram-v2
      [*] --> Idle
      Idle --> Running : start
      Running --> [*]
  `);
  assert.ok(state.includes("<svg ") && state.includes("Idle") && state.includes("Running") && state.includes("start"));

  const pie = renderMermaidToSvg(`
    pie title Distribution
      "Code" : 60
      "Tests" : 40
  `);
  assert.ok(pie.includes("<svg ") && pie.includes("Distribution") && pie.includes("Code (60%)") && pie.includes("Tests (40%)"));

  const er = renderMermaidToSvg(`
    erDiagram
      SESSION ||--o{ MESSAGE : contains
      SESSION {
        string id
      }
  `);
  assert.ok(er.includes("<svg ") && er.includes("SESSION") && er.includes("MESSAGE") && er.includes("contains"));
  assert.equal(parseMermaidDiagram("flowchart TD\nA --> B").error, undefined);
});

test("clickable file:line reference detection handles paths and ignores URLs", () => {
  assert.deepEqual(parseFileReference("src/shell/FindBar.tsx:24"), {
    raw: "src/shell/FindBar.tsx:24",
    path: "src/shell/FindBar.tsx",
    line: 24,
    column: undefined,
  });
  assert.deepEqual(parseFileReference("src/transcript/streamingMarkdown.ts:39:12"), {
    raw: "src/transcript/streamingMarkdown.ts:39:12",
    path: "src/transcript/streamingMarkdown.ts",
    line: 39,
    column: 12,
  });
  assert.equal(parseFileReference("https://example.com/foo.ts"), null);

  const parts = splitFileReferences("Check src/math.ts:15 and https://example.com/a.ts for details.");
  const refs = parts.filter((p) => p.kind === "file");
  assert.equal(refs.length, 1);
  assert.equal(refs[0].ref.path, "src/math.ts");
  assert.equal(refs[0].ref.line, 15);
});
